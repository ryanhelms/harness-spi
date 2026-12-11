// Unified Cloudflare Worker for https://harness-spi.helms.ai
// Serves:
//   - AI-Optimized HTTP Base Access Model (/.well-known/harness-spi.json, /llms.txt, /openapi.json, /v0.1/*)
//   - Hybrid Semantic (Workers AI + Vectorize v2) + Lexical (D1 FTS5 BM25) RRF Search (/v0.1/search)
//   - Immutable SemVer Contract Archive backed by R2 + D1 (/v0.1/contracts/<slug>/<semver>/*)
//   - Publisher OIDC/GitHub Auth, Domain Verification, Deprecate/Yank & Provider Attestations
//   - Hardened Federated Domain Index (/api/v0.1/federate* + Cron)
//   - OKF 0.2 Documentation Portal & Live Web Registry Explorer (/registry) via Workers Static Assets

import { authenticatePublisher, checkRateLimit, handleAuthRoute } from './auth';
import {
  handleFederationRoute,
  syncFederatedDomain,
  type FederationCatalogUpsertInput,
  type FederationDeps,
  type FederationDomainRecord,
} from './federation';
import { handleLifecycleRoute } from './lifecycle';
import { ensureEcosystemSchema } from './schema';
import { safeFetchText } from './ssrf';
import { lintContractServer, checkBreakingChangesDeep, selectLatestFloatingVersion, MAX_CONTRACT_BYTES } from './validation';
import {
  type AuthContext,
  CONTRACT_ID_RE,
  type CatalogItemRow,
  CORS_HEADERS,
  type ContractRevisionRow,
  SPI_VERSION,
  type WorkerEnv,
  classifyNamespace,
  compareSemver,
  contractSlug,
  contractVersionMatchesChannel,
  jsonResponse,
  parseJsonArray,
  parseSemver,
  respondWithEtag,
  sha256Hex,
} from './worker-types';

const CATALOG_VERSION = '0.9.0';

function logInfo(message: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ level: 'info', message, ...fields }));
}

function logError(message: string, fields: Record<string, unknown> = {}): void {
  console.error(JSON.stringify({ level: 'error', message, ...fields }));
}

function estimateTokens(str: string): number {
  return Math.max(1, Math.ceil(str.length / 4));
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .toLowerCase()
    .replace(/[^a-z0-9@._-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 12);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t.replace(/"/g, '')}"*`).join(' OR ');
}

function projectFields(obj: Record<string, unknown>, fieldsCsv: string | null): Record<string, unknown> {
  if (!fieldsCsv) return obj;
  const fields = fieldsCsv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (fields.length === 0) return obj;
  const out: Record<string, unknown> = {};
  if (obj.id !== undefined) out.id = obj.id;
  if (obj.spiVersion !== undefined) out.spiVersion = obj.spiVersion;
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(obj, f)) out[f] = obj[f];
  }
  return out;
}

function filterBaseObjectLang(obj: Record<string, unknown>, langCsv: string | null): Record<string, unknown> {
  if (!langCsv || !obj.implementations || typeof obj.implementations !== 'object') return obj;
  const reqLangs = langCsv
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const impls = obj.implementations as Record<string, unknown>;
  const filtered: Record<string, unknown> = {};
  for (const l of reqLangs) {
    if (impls[l]) filtered[l] = impls[l];
  }
  return { ...obj, languages: Object.keys(filtered), implementations: filtered };
}

function renderMarkdown(urlPath: string, data: Record<string, unknown>): string {
  if (urlPath.startsWith('/v0.1/contracts/') && data.operations && typeof data.operations === 'object') {
    const ops = data.operations as Record<string, { required?: boolean; summary?: string }>;
    const features = (data.features as { required?: string[]; optional?: string[] } | undefined) || {};
    const events = Array.isArray(data.events) ? (data.events as Array<{ type: string; summary?: string }>) : [];
    const lines = [
      `# Contract: \`${String(data.id)}\` — ${String(data.name || '')}`,
      '',
      `- **Version:** \`${String(data.version || '1.0.0')}\` | **Cardinality:** \`${String(data.cardinality || 'singleton')}\` | **Fail Mode:** \`${String(data.failMode || 'fail-open')}\``,
      `- **Required Features:** ${(features.required || []).map((f) => `\`${f}\``).join(', ') || 'none'}`,
      `- **Optional Features:** ${(features.optional || []).map((f) => `\`${f}\``).join(', ') || 'none'}`,
      '',
      String(data.summary || ''),
      '',
      '## Operations',
      ...Object.entries(ops).map(([k, v]) => `- \`${k}\` (${v.required ? 'required' : 'optional'}): ${v.summary || ''}`),
    ];
    if (events.length > 0) {
      lines.push('', '## Events', ...events.map((e) => `- \`${String(data.id)}/${e.type}\`: ${e.summary || ''}`));
    }
    return `${lines.join('\n')}\n`;
  }
  return `# ${String(data.title || data.name || data.id || urlPath)}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`\n`;
}

async function buildIntegrityManifestString(env: WorkerEnv): Promise<string> {
  const rows = await env.DB.prepare('SELECT url_path, sha256 FROM catalog_items ORDER BY url_path ASC')
    .all<{ url_path: string; sha256: string }>();
  const files: Record<string, string> = {};
  for (const r of rows.results || []) files[r.url_path] = r.sha256;
  const revRows = await env.DB.prepare(
    'SELECT contract_id, version, contract_sha256, r2_tck_key, tck_sha256 FROM contract_revisions',
  ).all<{
    contract_id: string;
    version: string;
    contract_sha256: string;
    r2_tck_key: string | null;
    tck_sha256: string | null;
  }>();
  for (const r of revRows.results || []) {
    const slug = contractSlug(r.contract_id);
    if (r.contract_sha256) files[`/v0.1/contracts/${slug}/${r.version}/contract.json`] = r.contract_sha256;
    if (r.r2_tck_key && r.tck_sha256) files[`/v0.1/contracts/${slug}/${r.version}/tck.json`] = r.tck_sha256;
  }
  return `${JSON.stringify({ spiVersion: SPI_VERSION, algorithm: 'sha256', count: Object.keys(files).length, files }, null, 2)}\n`;
}

async function signIntegrityPayloadEd25519(
  rawIntegrity: string,
  env: WorkerEnv,
): Promise<{
  readonly spiVersion: string;
  readonly kid: string;
  readonly alg: 'EdDSA';
  readonly target: '/v0.1/integrity.json';
  readonly payloadSha256: string;
  readonly signature: string;
  readonly signedAt: string;
} | null> {
  if (!env.REGISTRY_SIGNING_PRIVATE_JWK) return null;
  try {
    const privateJwk = JSON.parse(env.REGISTRY_SIGNING_PRIVATE_JWK) as JsonWebKey;
    const key = await crypto.subtle.importKey('jwk', privateJwk, { name: 'Ed25519' }, false, ['sign']);
    const sigBuf = await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(rawIntegrity));
    const bytes = new Uint8Array(sigBuf);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    const sigB64Url = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
    return {
      spiVersion: SPI_VERSION,
      kid: env.REGISTRY_SIGNING_KID || 'registry-ed25519-1',
      alg: 'EdDSA',
      target: '/v0.1/integrity.json',
      payloadSha256: await sha256Hex(rawIntegrity),
      signature: sigB64Url,
      signedAt: new Date().toISOString(),
    };
  } catch (err) {
    logError('ed25519 signing failed', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

function getSigningPublicJwks(env: WorkerEnv): { readonly keys: readonly Record<string, unknown>[] } | null {
  if (!env.REGISTRY_SIGNING_PUBLIC_JWK) return null;
  try {
    const pub = JSON.parse(env.REGISTRY_SIGNING_PUBLIC_JWK) as Record<string, unknown>;
    return {
      keys: [
        {
          kid: env.REGISTRY_SIGNING_KID || (typeof pub.kid === 'string' ? pub.kid : 'registry-ed25519-1'),
          kty: 'OKP',
          crv: 'Ed25519',
          alg: 'EdDSA',
          use: 'sig',
          x: pub.x,
        },
      ],
    };
  } catch {
    return null;
  }
}

function makeFederationDeps(): FederationDeps<WorkerEnv> {
  return {
    safeFetch: safeFetchText,
    upsertCatalogItem: (e, item: FederationCatalogUpsertInput) => upsertCatalogItem(e, item),
    lintContract: (c, t) => lintContractServer(c, t),
    checkBreakingChanges: (o, n) => checkBreakingChangesDeep(o, n),
    checkRateLimit: (e, key, maxReq, winSec) => checkRateLimit(e, key, maxReq, winSec),
    authenticatePublisher: (req, e) => authenticatePublisher(req, e),
    sha256Hex,
    classifyNamespace,
    contractSlug,
    CONTRACT_ID_RE,
  };
}

async function generateEmbedding(env: WorkerEnv, text: string): Promise<number[] | null> {
  try {
    const model = (env.EMBEDDING_MODEL || '@cf/baai/bge-base-en-v1.5') as keyof AiModels;
    const out = (await env.AI.run(model, { text: [text.slice(0, 4000)] })) as { data?: number[][] };
    if (Array.isArray(out?.data) && Array.isArray(out.data[0]) && out.data[0].length > 0) {
      return out.data[0];
    }
  } catch (err) {
    logError('embedding generation failed; falling back to lexical', { error: err instanceof Error ? err.message : String(err) });
  }
  return null;
}

async function upsertCatalogItem(
  env: WorkerEnv,
  item: {
    chunkId: string;
    kind: string;
    itemId: string;
    namespace?: string;
    owner?: string | null;
    revision?: string;
    status?: string;
    trust?: string;
    cardinality?: string | null;
    failMode?: string | null;
    title: string;
    summary: string;
    urlPath: string;
    r2Key: string;
    rawContent: string;
    transports?: string[];
    languages?: string[];
    features?: string[];
    tags?: string[];
    synonyms?: string[];
    searchText: string;
    sourceDomain?: string | null;
    embed?: boolean;
  },
): Promise<{ sha256: string; vectorized: boolean }> {
  const hash = await sha256Hex(item.rawContent);
  const tokens = estimateTokens(item.rawContent);
  const now = new Date().toISOString();

  await env.ARTIFACTS.put(item.r2Key, item.rawContent, {
    httpMetadata: {
      contentType: item.r2Key.endsWith('.md')
        ? 'text/markdown; charset=utf-8'
        : item.r2Key.endsWith('.txt')
          ? 'text/plain; charset=utf-8'
          : 'application/json; charset=utf-8',
    },
    customMetadata: {
      chunkId: item.chunkId,
      sha256: hash,
      revision: item.revision || '1.0.0',
      trust: item.trust || 'official',
    },
  });

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO catalog_items (
        chunk_id, kind, item_id, namespace, owner, revision, status, trust, cardinality, fail_mode,
        title, summary, url_path, r2_key, sha256, estimated_tokens,
        transports_json, languages_json, features_json, tags_json, synonyms_json, search_text, source_domain, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chunk_id) DO UPDATE SET
        revision=excluded.revision, status=excluded.status, trust=excluded.trust,
        cardinality=excluded.cardinality, fail_mode=excluded.fail_mode, title=excluded.title,
        summary=excluded.summary, url_path=excluded.url_path, r2_key=excluded.r2_key, sha256=excluded.sha256,
        estimated_tokens=excluded.estimated_tokens, transports_json=excluded.transports_json,
        languages_json=excluded.languages_json, features_json=excluded.features_json,
        tags_json=excluded.tags_json, synonyms_json=excluded.synonyms_json, search_text=excluded.search_text,
        source_domain=excluded.source_domain, updated_at=excluded.updated_at`,
    ).bind(
      item.chunkId,
      item.kind,
      item.itemId,
      item.namespace || 'core',
      item.owner ?? null,
      item.revision || '1.0.0',
      item.status || 'stable',
      item.trust || 'official',
      item.cardinality ?? null,
      item.failMode ?? null,
      item.title,
      item.summary,
      item.urlPath,
      item.r2Key,
      hash,
      tokens,
      JSON.stringify(item.transports || []),
      JSON.stringify(item.languages || []),
      JSON.stringify(item.features || []),
      JSON.stringify(item.tags || []),
      JSON.stringify(item.synonyms || []),
      item.searchText,
      item.sourceDomain ?? null,
      now,
    ),
    env.DB.prepare('DELETE FROM catalog_fts WHERE chunk_id = ?').bind(item.chunkId),
    env.DB.prepare('INSERT INTO catalog_fts (chunk_id, item_id, title, summary, search_text) VALUES (?, ?, ?, ?, ?)').bind(
      item.chunkId,
      item.itemId,
      item.title,
      item.summary,
      item.searchText,
    ),
  ]);

  let vectorized = false;
  if (item.embed !== false) {
    const vec = await generateEmbedding(env, `${item.title}. ${item.summary}. ${item.searchText}`);
    if (vec) {
      try {
        await env.VECTORS.upsert([
          {
            id: item.chunkId,
            values: vec,
            metadata: {
              kind: item.kind,
              cardinality: item.cardinality || 'none',
              trust: item.trust || 'official',
              status: item.status || 'stable',
              itemId: item.itemId,
              urlPath: item.urlPath,
            },
          },
        ]);
        vectorized = true;
      } catch (err) {
        logError('vectorize upsert failed', { chunkId: item.chunkId, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }

  return { sha256: hash, vectorized };
}

async function handleHybridSearch(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  const q = (url.searchParams.get('q') || '').trim();
  const kind = url.searchParams.get('kind') || null;
  const cardinality = url.searchParams.get('cardinality') || null;
  const transport = url.searchParams.get('transport') || null;
  const lang = url.searchParams.get('lang') || null;
  const feature = url.searchParams.get('feature') || null;
  const tag = url.searchParams.get('tag') || null;
  const trust = url.searchParams.get('trust') || null;
  const status = url.searchParams.get('status') || null;
  const namespace = url.searchParams.get('namespace') || null;
  const sourceDomain = url.searchParams.get('sourceDomain') || null;
  const maxTokens = url.searchParams.get('maxTokens') ? Math.max(100, Number(url.searchParams.get('maxTokens'))) : null;
  const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 10));
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);

  const whereClauses: string[] = ["c.status != 'archived'"];
  const whereBinds: unknown[] = [];
  if (kind) {
    whereClauses.push('c.kind = ?');
    whereBinds.push(kind);
  }
  if (cardinality) {
    whereClauses.push('c.cardinality = ?');
    whereBinds.push(cardinality);
  }
  if (trust) {
    whereClauses.push('c.trust = ?');
    whereBinds.push(trust);
  }
  if (status) {
    whereClauses.push('c.status = ?');
    whereBinds.push(status);
  }
  if (namespace) {
    whereClauses.push('c.namespace = ?');
    whereBinds.push(namespace);
  }
  if (sourceDomain) {
    whereClauses.push('c.source_domain = ?');
    whereBinds.push(sourceDomain);
  }
  const whereSql = whereClauses.join(' AND ');

  const matchesFacets = (row: CatalogItemRow): boolean => {
    if (transport && !parseJsonArray(row.transports_json).includes(transport)) return false;
    if (lang && !parseJsonArray(row.languages_json).includes(lang)) return false;
    if (feature && !parseJsonArray(row.features_json).includes(feature)) return false;
    if (tag && !parseJsonArray(row.tags_json).includes(tag)) return false;
    return true;
  };

  // Pure facet browse when no text query supplied
  if (!q) {
    const rows = await env.DB.prepare(`SELECT c.* FROM catalog_items c WHERE ${whereSql} ORDER BY c.kind ASC, c.item_id ASC LIMIT 200`)
      .bind(...whereBinds)
      .all<CatalogItemRow>();
    const allMatching = (rows.results || []).filter(matchesFacets);
    const paged = allMatching.slice(offset, offset + limit);
    const finalHits = [];
    let tokenTotal = 0;
    for (const row of paged) {
      if (maxTokens && finalHits.length > 0 && tokenTotal + (row.estimated_tokens || 0) > maxTokens) continue;
      finalHits.push(formatSearchHit(row, 1.0));
      tokenTotal += row.estimated_tokens || 0;
    }
    const hasMore = offset + paged.length < allMatching.length;
    return jsonResponse(request, {
      ok: true,
      mode: 'facet-browse',
      query: '',
      filters: { kind, cardinality, transport, lang, feature, tag, trust, status, namespace, sourceDomain, maxTokens, offset },
      totalMatches: allMatching.length,
      returned: finalHits.length,
      hasMore,
      nextOffset: hasMore ? offset + paged.length : null,
      estimatedTokensTotal: tokenTotal,
      results: finalHits,
    });
  }

  const rrfScores = new Map<string, number>();
  const rowsByChunk = new Map<string, CatalogItemRow>();
  const ftsQuery = sanitizeFtsQuery(q);

  // Path A: D1 FTS5 BM25 Lexical Search
  if (ftsQuery) {
    try {
      const ftsRes = await env.DB.prepare(
        `SELECT c.*, bm25(catalog_fts) AS bm25_rank
         FROM catalog_fts f
         JOIN catalog_items c ON c.chunk_id = f.chunk_id
         WHERE catalog_fts MATCH ? AND ${whereSql}
         ORDER BY bm25_rank ASC
         LIMIT 40`,
      )
        .bind(ftsQuery, ...whereBinds)
        .all<CatalogItemRow>();
      let rank = 1;
      for (const row of ftsRes.results || []) {
        if (!matchesFacets(row)) continue;
        rowsByChunk.set(row.chunk_id, row);
        const exactBoost = row.item_id.toLowerCase().includes(q.toLowerCase()) ? 0.08 : 0;
        rrfScores.set(row.chunk_id, (rrfScores.get(row.chunk_id) || 0) + 1 / (60 + rank) + exactBoost);
        rank += 1;
      }
    } catch (err) {
      logError('D1 FTS5 query error', { q, error: err instanceof Error ? err.message : String(err) });
    }
  }

  // Path B: Vectorize v2 Semantic Search (Workers AI @cf/baai/bge-base-en-v1.5)
  let usedSemantic = false;
  const queryVec = await generateEmbedding(env, q);
  if (queryVec) {
    try {
      const filter: Record<string, string> = {};
      if (kind) filter.kind = kind;
      if (cardinality) filter.cardinality = cardinality;
      if (trust) filter.trust = trust;
      if (status) filter.status = status;

      const vecRes = await env.VECTORS.query(queryVec, {
        topK: 25,
        returnMetadata: 'indexed',
        ...(Object.keys(filter).length > 0 ? { filter } : {}),
      });
      usedSemantic = true;
      const missingIds: string[] = [];
      for (const m of vecRes.matches || []) {
        if (!rowsByChunk.has(m.id)) missingIds.push(m.id);
      }
      if (missingIds.length > 0) {
        const placeholders = missingIds.map(() => '?').join(',');
        const fetched = await env.DB.prepare(`SELECT * FROM catalog_items WHERE chunk_id IN (${placeholders})`)
          .bind(...missingIds)
          .all<CatalogItemRow>();
        for (const row of fetched.results || []) {
          rowsByChunk.set(row.chunk_id, row);
        }
      }
      let rank = 1;
      for (const m of vecRes.matches || []) {
        const row = rowsByChunk.get(m.id);
        if (!row || !matchesFacets(row)) continue;
        if (m.score >= 0.45) {
          rrfScores.set(m.id, (rrfScores.get(m.id) || 0) + 1 / (60 + rank) + Math.max(0, m.score - 0.5) * 0.05);
          rank += 1;
        }
      }
    } catch (err) {
      logError('Vectorize query failed; serving lexical BM25', { q, error: err instanceof Error ? err.message : String(err) });
    }
  }

  const ranked = [...rrfScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([cid, score]) => ({ row: rowsByChunk.get(cid)!, score }))
    .filter((x) => Boolean(x.row));

  const paged = ranked.slice(offset);
  const finalHits = [];
  let tokenTotal = 0;
  for (const { row, score } of paged) {
    if (finalHits.length >= limit) break;
    if (maxTokens && finalHits.length > 0 && tokenTotal + row.estimated_tokens > maxTokens) continue;
    finalHits.push(formatSearchHit(row, score));
    tokenTotal += row.estimated_tokens || 0;
  }
  const hasMore = offset + finalHits.length < ranked.length;

  return jsonResponse(request, {
    ok: true,
    mode: usedSemantic ? 'hybrid-rrf' : 'lexical-bm25',
    query: q,
    filters: { kind, cardinality, transport, lang, feature, tag, trust, status, namespace, sourceDomain, maxTokens, offset },
    totalMatches: ranked.length,
    returned: finalHits.length,
    hasMore,
    nextOffset: hasMore ? offset + finalHits.length : null,
    estimatedTokensTotal: tokenTotal,
    results: finalHits,
  });
}

function formatSearchHit(r: CatalogItemRow, score: number) {
  return {
    chunkId: r.chunk_id,
    kind: r.kind,
    id: r.item_id,
    revision: r.revision,
    trust: r.trust,
    status: r.status,
    namespace: r.namespace,
    sourceDomain: r.source_domain,
    title: r.title,
    url: r.url_path,
    summary: r.summary,
    estimatedTokens: r.estimated_tokens,
    facets: {
      kind: r.kind,
      cardinality: r.cardinality,
      failMode: r.fail_mode,
      trust: r.trust,
      transports: parseJsonArray(r.transports_json),
      languages: parseJsonArray(r.languages_json),
      features: parseJsonArray(r.features_json),
      tags: parseJsonArray(r.tags_json),
    },
    score: Number(score.toFixed(5)),
  };
}

async function handleApiRoute(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  await ensureEcosystemSchema(env);
  const pathname = url.pathname;

  // 0a. Publisher Auth, OIDC Registration, Domain Challenges & Token Management (/api/v0.1/auth/*)
  if (pathname.startsWith('/api/v0.1/auth/')) {
    const authResp = await handleAuthRoute(request, env, url);
    if (authResp) return authResp;
  }

  // 0b. Federated Self-Hosted Domain Index (/api/v0.1/federate*)
  if (pathname === '/api/v0.1/federate' || pathname.startsWith('/api/v0.1/federate/')) {
    const fedResp = await handleFederationRoute(request, env, url, makeFederationDeps());
    if (fedResp) return fedResp;
  }

  // 0c. Contract Deprecate/Yank/Archive & Provider Directory / TCK Attestations
  if (
    pathname === '/v0.1/providers/index.json' ||
    pathname === '/api/v0.1/providers' ||
    /^\/api\/v0\.1\/contracts\/[^/]+\/deprecate$/.test(pathname) ||
    /^\/api\/v0\.1\/contracts\/[^/]+\/[^/]+\/yank$/.test(pathname) ||
    (request.method === 'DELETE' && /^\/api\/v0\.1\/contracts\/[^/]+$/.test(pathname))
  ) {
    let authCtx: AuthContext | null = null;
    if (request.headers.get('authorization')) {
      const a = await authenticatePublisher(request, env);
      if (a.ok) authCtx = a;
    }
    const lcResp = await handleLifecycleRoute(request, env, url, authCtx);
    if (lcResp) return lcResp;
  }

  // 1. /.well-known/harness-spi.json
  if (pathname === '/.well-known/harness-spi.json') {
    const counts = await env.DB.prepare(
      "SELECT kind, COUNT(*) AS cnt FROM catalog_items WHERE status != 'archived' GROUP BY kind",
    ).all<{ kind: string; cnt: number }>();
    const fedCount = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM federated_domains WHERE verified = 1 AND status = 'active'").first<{ cnt: number }>();
    let providerCount = 0;
    try {
      const pCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM provider_attestations').first<{ cnt: number }>();
      providerCount = pCount?.cnt ?? 0;
    } catch {
      // Pre-migration fallback
    }
    const countMap = Object.fromEntries((counts.results || []).map((r) => [r.kind, r.cnt]));
    const jwks = getSigningPublicJwks(env);
    return jsonResponse(request, {
      spiVersion: SPI_VERSION,
      registryId: env.REGISTRY_ID || 'open-harness-spi',
      name: env.REGISTRY_NAME || 'Harness SPI Official Framework Catalog',
      catalogVersion: CATALOG_VERSION,
      baseUrl: env.REGISTRY_BASE_URL || url.origin,
      updatedAt: new Date().toISOString(),
      integrity: {
        algorithm: 'sha256',
        manifestUrl: '/v0.1/integrity.json',
        ...(jwks ? { signatureUrl: '/v0.1/integrity.sig.json', signatureAlgorithm: 'EdDSA' } : {}),
      },
      ...(jwks ? { jwks } : {}),
      endpoints: {
        llms: '/llms.txt',
        llmsFull: '/llms-full.txt',
        openapi: '/openapi.json',
        spec: '/v0.1/spec.json',
        specMarkdown: '/v0.1/spec.md',
        search: '/v0.1/search',
        searchIndex: '/v0.1/search-index.json',
        bundle: '/v0.1/bundle',
        feed: '/v0.1/feed.json',
        chunks: '/v0.1/chunks/index.json',
        schemas: '/v0.1/schemas/index.json',
        contracts: '/v0.1/contracts/index.json',
        providers: '/v0.1/providers/index.json',
        baseObjects: '/v0.1/base-objects/index.json',
        patterns: '/v0.1/patterns/index.json',
        tck: '/v0.1/tck/index.json',
        kernelTck: '/v0.1/tck/kernel-tck.json',
        templates: '/v0.1/templates/index.json',
        publish: '/api/v0.1/publish',
        federate: '/api/v0.1/federate',
        auth: '/api/v0.1/auth',
      },
      counts: { ...countMap, providers: providerCount, federatedDomains: fedCount?.cnt ?? 0 },
      capabilities: {
        cors: true,
        etag: true,
        contentNegotiation: ['application/json', 'text/markdown'],
        fieldProjection: true,
        serverSearch: ['lexical-bm25-fts5', 'semantic-vectorize', 'hybrid-rrf', 'faceted'],
        offlineSearchIndex: true,
        bundleHydration: true,
        communityPublishing: true,
        oidcPublishing: true,
        domainChallengeVerification: true,
        federatedDomainIndex: true,
        hardenedFederation: true,
        scopedCatalogs: true,
        providerDirectory: true,
        contractDeprecationAndYank: true,
        ed25519Signing: Boolean(jwks),
        semverRanges: true,
        versionedTck: true,
        preReleaseChannels: true,
      },
    });
  }

  // 2. /llms.txt & /llms-full.txt
  if (pathname === '/llms.txt' || pathname === '/llms-full.txt') {
    const rows = await env.DB.prepare(
      "SELECT kind, item_id, revision, trust, cardinality, fail_mode, summary, url_path, languages_json FROM catalog_items WHERE status != 'archived' ORDER BY kind ASC, trust DESC, item_id ASC",
    ).all<CatalogItemRow>();
    const contracts = (rows.results || []).filter((r) => r.kind === 'contract');
    const baseObjs = (rows.results || []).filter((r) => r.kind === 'base-object');
    const patterns = (rows.results || []).filter((r) => r.kind === 'pattern');

    const lines = [
      '# Harness SPI — Open Service Provider Interface (https://harness-spi.helms.ai)',
      '',
      '> Deterministic Plugin-to-Plugin IoC / DI, Extension Points, Pipelines, IPC, and Typed Events for AI Coding Harnesses.',
      '> Access Stack: MCP / MCP Apps -> Contract-Bound CLI (`harness-spi`) -> HTTP Base Access Model (Cloudflare D1 FTS5 + R2 + Vectorize v2).',
      '',
      '## AI Discovery & Search Endpoints',
      '- Discovery Manifest: `/.well-known/harness-spi.json`',
      '- OpenAPI 3.1 Contract: `/openapi.json`',
      '- Hybrid Semantic + BM25 Search: `/v0.1/search?q=<query>&kind=<contract|base-object|pattern|tck>&lang=<esm|ts|python|go|bash>`',
      '- Single-Shot Construction Bundle: `/v0.1/bundle?contract=<id>&role=<provider|consumer>&lang=<lang>`',
      '- What’s New Feed: `/v0.1/feed.json`',
      '- SHA-256 Integrity Manifest: `/v0.1/integrity.json`',
      '- OKF Documentation Index: `/docs-index.json` and `/docs.json`',
      '',
      `## Registered Contracts (${contracts.length})`,
      ...contracts.map((c) => `- \`${c.item_id}\` (v${c.revision}, ${c.trust}, ${c.cardinality || 'singleton'}, ${c.fail_mode || 'fail-open'}): ${c.summary} — \`${c.url_path}\``),
      '',
      `## Polyglot Base Objects (${baseObjs.length})`,
      ...baseObjs.map((b) => `- \`${b.item_id}\` (${parseJsonArray(b.languages_json).join(', ')}): ${b.summary} — \`${b.url_path}\``),
      '',
      `## Pluggability Patterns (${patterns.length})`,
      ...patterns.map((p) => `- \`${p.item_id}\` (${p.cardinality || 'singleton'}): ${p.summary} — \`${p.url_path}\``),
      '',
    ];
    let text = lines.join('\n');
    if (pathname === '/llms-full.txt') {
      const specObj = await env.ARTIFACTS.get('v0.1/spec.md');
      if (specObj) {
        text += `\n---\n\n${await specObj.text()}`;
      }
    }
    return respondWithEtag(request, text, 'text/plain; charset=utf-8');
  }

  // 3. /openapi.json
  if (pathname === '/openapi.json') {
    const obj = await env.ARTIFACTS.get('openapi.json');
    if (obj) {
      return respondWithEtag(request, await obj.text(), 'application/json; charset=utf-8');
    }
    return jsonResponse(request, {
      openapi: '3.1.0',
      info: { title: 'Harness SPI Edge Registry API', version: '0.1.0' },
      servers: [{ url: env.REGISTRY_BASE_URL || url.origin }],
      paths: {
        '/.well-known/harness-spi.json': { get: { summary: 'Root SPI Framework Discovery Document' } },
        '/v0.1/search': { get: { summary: 'Hybrid Vectorize v2 + D1 FTS5 BM25 RRF Search' } },
        '/v0.1/bundle': { get: { summary: 'Single-shot Plugin Construction Bundle' } },
        '/v0.1/feed.json': { get: { summary: 'What’s New Changelog Feed' } },
        '/api/v0.1/publish': { post: { summary: 'Publish Immutable SemVer Community/Org Contract Revision' } },
        '/api/v0.1/federate': {
          get: { summary: 'List Verified Federated Domains' },
          post: { summary: 'Register & Verify a Self-Hosted /.well-known/harness-spi.json Domain' },
        },
      },
    });
  }

  // 4. /v0.1/search
  if (pathname === '/v0.1/search') {
    return handleHybridSearch(request, env, url);
  }

  // 5. /v0.1/integrity.json & /v0.1/integrity.sig.json (live SHA-256 map across catalog_items + immutable contract_revisions)
  if (pathname === '/v0.1/integrity.json') {
    const manifestStr = await buildIntegrityManifestString(env);
    return respondWithEtag(request, manifestStr, 'application/json; charset=utf-8');
  }
  if (pathname === '/v0.1/integrity.sig.json') {
    const manifestStr = await buildIntegrityManifestString(env);
    const sig = await signIntegrityPayloadEd25519(manifestStr, env);
    if (!sig) {
      return jsonResponse(request, { ok: false, error: 'Registry Ed25519 signing key is not configured' }, 404);
    }
    return jsonResponse(request, sig);
  }

  // 6. /v0.1/feed.json
  if (pathname === '/v0.1/feed.json') {
    const rows = await env.DB.prepare(
      'SELECT id, event_type, contract_id, version, trust, summary, actor, created_at FROM changelog_events ORDER BY created_at DESC LIMIT 50',
    ).all();
    return jsonResponse(request, { ok: true, spiVersion: SPI_VERSION, items: rows.results || [] });
  }

  // 7. /v0.1/search-index.json (for offline client-side BM25 fallback)
  if (pathname === '/v0.1/search-index.json') {
    const rows = await env.DB.prepare("SELECT * FROM catalog_items WHERE status != 'archived' ORDER BY kind ASC, item_id ASC").all<CatalogItemRow>();
    const docs = (rows.results || []).map((r) => {
      const tokens = r.search_text
        .toLowerCase()
        .replace(/[^a-z0-9@._/-]+/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 2);
      return {
        chunkId: r.chunk_id,
        kind: r.kind,
        id: r.item_id,
        title: r.title,
        url: r.url_path,
        summary: r.summary,
        estimatedTokens: r.estimated_tokens,
        facets: {
          kind: r.kind,
          cardinality: r.cardinality,
          failMode: r.fail_mode,
          trust: r.trust,
          transports: parseJsonArray(r.transports_json),
          languages: parseJsonArray(r.languages_json),
          features: parseJsonArray(r.features_json),
          tags: parseJsonArray(r.tags_json),
        },
        tokens,
      };
    });
    const avgDocLen = docs.length > 0 ? docs.reduce((s, d) => s + d.tokens.length, 0) / docs.length : 1;
    const docFreq: Record<string, number> = {};
    for (const d of docs) {
      for (const tok of new Set(d.tokens)) docFreq[tok] = (docFreq[tok] || 0) + 1;
    }
    return jsonResponse(request, {
      spiVersion: SPI_VERSION,
      algorithm: 'bm25-faceted-v1',
      docCount: docs.length,
      avgDocLen,
      docFreq,
      documents: docs,
    });
  }

  // 8. /v0.1/bundle (single-shot construction bundle hydrated from R2 + D1, with optional ?version=<semver>)
  if (pathname === '/v0.1/bundle') {
    const contractId = url.searchParams.get('contract');
    if (!contractId) return jsonResponse(request, { ok: false, error: 'Missing required query param "contract"' }, 400);
    const requestedVersion = url.searchParams.get('version');
    const role = url.searchParams.get('role') || 'provider';
    const lang = url.searchParams.get('lang') || 'esm';
    const transport = url.searchParams.get('transport') || 'exec';
    const slug = contractSlug(contractId);

    let contract: Record<string, unknown> | null = null;
    let revRecord: { r2_contract_key: string; r2_tck_key: string | null } | null = null;
    if (requestedVersion) {
      revRecord = await env.DB.prepare(
        'SELECT r2_contract_key, r2_tck_key FROM contract_revisions WHERE contract_id = ? AND version = ?',
      )
        .bind(contractId, requestedVersion)
        .first<{ r2_contract_key: string; r2_tck_key: string | null }>();
      const pinnedKey = revRecord?.r2_contract_key || `contracts/${slug}/${requestedVersion}/contract.json`;
      const pinnedObj = await env.ARTIFACTS.get(pinnedKey);
      if (pinnedObj) contract = JSON.parse(await pinnedObj.text()) as Record<string, unknown>;
    }
    if (!contract) {
      const cRow = await env.DB.prepare("SELECT * FROM catalog_items WHERE kind = 'contract' AND (item_id = ? OR url_path = ?)")
        .bind(contractId, `/v0.1/contracts/${slug}.json`)
        .first<CatalogItemRow>();
      if (!cRow) return jsonResponse(request, { ok: false, error: `Unknown contract "${contractId}"` }, 404);
      const cObj = await env.ARTIFACTS.get(cRow.r2_key);
      if (!cObj) return jsonResponse(request, { ok: false, error: 'Contract artifact missing in R2' }, 404);
      contract = JSON.parse(await cObj.text()) as Record<string, unknown>;
    }

    const loadR2Json = async (key: string): Promise<Record<string, unknown> | null> => {
      const o = await env.ARTIFACTS.get(key);
      if (!o) return null;
      return JSON.parse(await o.text()) as Record<string, unknown>;
    };

    const resolvedRev = requestedVersion || String(contract.version || '1.0.0');
    if (!revRecord) {
      revRecord = await env.DB.prepare(
        'SELECT r2_contract_key, r2_tck_key FROM contract_revisions WHERE contract_id = ? AND version = ?',
      )
        .bind(contractId, resolvedRev)
        .first<{ r2_contract_key: string; r2_tck_key: string | null }>();
    }
    const tck =
      (revRecord?.r2_tck_key ? await loadR2Json(revRecord.r2_tck_key) : null) ||
      (await loadR2Json(`contracts/${slug}/${resolvedRev}/tck.json`)) ||
      (await loadR2Json(`v0.1/tck/${slug}.tck.json`));
    const tckUrl =
      revRecord?.r2_tck_key
        ? `/v0.1/contracts/${slug}/${resolvedRev}/tck.json`
        : `/v0.1/tck/${slug}.tck.json`;
    const template = (await loadR2Json(`v0.1/templates/${role}.json`)) || (await loadR2Json('v0.1/templates/provider.json'));

    const baseIds = new Set<string>();
    if (role === 'consumer') {
      baseIds.add('spi-container-lite');
      baseIds.add('spi-container-full');
      if (contract.cardinality === 'collection') baseIds.add('collection-extension');
      else if (contract.cardinality === 'pipeline') baseIds.add('pipeline-middleware');
      else baseIds.add('singleton-consumer');
    } else if (role === 'extension-contributor') {
      baseIds.add('collection-extension');
    } else if (role === 'pipeline-guard') {
      baseIds.add('pipeline-middleware');
      baseIds.add('singleton-provider');
    } else {
      baseIds.add('singleton-provider');
      if (transport === 'ipc' || transport === 'hybrid') baseIds.add('wire-codec');
    }
    if (Array.isArray(contract.events) && contract.events.length > 0) baseIds.add('event-pubsub');

    const baseObjects: Record<string, unknown> = {};
    for (const id of baseIds) {
      const raw = await loadR2Json(`v0.1/base-objects/${id}.json`);
      if (!raw) continue;
      const filtered = filterBaseObjectLang(raw, lang);
      const impls = filtered.implementations as Record<string, unknown> | undefined;
      baseObjects[id] = impls && Object.keys(impls).length > 0 ? filtered : raw;
    }

    return jsonResponse(request, {
      ok: true,
      spiVersion: SPI_VERSION,
      bundleType: 'plugin-construction-bundle',
      request: { contract: contractId, role, lang, transport },
      contract,
      template,
      baseObjects,
      schemas: {
        capabilities: await loadR2Json('v0.1/schemas/capabilities.schema.json'),
        providerDescriptor: await loadR2Json('v0.1/schemas/provider-descriptor.schema.json'),
        wireEnvelope: await loadR2Json('v0.1/schemas/wire-envelope.schema.json'),
      },
      tckSummary: tck
        ? {
            contract: tck.contract,
            checks: Array.isArray(tck.checks) ? tck.checks.length : 0,
            requiredFeatures: tck.requiredFeatures || [],
            tckUrl,
          }
        : null,
    });
  }

  // 9. Dynamic /v0.1/{contracts,base-objects,patterns,schemas,tck,templates,chunks}/index.json from D1
  const idxMatch = pathname.match(/^\/v0\.1\/(contracts|base-objects|patterns|schemas|tck|templates|chunks)\/index\.json$/);
  if (idxMatch) {
    const section = idxMatch[1];
    if (section === 'chunks') {
      const rows = await env.DB.prepare("SELECT chunk_id, kind, item_id, url_path, sha256, estimated_tokens, summary, tags_json, trust FROM catalog_items WHERE status != 'archived' ORDER BY kind, item_id").all<CatalogItemRow>();
      return jsonResponse(request, {
        spiVersion: SPI_VERSION,
        count: (rows.results || []).length,
        chunks: (rows.results || []).map((r) => ({
          chunkId: r.chunk_id,
          kind: r.kind,
          id: r.item_id,
          trust: r.trust,
          url: r.url_path,
          sha256: r.sha256,
          estimatedTokens: r.estimated_tokens,
          summary: r.summary,
          tags: parseJsonArray(r.tags_json),
        })),
      });
    }
    const kindBySection: Record<string, string> = {
      contracts: 'contract',
      'base-objects': 'base-object',
      patterns: 'pattern',
      schemas: 'schema',
      tck: 'tck',
      templates: 'template',
    };
    const rows = await env.DB.prepare("SELECT * FROM catalog_items WHERE kind = ? AND status != 'archived' ORDER BY trust DESC, item_id ASC")
      .bind(kindBySection[section])
      .all<CatalogItemRow>();
    return jsonResponse(request, {
      spiVersion: SPI_VERSION,
      count: (rows.results || []).length,
      items: (rows.results || []).map((r) => ({
        id: r.item_id,
        name: r.title,
        version: r.revision,
        trust: r.trust,
        status: r.status,
        namespace: r.namespace,
        sourceDomain: r.source_domain,
        cardinality: r.cardinality,
        failMode: r.fail_mode,
        languages: parseJsonArray(r.languages_json),
        supportedTransports: parseJsonArray(r.transports_json),
        tags: parseJsonArray(r.tags_json),
        summary: r.summary,
        url: r.url_path,
        sha256: r.sha256,
        estimatedTokens: r.estimated_tokens,
      })),
    });
  }

  // 10a. Published SemVer revisions list for a channel: /v0.1/contracts/<slug>/versions.json
  const versMatch = pathname.match(/^\/v0\.1\/contracts\/([^/]+)\/versions\.json$/);
  if (versMatch) {
    const slug = versMatch[1];
    const contractId = slug.replace(/__/g, '/');
    const revRows = await env.DB.prepare(
      'SELECT contract_id, version, r2_contract_key, r2_tck_key, contract_sha256, tck_sha256, publisher, trust, status, published_at FROM contract_revisions WHERE contract_id = ?',
    )
      .bind(contractId)
      .all<{
        contract_id: string;
        version: string;
        r2_contract_key: string;
        r2_tck_key: string | null;
        contract_sha256: string;
        tck_sha256: string | null;
        publisher: string;
        trust: string;
        status: string;
        published_at: string;
      }>();
    const list = [...(revRows.results || [])].sort((a, b) => compareSemver(b.version, a.version));
    if (list.length === 0) {
      return jsonResponse(request, { ok: false, error: `No revisions published for contract "${contractId}"` }, 404);
    }
    const latest = list[0].version;
    const latestStable = list.find((r) => !r.version.includes('-'))?.version || null;
    return jsonResponse(request, {
      spiVersion: SPI_VERSION,
      contract: contractId,
      latest,
      latestStable,
      versions: list.map((r) => ({
        version: r.version,
        status: r.status,
        trust: r.trust,
        publisher: r.publisher,
        publishedAt: r.published_at,
        contractUrl: `/v0.1/contracts/${slug}/${r.version}/contract.json`,
        contractSha256: r.contract_sha256,
        tckUrl: r.r2_tck_key ? `/v0.1/contracts/${slug}/${r.version}/tck.json` : null,
        tckSha256: r.tck_sha256,
      })),
    });
  }

  // 10b. Immutable SemVer revision endpoint: /v0.1/contracts/<slug>/<semver>/(contract|tck).json
  const immMatch = pathname.match(/^\/v0\.1\/contracts\/([^/]+)\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\/(contract|tck)\.json$/);
  if (immMatch) {
    const [, slug, version, fileKind] = immMatch;
    const contractId = slug!.replace(/__/g, '/');
    const revRow = await env.DB.prepare(
      'SELECT r2_contract_key, r2_tck_key, status FROM contract_revisions WHERE contract_id = ? AND version = ?',
    )
      .bind(contractId, version)
      .first<Pick<ContractRevisionRow, 'r2_contract_key' | 'r2_tck_key' | 'status'>>();
    const key =
      (fileKind === 'tck' ? revRow?.r2_tck_key : revRow?.r2_contract_key) ||
      `contracts/${slug}/${version}/${fileKind}.json`;
    const obj = await env.ARTIFACTS.get(key);
    if (!obj) return jsonResponse(request, { ok: false, error: `Immutable revision not found: ${pathname}` }, 404);
    const immExtra: Record<string, string> = {
      'cache-control': 'public, max-age=31536000, immutable',
      'x-contract-version': version!,
    };
    if (revRow?.status === 'yanked') immExtra['x-contract-yanked'] = 'true';
    return respondWithEtag(request, await obj.text(), 'application/json; charset=utf-8', 200, immExtra);
  }

  // 11. Floating /v0.1/* artifact retrieval from R2 (with ?fields=, ?lang=, and Accept: text/markdown)
  if (pathname.startsWith('/v0.1/')) {
    const normalizedPath = pathname.endsWith('.json') || pathname.endsWith('.md') || pathname.endsWith('.txt') ? pathname : `${pathname}.json`;
    const row = await env.DB.prepare('SELECT r2_key, revision, trust FROM catalog_items WHERE url_path = ?')
      .bind(normalizedPath)
      .first<{ r2_key: string; revision: string; trust: string }>();
    const r2Key = row?.r2_key || normalizedPath.replace(/^\/+/, '');
    const obj = await env.ARTIFACTS.get(r2Key);
    if (!obj) return jsonResponse(request, { ok: false, error: `Not found: ${pathname}` }, 404);
    const raw = await obj.text();
    const extra: Record<string, string> = {};
    if (row?.revision) extra['x-contract-version'] = row.revision;
    if (row?.trust) extra['x-contract-trust'] = row.trust;

    if (normalizedPath.endsWith('.md')) return respondWithEtag(request, raw, 'text/markdown; charset=utf-8', 200, extra);
    if (normalizedPath.endsWith('.txt')) return respondWithEtag(request, raw, 'text/plain; charset=utf-8', 200, extra);

    const fields = url.searchParams.get('fields');
    const lang = url.searchParams.get('lang');
    const accept = (request.headers.get('accept') || '').toLowerCase();
    const wantsMd = accept.includes('text/markdown') && !accept.includes('application/json');

    if (!fields && !lang && !wantsMd) {
      return respondWithEtag(request, raw, 'application/json; charset=utf-8', 200, extra);
    }
    let parsed = JSON.parse(raw) as Record<string, unknown>;
    if (lang && normalizedPath.startsWith('/v0.1/base-objects/')) parsed = filterBaseObjectLang(parsed, lang);
    if (fields) parsed = projectFields(parsed, fields);
    if (wantsMd) return respondWithEtag(request, renderMarkdown(normalizedPath, parsed), 'text/markdown; charset=utf-8', 200, extra);
    return jsonResponse(request, parsed, 200, extra);
  }

  // 12. POST /api/v0.1/admin/seed (CI & initial core catalog seeding into R2 + D1 + FTS5 + Vectorize v2)
  if (pathname === '/api/v0.1/admin/seed' && request.method === 'POST') {
    const auth = await authenticatePublisher(request, env);
    if (!auth.ok || !auth.isAdmin) {
      return jsonResponse(request, { ok: false, error: auth.ok ? 'Admin token required' : auth.error }, 401);
    }
    const body = (await request.json()) as {
      items?: Array<Parameters<typeof upsertCatalogItem>[1]>;
      rawBlobs?: Array<{ r2Key: string; content: string }>;
    };
    let seededItems = 0;
    let vectorizedCount = 0;
    for (const blob of body.rawBlobs || []) {
      await env.ARTIFACTS.put(blob.r2Key, blob.content, {
        httpMetadata: { contentType: blob.r2Key.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8' },
      });
    }
    for (const item of body.items || []) {
      const res = await upsertCatalogItem(env, item);
      if (item.kind === 'contract') {
        // Also archive immutable SemVer contract copy in R2 + contract_revisions
        const slug = contractSlug(item.itemId);
        const rev = item.revision || '1.0.0';
        const immKey = `contracts/${slug}/${rev}/contract.json`;
        await env.ARTIFACTS.put(immKey, item.rawContent, { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
        await env.DB.prepare(
          `INSERT INTO contract_revisions (contract_id, version, r2_contract_key, contract_sha256, publisher, trust, status, published_at)
           VALUES (?, ?, ?, ?, 'open-harness-spi', 'official', 'stable', ?)
           ON CONFLICT(contract_id, version) DO UPDATE SET r2_contract_key=excluded.r2_contract_key, contract_sha256=excluded.contract_sha256`,
        )
          .bind(item.itemId, rev, immKey, res.sha256, new Date().toISOString())
          .run();
      } else if (item.kind === 'tck') {
        // Archive immutable SemVer TCK copy in R2 and link into contract_revisions
        const slug = contractSlug(item.itemId);
        const rev = item.revision || '1.0.0';
        const immTckKey = `contracts/${slug}/${rev}/tck.json`;
        await env.ARTIFACTS.put(immTckKey, item.rawContent, { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
        await env.DB.prepare(
          `UPDATE contract_revisions SET r2_tck_key = ?, tck_sha256 = ? WHERE contract_id = ? AND version = ?`,
        )
          .bind(immTckKey, res.sha256, item.itemId, rev)
          .run();
      }
      seededItems += 1;
      if (res.vectorized) vectorizedCount += 1;
    }
    await env.DB.prepare(
      'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(crypto.randomUUID(), 'core.seeded', null, CATALOG_VERSION, 'official', `Seeded ${seededItems} official core catalog artifacts (${vectorizedCount} vectorized)`, 'admin', new Date().toISOString())
      .run();
    logInfo('core catalog seeded', { seededItems, vectorizedCount });
    return jsonResponse(request, { ok: true, seededItems, vectorizedCount });
  }

  // 13. POST /api/v0.1/publish (Hybrid Community / Org / Core Contract Publishing with Lint, Deep Breaking Check, Rate Limit & Stable Latest Protection)
  if (pathname === '/api/v0.1/publish' && request.method === 'POST') {
    const auth = await authenticatePublisher(request, env);
    if (!auth.ok) return jsonResponse(request, { ok: false, error: auth.error }, 401);
    if (!auth.isAdmin && !auth.scopes.includes('*') && !auth.scopes.includes('publish')) {
      return jsonResponse(request, { ok: false, error: 'Token lacks "publish" scope' }, 403);
    }

    const rl = await checkRateLimit(env, `publish:${auth.handle}`, 30, 3600);
    if (!rl.ok) {
      return jsonResponse(request, { ok: false, error: 'Publish rate limit exceeded; retry later' }, 429);
    }

    const rawBodyText = await request.text();
    if (new TextEncoder().encode(rawBodyText).length > MAX_CONTRACT_BYTES * 2) {
      return jsonResponse(request, { ok: false, error: `Payload exceeds maximum size (${MAX_CONTRACT_BYTES} bytes limit)` }, 413);
    }

    let body: { contract?: Record<string, unknown>; tck?: Record<string, unknown> | null };
    try {
      body = JSON.parse(rawBodyText) as { contract?: Record<string, unknown>; tck?: Record<string, unknown> | null };
    } catch {
      return jsonResponse(request, { ok: false, error: 'Invalid JSON request body' }, 400);
    }

    const contract = body.contract;
    const tck = body.tck || null;
    if (!contract || typeof contract.id !== 'string' || !CONTRACT_ID_RE.test(contract.id)) {
      return jsonResponse(request, { ok: false, error: 'Invalid or missing contract.id' }, 400);
    }
    const sv = parseSemver(String(contract.version || ''));
    if (!sv) return jsonResponse(request, { ok: false, error: 'Invalid SemVer contract.version' }, 400);
    if (!contractVersionMatchesChannel(contract.id, sv.raw)) {
      return jsonResponse(
        request,
        { ok: false, error: `Contract version "${sv.raw}" does not match compatibility-epoch channel "${contract.id}"` },
        400,
      );
    }

    const lint = lintContractServer(contract, tck);
    if (!lint.ok) {
      return jsonResponse(
        request,
        { ok: false, error: 'Contract lint failed', errors: lint.errors, warnings: lint.warnings },
        400,
      );
    }

    const ns = classifyNamespace(contract.id);
    if (ns.tier === 'core' && !auth.isAdmin) {
      return jsonResponse(request, { ok: false, error: 'Bare core contracts require registry maintainer authorization' }, 403);
    }
    if (!auth.isAdmin && !auth.allowedPrefixes.includes('*')) {
      const allowed = auth.allowedPrefixes.some((p) => contract.id === p || String(contract.id).startsWith(p));
      if (!allowed) {
        return jsonResponse(request, { ok: false, error: `Publisher "${auth.handle}" is not authorized for "${contract.id}"` }, 403);
      }
    }

    // Immutability check: refuse overwriting an already-published SemVer revision!
    const existingRev = await env.DB.prepare('SELECT version FROM contract_revisions WHERE contract_id = ? AND version = ?')
      .bind(contract.id, String(contract.version))
      .first();
    if (existingRev) {
      return jsonResponse(
        request,
        { ok: false, error: `Revision ${contract.id}@${String(contract.version)} is immutable and already published. Bump SemVer version.` },
        409,
      );
    }

    // Automated deep SemVer breaking-change check against previous latest revision on this @major
    const prevRow = await env.DB.prepare("SELECT r2_key, revision FROM catalog_items WHERE kind = 'contract' AND item_id = ?")
      .bind(contract.id)
      .first<{ r2_key: string; revision: string }>();
    if (prevRow) {
      const prevObj = await env.ARTIFACTS.get(prevRow.r2_key);
      if (prevObj) {
        const prevContract = JSON.parse(await prevObj.text()) as Record<string, unknown>;
        const breaking = checkBreakingChangesDeep(prevContract, contract);
        if (breaking.length > 0) {
          const nextChannel = ns.preReleaseChannel ? `@0.${(ns.minor ?? 0) + 1}` : `@${ns.major + 1}`;
          return jsonResponse(
            request,
            {
              ok: false,
              error: `Breaking changes detected against ${contract.id} v${prevRow.revision}; bump contract compatibility epoch to ${nextChannel}`,
              breaking,
            },
            422,
          );
        }
      }
    }

    const slug = contractSlug(contract.id);
    const version = String(contract.version);
    const contractRaw = `${JSON.stringify(contract, null, 2)}\n`;
    const immContractKey = `contracts/${slug}/${version}/contract.json`;
    const contractSha = await sha256Hex(contractRaw);
    await env.ARTIFACTS.put(immContractKey, contractRaw, { httpMetadata: { contentType: 'application/json; charset=utf-8' } });

    let immTckKey: string | null = null;
    let tckSha: string | null = null;
    let tckRaw: string | null = null;
    if (tck) {
      tckRaw = `${JSON.stringify(tck, null, 2)}\n`;
      immTckKey = `contracts/${slug}/${version}/tck.json`;
      tckSha = await sha256Hex(tckRaw);
      await env.ARTIFACTS.put(immTckKey, tckRaw, { httpMetadata: { contentType: 'application/json; charset=utf-8' } });
    }

    const now = new Date().toISOString();
    const revStatus = String(contract.status || 'stable');
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO contract_revisions (contract_id, version, r2_contract_key, r2_tck_key, contract_sha256, tck_sha256, publisher, trust, status, published_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(contract.id, version, immContractKey, immTckKey, contractSha, tckSha, auth.handle, auth.trust, revStatus, now),
      env.DB.prepare(
        'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(crypto.randomUUID(), prevRow ? 'contract.updated' : 'contract.published', contract.id, version, auth.trust, `${prevRow ? 'Updated' : 'Published'} ${contract.id} v${version}`, auth.handle, now),
    ]);

    // Only promote floating latest alias when the newly published SemVer is the highest non-yanked stable (or best available) revision!
    const allRevRows = await env.DB.prepare('SELECT version, status FROM contract_revisions WHERE contract_id = ?')
      .bind(contract.id)
      .all<{ version: string; status: string }>();
    const bestFloating = selectLatestFloatingVersion(allRevRows.results || []) || version;
    let vectorized = false;
    let promotedFloating = false;

    if (bestFloating === version) {
      promotedFloating = true;
      if (tck && tckRaw) {
        await upsertCatalogItem(env, {
          chunkId: `tck:${contract.id}`,
          kind: 'tck',
          itemId: contract.id,
          namespace: ns.tier,
          owner: ns.owner,
          revision: version,
          status: revStatus,
          trust: auth.trust,
          title: `TCK Conformance Suite for ${contract.id}`,
          summary: String(tck.summary || `TCK suite for ${contract.id}`),
          urlPath: `/v0.1/tck/${slug}.tck.json`,
          r2Key: `v0.1/tck/${slug}.tck.json`,
          rawContent: tckRaw,
          tags: ['tck', 'conformance', contract.id],
          searchText: `tck conformance verify ${contract.id} ${String(tck.summary || '')}`,
        });
      }

      const searchText = [
        contract.id,
        String(contract.name || ''),
        String(contract.summary || ''),
        String(contract.cardinality || ''),
        ...(Array.isArray(contract.tags) ? contract.tags : []),
        ...(Array.isArray(contract.synonyms) ? contract.synonyms : []),
        ...Object.keys((contract.operations || {}) as Record<string, unknown>),
      ].join(' ');

      const indexed = await upsertCatalogItem(env, {
        chunkId: `contract:${contract.id}`,
        kind: 'contract',
        itemId: contract.id,
        namespace: ns.tier,
        owner: ns.owner,
        revision: version,
        status: revStatus,
        trust: auth.trust,
        cardinality: String(contract.cardinality || 'singleton'),
        failMode: String(contract.failMode || 'fail-open'),
        title: `${String(contract.name || contract.id)} (${contract.id})`,
        summary: String(contract.summary || ''),
        urlPath: `/v0.1/contracts/${slug}.json`,
        r2Key: `v0.1/contracts/${slug}.json`,
        rawContent: contractRaw,
        transports: Array.isArray(contract.supportedTransports) ? contract.supportedTransports.map(String) : [],
        features: [
          ...(((contract.features as { required?: string[] })?.required) || []),
          ...(((contract.features as { optional?: string[] })?.optional) || []),
        ],
        tags: Array.isArray(contract.tags) ? contract.tags.map(String) : [],
        synonyms: Array.isArray(contract.synonyms) ? contract.synonyms.map(String) : [],
        searchText,
      });
      vectorized = indexed.vectorized;
    }

    return jsonResponse(
      request,
      {
        ok: true,
        contract: contract.id,
        version,
        trust: auth.trust,
        sha256: contractSha,
        vectorized,
        promotedFloating,
        floatingVersion: bestFloating,
        immutableUrl: `/v0.1/contracts/${slug}/${version}/contract.json`,
        floatingUrl: `/v0.1/contracts/${slug}.json`,
      },
      201,
    );
  }

  return jsonResponse(request, { ok: false, error: `Unknown SPI endpoint: ${pathname}` }, 404);
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);
    const p = url.pathname;
    const isRegistryPath =
      p.startsWith('/.well-known/') ||
      p === '/llms.txt' ||
      p === '/llms-full.txt' ||
      p === '/openapi.json' ||
      p.startsWith('/v0.1/') ||
      p.startsWith('/api/');

    if (isRegistryPath) {
      try {
        return await handleApiRoute(request, env, url);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logError('registry request error', { method: request.method, path: p, error: msg });
        return jsonResponse(request, { ok: false, error: msg }, 500);
      }
    }

    // All human docs & Live Registry UI routes serve from Static Assets SPA
    return env.ASSETS.fetch(request);
  },

  async scheduled(_controller: ScheduledController, env: WorkerEnv, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await ensureEcosystemSchema(env);
        const rows = await env.DB.prepare("SELECT * FROM federated_domains WHERE status = 'active'")
          .all<FederationDomainRecord>();
        const deps = makeFederationDeps();
        let okCount = 0;
        for (const row of rows.results || []) {
          const res = await syncFederatedDomain(env, row, deps);
          if (res.ok) okCount += 1;
        }
        logInfo('scheduled federation sync completed', { total: (rows.results || []).length, okCount });
      })(),
    );
  },
} satisfies ExportedHandler<WorkerEnv>;
