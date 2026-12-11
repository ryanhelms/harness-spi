/**
 * Federated Registry Synchronization & Routes (/api/v0.1/federate*).
 * Enforces SSRF protection, domain-scoped namespace ownership, lint & breaking-change
 * guards, revision/TCK/provider sync, and stale catalog/vector pruning.
 */

import { validatePublicHttpsUrl, type SafeFetchOptions, type SafeFetchResult } from './ssrf';

export const MAX_FEDERATED_CONTRACTS = 100;
export const MAX_REVISIONS_PER_CONTRACT = 25;

const FEDERATION_CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'Accept, Content-Type, Authorization, If-None-Match',
};

export type JsonObject = Record<string, unknown>;

export interface FederationPreparedStatement {
  bind(...values: unknown[]): FederationPreparedStatement;
  first<T = JsonObject>(): Promise<T | null>;
  run(): Promise<unknown>;
  all<T = JsonObject>(): Promise<{ readonly results?: readonly T[] }>;
}

export interface FederationDatabase {
  prepare(query: string): FederationPreparedStatement;
}

export interface FederationBucketObject {
  text(): Promise<string>;
}

export interface FederationBucket {
  get(key: string): Promise<FederationBucketObject | null>;
  put(
    key: string,
    value: string,
    options?: {
      readonly httpMetadata?: { readonly contentType?: string };
      readonly customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
  delete?(keys: string | string[]): Promise<void>;
}

export interface FederationVectorIndex {
  deleteByIds(ids: string[]): Promise<unknown>;
}

export interface FederationEnv {
  readonly DB: FederationDatabase;
  readonly ARTIFACTS: FederationBucket;
  readonly VECTORS: FederationVectorIndex;
  readonly REGISTRY_ADMIN_TOKEN?: string;
}

export interface FederationDomainRecord {
  readonly domain: string;
  readonly well_known_url: string;
  readonly registry_id: string | null;
  readonly catalog_version: string | null;
  readonly verified: number;
  readonly status: string;
  readonly contract_count: number;
  readonly last_etag: string | null;
  readonly last_synced_at: string | null;
  readonly last_error: string | null;
  readonly created_at: string;
}

export interface FederationNamespaceInfo {
  readonly tier: 'core' | 'org' | 'domain';
  readonly owner: string | null;
  readonly name?: string;
  readonly epoch?: string;
  readonly major?: number;
  readonly minor?: number | null;
  readonly preReleaseChannel?: boolean;
}

export interface FederationLintResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly warnings?: readonly string[];
}

export interface FederationRateLimitResult {
  readonly allowed?: boolean;
  readonly ok?: boolean;
  readonly remaining?: number;
  readonly retryAfterSeconds?: number;
  readonly resetAt?: number;
}

export type FederationAuthResult =
  | {
      readonly ok: true;
      readonly isAdmin: boolean;
      readonly handle: string;
      readonly allowedPrefixes?: readonly string[];
      readonly scopes?: readonly string[];
      readonly trust: string;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface FederationCatalogUpsertInput {
  readonly chunkId: string;
  readonly kind: string;
  readonly itemId: string;
  readonly namespace?: string;
  readonly owner?: string | null;
  readonly revision?: string;
  readonly status?: string;
  readonly trust?: string;
  readonly cardinality?: string | null;
  readonly failMode?: string | null;
  readonly title: string;
  readonly summary: string;
  readonly urlPath: string;
  readonly r2Key: string;
  readonly rawContent: string;
  readonly transports?: string[];
  readonly languages?: string[];
  readonly features?: string[];
  readonly tags?: string[];
  readonly synonyms?: string[];
  readonly searchText: string;
  readonly sourceDomain?: string | null;
  readonly embed?: boolean;
}

export interface FederationCatalogUpsertResult {
  readonly sha256: string;
  readonly vectorized: boolean;
}

export interface FederationDeps<TEnv extends FederationEnv = FederationEnv> {
  readonly safeFetch: (rawUrl: string, opts?: SafeFetchOptions) => Promise<SafeFetchResult>;
  readonly upsertCatalogItem: (env: TEnv, item: FederationCatalogUpsertInput) => Promise<FederationCatalogUpsertResult>;
  readonly lintContract: (contract: JsonObject, tck: JsonObject | null) => FederationLintResult;
  readonly checkBreakingChanges: (oldContract: JsonObject, newContract: JsonObject) => readonly string[];
  readonly checkRateLimit: (
    env: TEnv,
    rateKey: string,
    maxRequests: number,
    windowSeconds: number,
  ) => Promise<FederationRateLimitResult>;
  readonly authenticatePublisher: (request: Request, env: TEnv) => Promise<FederationAuthResult>;
  readonly sha256Hex: (input: string) => Promise<string>;
  readonly classifyNamespace: (id: string) => FederationNamespaceInfo;
  readonly contractSlug: (id: string) => string;
  readonly CONTRACT_ID_RE: RegExp;
}

export interface SyncDomainResult {
  readonly ok: boolean;
  readonly domain: string;
  readonly contracts: number;
  readonly skipped: number;
  readonly pruned: number;
  readonly revisionsSynced: number;
  readonly providersSynced: number;
  readonly notModified?: boolean;
  readonly warnings: readonly string[];
  readonly error?: string;
}

interface WellKnownManifest {
  readonly spiVersion?: string;
  readonly registryId?: string;
  readonly catalogVersion?: string;
  readonly baseUrl?: string;
  readonly endpoints?: {
    readonly contracts?: string;
    readonly tck?: string;
    readonly providers?: string;
  };
  readonly integrity?: {
    readonly algorithm?: string;
    readonly manifestUrl?: string;
  };
}

interface IntegrityManifest {
  readonly files?: Record<string, string>;
}

interface ContractsIndexPayload {
  readonly items?: readonly { readonly id?: string; readonly url?: string }[];
}

interface ContractVersionEntry {
  readonly version?: string;
  readonly status?: string;
  readonly trust?: string;
  readonly publisher?: string;
  readonly publishedAt?: string;
  readonly contractUrl?: string;
  readonly contractSha256?: string;
  readonly tckUrl?: string | null;
  readonly tckSha256?: string | null;
}

interface VersionsPayload {
  readonly versions?: readonly ContractVersionEntry[];
}

interface ProviderEntryRaw {
  readonly id?: string;
  readonly providerId?: string;
  readonly provider_id?: string;
  readonly contractId?: string;
  readonly contract_id?: string;
  readonly contract?: string;
  readonly contractVersion?: string;
  readonly contract_version?: string;
  readonly version?: string;
  readonly pluginName?: string;
  readonly plugin_name?: string;
  readonly name?: string;
  readonly pluginVersion?: string;
  readonly plugin_version?: string;
  readonly repositoryUrl?: string | null;
  readonly repository_url?: string | null;
  readonly marketplace?: string | null;
  readonly tckPassed?: boolean | number;
  readonly tck_passed?: boolean | number;
  readonly tckChecksPassed?: number;
  readonly tck_checks_passed?: number;
  readonly tckChecksTotal?: number;
  readonly tck_checks_total?: number;
  readonly tckSha256?: string | null;
  readonly tck_sha256?: string | null;
  readonly summary?: string;
}

interface ProvidersIndexPayload {
  readonly items?: readonly ProviderEntryRaw[];
  readonly providers?: readonly ProviderEntryRaw[];
}

interface FederatedRegisterBody {
  readonly wellKnownUrl?: string;
}

function jsonResponse(request: Request, payload: unknown, status = 200): Response {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  return new Response(request.method === 'HEAD' ? null : body, {
    status,
    headers: {
      ...FEDERATION_CORS_HEADERS,
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function parseJsonSafely<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function resolveSameOriginUrl(pathOrUrl: string, origin: string): URL | null {
  try {
    const resolved = new URL(pathOrUrl, origin);
    if (resolved.origin !== origin) return null;
    return resolved;
  } catch {
    return null;
  }
}

function isRateLimitAllowed(res: FederationRateLimitResult): boolean {
  if (typeof res.allowed === 'boolean') return res.allowed;
  if (typeof res.ok === 'boolean') return res.ok;
  return true;
}

function authOwnsDomain(auth: Extract<FederationAuthResult, { readonly ok: true }>, domain: string): boolean {
  if (auth.isAdmin) return true;
  const prefixes = auth.allowedPrefixes ?? auth.scopes ?? [];
  if (prefixes.includes('*')) return true;
  const domainPrefix = `${domain}/`;
  return prefixes.some((prefix) => prefix === domainPrefix || prefix === `${domain}/*` || prefix.startsWith(domainPrefix));
}

function extractClientIp(request: Request): string {
  const cfIp = request.headers.get('cf-connecting-ip');
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const xff = request.headers.get('x-forwarded-for');
  if (xff) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

function buildContractSearchText(contractId: string, domain: string, contract: JsonObject): string {
  const tags = Array.isArray(contract.tags) ? contract.tags.map(String) : [];
  const synonyms = Array.isArray(contract.synonyms) ? contract.synonyms.map(String) : [];
  const ops =
    contract.operations && typeof contract.operations === 'object'
      ? Object.keys(contract.operations as JsonObject)
      : [];
  return [
    contractId,
    String(contract.name || ''),
    String(contract.summary || ''),
    domain,
    ...tags,
    ...synonyms,
    ...ops,
  ].join(' ');
}

function extractStringArray(val: unknown): string[] {
  return Array.isArray(val) ? val.map(String) : [];
}

function extractFeatures(contract: JsonObject): string[] {
  if (!contract.features || typeof contract.features !== 'object') return [];
  const feat = contract.features as { readonly required?: unknown; readonly optional?: unknown };
  return [...extractStringArray(feat.required), ...extractStringArray(feat.optional)];
}

async function verifyIntegrityIfPresent<TEnv extends FederationEnv>(
  rawText: string,
  pathname: string,
  expectedSha256: string | null | undefined,
  integrityFiles: Record<string, string> | null,
  deps: FederationDeps<TEnv>,
): Promise<string | null> {
  const actualSha = await deps.sha256Hex(rawText);
  if (integrityFiles && integrityFiles[pathname] && actualSha !== integrityFiles[pathname]) {
    return null;
  }
  if (expectedSha256 && actualSha !== expectedSha256) {
    return null;
  }
  return actualSha;
}

async function upsertContractRevision<TEnv extends FederationEnv>(
  env: TEnv,
  params: {
    readonly contractId: string;
    readonly version: string;
    readonly r2ContractKey: string;
    readonly r2TckKey: string | null;
    readonly contractSha256: string;
    readonly tckSha256: string | null;
    readonly publisher: string;
    readonly trust: string;
    readonly status: string;
    readonly publishedAt: string;
  },
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO contract_revisions (
      contract_id, version, r2_contract_key, r2_tck_key,
      contract_sha256, tck_sha256, publisher, trust, status, published_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(contract_id, version) DO UPDATE SET
      r2_contract_key = excluded.r2_contract_key,
      r2_tck_key = COALESCE(excluded.r2_tck_key, contract_revisions.r2_tck_key),
      contract_sha256 = excluded.contract_sha256,
      tck_sha256 = COALESCE(excluded.tck_sha256, contract_revisions.tck_sha256),
      publisher = excluded.publisher,
      trust = excluded.trust,
      status = excluded.status,
      published_at = excluded.published_at`,
  )
    .bind(
      params.contractId,
      params.version,
      params.r2ContractKey,
      params.r2TckKey,
      params.contractSha256,
      params.tckSha256,
      params.publisher,
      params.trust,
      params.status,
      params.publishedAt,
    )
    .run();
}

interface CompanionTckArtifact {
  readonly version: string;
  readonly raw: string;
  readonly parsed: JsonObject;
  readonly r2Key: string;
  readonly sha256: string;
}

async function fetchValidTck<TEnv extends FederationEnv>(
  tckUrl: URL,
  expectedSha: string | null | undefined,
  integrityFiles: Record<string, string> | null,
  deps: FederationDeps<TEnv>,
): Promise<{ readonly raw: string; readonly parsed: JsonObject; readonly sha256: string } | null> {
  const resp = await deps.safeFetch(tckUrl.toString(), { headers: { accept: 'application/json' } });
  if (!resp.ok) return null;
  const sha = await verifyIntegrityIfPresent(resp.text, tckUrl.pathname, expectedSha, integrityFiles, deps);
  if (!sha) return null;
  const parsed = parseJsonSafely<JsonObject>(resp.text);
  if (!parsed) return null;
  return { raw: resp.text, parsed, sha256: sha };
}

async function syncVersionsAndRevisions<TEnv extends FederationEnv>(
  env: TEnv,
  params: {
    readonly domain: string;
    readonly contractId: string;
    readonly slug: string;
    readonly floatingVersion: string;
    readonly floatingContractRaw: string;
    readonly floatingContractSha: string;
    readonly floatingStatus: string;
    readonly origin: string;
    readonly integrityFiles: Record<string, string> | null;
    readonly preloadedVersions: readonly ContractVersionEntry[] | null;
    readonly preloadedFloatingTck: { readonly raw: string; readonly parsed: JsonObject; readonly sha256: string } | null;
    readonly nowIso: string;
  },
  deps: FederationDeps<TEnv>,
  warnings: string[],
): Promise<{ readonly revisionsSynced: number; readonly activeTck: CompanionTckArtifact | null }> {
  const {
    domain,
    contractId,
    slug,
    floatingVersion,
    floatingContractRaw,
    floatingContractSha,
    floatingStatus,
    origin,
    integrityFiles,
    preloadedVersions,
    preloadedFloatingTck,
    nowIso,
  } = params;

  let revisionsSynced = 0;
  let activeTck: CompanionTckArtifact | null = null;

  if (preloadedFloatingTck) {
    const r2TckKey = `federated/${domain}/${slug}/${floatingVersion}/tck.json`;
    await env.ARTIFACTS.put(r2TckKey, preloadedFloatingTck.raw, {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
    });
    activeTck = {
      version: floatingVersion,
      raw: preloadedFloatingTck.raw,
      parsed: preloadedFloatingTck.parsed,
      r2Key: r2TckKey,
      sha256: preloadedFloatingTck.sha256,
    };
  }

  if (preloadedVersions && preloadedVersions.length > 0) {
    const bounded = preloadedVersions.slice(0, MAX_REVISIONS_PER_CONTRACT);
    if (preloadedVersions.length > MAX_REVISIONS_PER_CONTRACT) {
      warnings.push(
        `Truncated revisions for ${contractId} to ${MAX_REVISIONS_PER_CONTRACT} of ${preloadedVersions.length}`,
      );
    }

    for (const verEntry of bounded) {
      const ver = typeof verEntry.version === 'string' ? verEntry.version.trim() : '';
      if (!ver) continue;

      const cPath = verEntry.contractUrl || `/v0.1/contracts/${slug}/${ver}/contract.json`;
      const cUrl = resolveSameOriginUrl(cPath, origin);
      if (!cUrl) {
        warnings.push(`Skipped cross-origin revision URL for ${contractId}@${ver}`);
        continue;
      }

      let revContractRaw: string;
      let revContractSha: string;
      if (ver === floatingVersion && !verEntry.contractUrl) {
        revContractRaw = floatingContractRaw;
        revContractSha = floatingContractSha;
      } else {
        const revResp = await deps.safeFetch(cUrl.toString(), { headers: { accept: 'application/json' } });
        if (!revResp.ok) {
          warnings.push(`Failed fetching revision ${contractId}@${ver}: ${revResp.error || revResp.status}`);
          continue;
        }
        const verifiedSha = await verifyIntegrityIfPresent(
          revResp.text,
          cUrl.pathname,
          verEntry.contractSha256,
          integrityFiles,
          deps,
        );
        if (!verifiedSha) {
          warnings.push(`SHA-256 mismatch for revision ${contractId}@${ver}`);
          continue;
        }
        if (!parseJsonSafely<JsonObject>(revResp.text)) {
          warnings.push(`Invalid JSON for revision ${contractId}@${ver}`);
          continue;
        }
        revContractRaw = revResp.text;
        revContractSha = verifiedSha;
      }

      const r2ContractKey = `federated/${domain}/${slug}/${ver}/contract.json`;
      await env.ARTIFACTS.put(r2ContractKey, revContractRaw, {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });

      let r2TckKey: string | null = null;
      let tckSha256: string | null = null;
      if (verEntry.tckUrl) {
        const tUrl = resolveSameOriginUrl(verEntry.tckUrl, origin);
        if (!tUrl) {
          warnings.push(`Skipped cross-origin TCK URL for ${contractId}@${ver}`);
        } else {
          const fetchedTck = await fetchValidTck(tUrl, verEntry.tckSha256, integrityFiles, deps);
          if (!fetchedTck) {
            warnings.push(`Failed or invalid TCK for ${contractId}@${ver}`);
          } else {
            r2TckKey = `federated/${domain}/${slug}/${ver}/tck.json`;
            tckSha256 = fetchedTck.sha256;
            await env.ARTIFACTS.put(r2TckKey, fetchedTck.raw, {
              httpMetadata: { contentType: 'application/json; charset=utf-8' },
            });
            if (ver === floatingVersion || !activeTck) {
              activeTck = {
                version: ver,
                raw: fetchedTck.raw,
                parsed: fetchedTck.parsed,
                r2Key: r2TckKey,
                sha256: fetchedTck.sha256,
              };
            }
          }
        }
      } else if (ver === floatingVersion && activeTck) {
        r2TckKey = activeTck.r2Key;
        tckSha256 = activeTck.sha256;
      }

      await upsertContractRevision(env, {
        contractId,
        version: ver,
        r2ContractKey,
        r2TckKey,
        contractSha256: revContractSha,
        tckSha256,
        publisher: String(verEntry.publisher || domain),
        trust: 'verified',
        status: String(verEntry.status || floatingStatus),
        publishedAt: String(verEntry.publishedAt || nowIso),
      });
      revisionsSynced += 1;
    }
  } else {
    const r2ContractKey = `federated/${domain}/${slug}/${floatingVersion}/contract.json`;
    await upsertContractRevision(env, {
      contractId,
      version: floatingVersion,
      r2ContractKey,
      r2TckKey: activeTck ? activeTck.r2Key : null,
      contractSha256: floatingContractSha,
      tckSha256: activeTck ? activeTck.sha256 : null,
      publisher: domain,
      trust: 'verified',
      status: floatingStatus,
      publishedAt: nowIso,
    });
    revisionsSynced += 1;
  }

  return { revisionsSynced, activeTck };
}

async function syncDomainProviders<TEnv extends FederationEnv>(
  env: TEnv,
  domain: string,
  origin: string,
  providersEndpoint: string,
  nowIso: string,
  deps: FederationDeps<TEnv>,
  warnings: string[],
): Promise<number> {
  const pUrl = resolveSameOriginUrl(providersEndpoint, origin);
  if (!pUrl) {
    warnings.push(`Rejected cross-origin providers endpoint "${providersEndpoint}"`);
    return 0;
  }
  const resp = await deps.safeFetch(pUrl.toString(), { headers: { accept: 'application/json' } });
  if (!resp.ok) {
    warnings.push(`Failed fetching providers from ${pUrl.toString()}: ${resp.error || resp.status}`);
    return 0;
  }
  const parsed = parseJsonSafely<ProvidersIndexPayload>(resp.text);
  if (!parsed) {
    warnings.push(`Invalid JSON in providers index from ${domain}`);
    return 0;
  }
  const entries = parsed.items ?? parsed.providers ?? [];
  let synced = 0;

  for (const entry of entries) {
    const providerId = String(entry.providerId || entry.provider_id || entry.id || '').trim();
    const contractId = String(entry.contractId || entry.contract_id || entry.contract || '').trim();
    if (!providerId || !contractId || !deps.CONTRACT_ID_RE.test(contractId)) {
      warnings.push(`Skipped invalid provider entry (${providerId || 'unknown'})`);
      continue;
    }
    const ns = deps.classifyNamespace(contractId);
    if (ns.tier !== 'domain' || ns.owner !== domain) {
      warnings.push(`Rejected provider "${providerId}" referencing non-domain contract "${contractId}"`);
      continue;
    }

    const contractVersion = String(entry.contractVersion || entry.contract_version || entry.version || '1.0.0');
    const pluginName = String(entry.pluginName || entry.plugin_name || entry.name || providerId);
    const pluginVersion = String(entry.pluginVersion || entry.plugin_version || '1.0.0');
    const repositoryUrl = entry.repositoryUrl ?? entry.repository_url ?? null;
    const marketplace = entry.marketplace ?? null;
    const rawPassed = entry.tckPassed ?? entry.tck_passed ?? false;
    const tckPassed = rawPassed === true || rawPassed === 1 ? 1 : 0;
    const tckChecksPassed = Number(entry.tckChecksPassed ?? entry.tck_checks_passed ?? 0) || 0;
    const tckChecksTotal = Number(entry.tckChecksTotal ?? entry.tck_checks_total ?? 0) || 0;
    const tckSha256 = entry.tckSha256 ?? entry.tck_sha256 ?? null;
    const summary = String(entry.summary || '');
    const rowId = String(entry.id || `${domain}:${providerId}:${contractId}:${contractVersion}:${pluginVersion}`);

    await env.DB.prepare(
      `INSERT INTO provider_attestations (
        id, provider_id, contract_id, contract_version, plugin_name, plugin_version,
        repository_url, marketplace, tck_passed, tck_checks_passed, tck_checks_total,
        tck_sha256, publisher_handle, trust, summary, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider_id, contract_id, contract_version, plugin_version) DO UPDATE SET
        plugin_name = excluded.plugin_name,
        repository_url = excluded.repository_url,
        marketplace = excluded.marketplace,
        tck_passed = excluded.tck_passed,
        tck_checks_passed = excluded.tck_checks_passed,
        tck_checks_total = excluded.tck_checks_total,
        tck_sha256 = excluded.tck_sha256,
        publisher_handle = excluded.publisher_handle,
        trust = excluded.trust,
        summary = excluded.summary,
        updated_at = excluded.updated_at`,
    )
      .bind(
        rowId,
        providerId,
        contractId,
        contractVersion,
        pluginName,
        pluginVersion,
        repositoryUrl,
        marketplace,
        tckPassed,
        tckChecksPassed,
        tckChecksTotal,
        tckSha256,
        domain,
        'verified',
        summary,
        nowIso,
        nowIso,
      )
      .run();

    synced += 1;
  }

  return synced;
}

async function pruneStaleCatalogItems<TEnv extends FederationEnv>(
  env: TEnv,
  domain: string,
  activeChunkIds: ReadonlySet<string>,
): Promise<number> {
  const existing = await env.DB.prepare('SELECT chunk_id FROM catalog_items WHERE source_domain = ?')
    .bind(domain)
    .all<{ readonly chunk_id: string }>();

  const staleIds: string[] = [];
  for (const row of existing.results ?? []) {
    if (!activeChunkIds.has(row.chunk_id)) {
      staleIds.push(row.chunk_id);
      await env.DB.prepare('DELETE FROM catalog_items WHERE chunk_id = ?').bind(row.chunk_id).run();
      await env.DB.prepare('DELETE FROM catalog_fts WHERE chunk_id = ?').bind(row.chunk_id).run();
    }
  }

  if (staleIds.length > 0) {
    try {
      await env.VECTORS.deleteByIds(staleIds);
    } catch {
      // Best-effort vector cleanup; D1 + FTS5 already pruned
    }
  }

  return staleIds.length;
}

/**
 * Synchronizes a single registered federated domain: fetches /.well-known/harness-spi.json
 * (supporting ETag 304), verifies optional integrity manifest SHA-256 digests, enforces
 * reverse-DNS domain ownership, runs lint & breaking-change checks against cached contracts,
 * archives SemVer revisions & TCKs, optionally syncs providers, and prunes stale items.
 */
export async function syncFederatedDomain<TEnv extends FederationEnv>(
  env: TEnv,
  domainRow: FederationDomainRecord,
  deps: FederationDeps<TEnv>,
): Promise<SyncDomainResult> {
  const warnings: string[] = [];
  try {
    const reqHeaders: Record<string, string> = { accept: 'application/json' };
    if (domainRow.last_etag) {
      reqHeaders['if-none-match'] = domainRow.last_etag;
    }

    const wkResp = await deps.safeFetch(domainRow.well_known_url, { headers: reqHeaders });
    if (wkResp.status === 304) {
      await env.DB.prepare('UPDATE federated_domains SET last_synced_at = ?, last_error = NULL WHERE domain = ?')
        .bind(new Date().toISOString(), domainRow.domain)
        .run();
      return {
        ok: true,
        domain: domainRow.domain,
        contracts: domainRow.contract_count,
        skipped: 0,
        pruned: 0,
        revisionsSynced: 0,
        providersSynced: 0,
        notModified: true,
        warnings,
      };
    }

    if (!wkResp.ok) {
      throw new Error(wkResp.error || `HTTP ${wkResp.status} fetching ${domainRow.well_known_url}`);
    }

    const wk = parseJsonSafely<WellKnownManifest>(wkResp.text);
    if (!wk) {
      throw new Error(`Invalid JSON in ${domainRow.well_known_url}`);
    }

    const origin = new URL(domainRow.well_known_url).origin;

    let integrityFiles: Record<string, string> | null = null;
    if (wk.integrity?.manifestUrl) {
      const intUrl = resolveSameOriginUrl(wk.integrity.manifestUrl, origin);
      if (!intUrl) {
        throw new Error(`Integrity manifestUrl "${wk.integrity.manifestUrl}" must share origin ${origin}`);
      }
      const intResp = await deps.safeFetch(intUrl.toString(), { headers: { accept: 'application/json' } });
      if (!intResp.ok) {
        throw new Error(intResp.error || `HTTP ${intResp.status} fetching integrity manifest`);
      }
      const parsedInt = parseJsonSafely<IntegrityManifest>(intResp.text);
      if (!parsedInt || !parsedInt.files || typeof parsedInt.files !== 'object') {
        throw new Error('Invalid integrity manifest format');
      }
      integrityFiles = parsedInt.files;
    }

    const idxPath = wk.endpoints?.contracts || '/v0.1/contracts/index.json';
    const idxUrl = resolveSameOriginUrl(idxPath, origin);
    if (!idxUrl) {
      throw new Error(`Contracts endpoint "${idxPath}" must share origin ${origin}`);
    }
    const idxResp = await deps.safeFetch(idxUrl.toString(), { headers: { accept: 'application/json' } });
    if (!idxResp.ok) {
      throw new Error(idxResp.error || `HTTP ${idxResp.status} fetching contracts index`);
    }
    const idx = parseJsonSafely<ContractsIndexPayload>(idxResp.text);
    if (!idx || !Array.isArray(idx.items)) {
      throw new Error('Invalid contracts index JSON');
    }

    const allItems = idx.items;
    if (allItems.length > MAX_FEDERATED_CONTRACTS) {
      warnings.push(`Capped federated contracts from ${allItems.length} to ${MAX_FEDERATED_CONTRACTS}`);
    }
    const items = allItems.slice(0, MAX_FEDERATED_CONTRACTS);

    const nowIso = new Date().toISOString();
    const activeChunkIds = new Set<string>();
    let synced = 0;
    let skipped = 0;
    let revisionsSynced = 0;

    for (const item of items) {
      const contractId = typeof item.id === 'string' ? item.id.trim() : '';
      if (!contractId || !deps.CONTRACT_ID_RE.test(contractId)) {
        warnings.push(`Skipped invalid contract ID "${String(item.id || '')}"`);
        skipped += 1;
        continue;
      }

      const ns = deps.classifyNamespace(contractId);
      if (ns.tier !== 'domain' || ns.owner !== domainRow.domain) {
        warnings.push(`Rejected cross-domain contract claim "${contractId}" (expected owner "${domainRow.domain}")`);
        skipped += 1;
        continue;
      }

      const slug = deps.contractSlug(contractId);
      const rawItemPath = typeof item.url === 'string' && item.url.trim()
        ? item.url.trim()
        : `/v0.1/contracts/${slug}.json`;
      const normalizedItemPath = rawItemPath.startsWith('/') || rawItemPath.startsWith('http')
        ? rawItemPath
        : `/${rawItemPath}`;
      const cUrl = resolveSameOriginUrl(normalizedItemPath, origin);
      if (!cUrl) {
        warnings.push(`Rejected cross-origin contract URL "${normalizedItemPath}" for ${contractId}`);
        skipped += 1;
        continue;
      }

      const cResp = await deps.safeFetch(cUrl.toString(), { headers: { accept: 'application/json' } });
      if (!cResp.ok) {
        warnings.push(`Failed fetching ${contractId}: ${cResp.error || cResp.status}`);
        skipped += 1;
        continue;
      }

      const cSha = await verifyIntegrityIfPresent(cResp.text, cUrl.pathname, null, integrityFiles, deps);
      if (!cSha) {
        warnings.push(`SHA-256 mismatch for federated contract ${contractId}`);
        skipped += 1;
        continue;
      }

      const contract = parseJsonSafely<JsonObject>(cResp.text);
      if (!contract) {
        warnings.push(`Invalid JSON for federated contract ${contractId}`);
        skipped += 1;
        continue;
      }
      if (typeof contract.id === 'string' && contract.id !== contractId) {
        warnings.push(`Mismatched contract.id "${contract.id}" vs index "${contractId}"`);
        skipped += 1;
        continue;
      }

      const rev = String(contract.version || '1.0.0');
      const status = String(contract.status || 'stable');

      // Preload versions.json & companion floating TCK before linting so stable contracts can validate against TCK
      let preloadedVersions: readonly ContractVersionEntry[] | null = null;
      const versionsUrl = resolveSameOriginUrl(`/v0.1/contracts/${slug}/versions.json`, origin);
      if (versionsUrl) {
        const vResp = await deps.safeFetch(versionsUrl.toString(), { headers: { accept: 'application/json' } });
        if (vResp.ok) {
          const parsedVers = parseJsonSafely<VersionsPayload>(vResp.text);
          if (parsedVers && Array.isArray(parsedVers.versions)) {
            preloadedVersions = parsedVers.versions;
          }
        }
      }

      let preloadedFloatingTck: { readonly raw: string; readonly parsed: JsonObject; readonly sha256: string } | null = null;
      const floatingTckUrl = resolveSameOriginUrl(`/v0.1/tck/${slug}.tck.json`, origin);
      if (floatingTckUrl) {
        preloadedFloatingTck = await fetchValidTck(floatingTckUrl, null, integrityFiles, deps);
      }

      let lintTck: JsonObject | null = preloadedFloatingTck ? preloadedFloatingTck.parsed : null;
      if (!lintTck && preloadedVersions) {
        const matchingVer = preloadedVersions.find((v) => v.version === rev && v.tckUrl) ?? preloadedVersions.find((v) => Boolean(v.tckUrl));
        if (matchingVer?.tckUrl) {
          const tUrl = resolveSameOriginUrl(matchingVer.tckUrl, origin);
          if (tUrl) {
            const fetched = await fetchValidTck(tUrl, matchingVer.tckSha256, integrityFiles, deps);
            if (fetched) lintTck = fetched.parsed;
          }
        }
      }

      const lint = deps.lintContract(contract, lintTck);
      if (!lint.ok) {
        warnings.push(`Lint failed for ${contractId}: ${lint.errors.join('; ')}`);
        skipped += 1;
        // Preserve existing cached item if already indexed
        const existingRow = await env.DB.prepare('SELECT chunk_id FROM catalog_items WHERE chunk_id = ?')
          .bind(`contract:${contractId}`)
          .first<{ readonly chunk_id: string }>();
        if (existingRow) {
          activeChunkIds.add(`contract:${contractId}`);
          activeChunkIds.add(`tck:${contractId}`);
        }
        continue;
      }

      // Breaking-change check against previously cached contract copy
      const prevRow = await env.DB.prepare('SELECT r2_key, revision FROM catalog_items WHERE chunk_id = ?')
        .bind(`contract:${contractId}`)
        .first<{ readonly r2_key: string; readonly revision: string }>();
      if (prevRow) {
        const prevObj = await env.ARTIFACTS.get(prevRow.r2_key);
        if (prevObj) {
          const prevContract = parseJsonSafely<JsonObject>(await prevObj.text());
          if (prevContract) {
            const breaking = deps.checkBreakingChanges(prevContract, contract);
            if (breaking.length > 0) {
              warnings.push(
                `Breaking changes rejected for ${contractId} (${prevRow.revision} -> ${rev}): ${breaking.join('; ')}`,
              );
              skipped += 1;
              activeChunkIds.add(`contract:${contractId}`);
              activeChunkIds.add(`tck:${contractId}`);
              continue;
            }
          }
        }
      }

      const r2Key = `federated/${domainRow.domain}/${slug}/${rev}/contract.json`;
      await deps.upsertCatalogItem(env, {
        chunkId: `contract:${contractId}`,
        kind: 'contract',
        itemId: contractId,
        namespace: 'domain',
        owner: domainRow.domain,
        revision: rev,
        status,
        trust: 'verified',
        cardinality: String(contract.cardinality || 'singleton'),
        failMode: String(contract.failMode || 'fail-open'),
        title: `${String(contract.name || contractId)} (${contractId})`,
        summary: String(contract.summary || ''),
        urlPath: `/v0.1/contracts/${slug}.json`,
        r2Key,
        rawContent: cResp.text,
        transports: extractStringArray(contract.supportedTransports),
        features: extractFeatures(contract),
        tags: extractStringArray(contract.tags),
        synonyms: extractStringArray(contract.synonyms),
        searchText: buildContractSearchText(contractId, domainRow.domain, contract),
        sourceDomain: domainRow.domain,
      });
      activeChunkIds.add(`contract:${contractId}`);
      synced += 1;

      const revResult = await syncVersionsAndRevisions(
        env,
        {
          domain: domainRow.domain,
          contractId,
          slug,
          floatingVersion: rev,
          floatingContractRaw: cResp.text,
          floatingContractSha: cSha,
          floatingStatus: status,
          origin,
          integrityFiles,
          preloadedVersions,
          preloadedFloatingTck,
          nowIso,
        },
        deps,
        warnings,
      );
      revisionsSynced += revResult.revisionsSynced;

      if (revResult.activeTck) {
        const tckArtifact = revResult.activeTck;
        await deps.upsertCatalogItem(env, {
          chunkId: `tck:${contractId}`,
          kind: 'tck',
          itemId: contractId,
          namespace: 'domain',
          owner: domainRow.domain,
          revision: tckArtifact.version,
          status,
          trust: 'verified',
          title: `TCK Conformance Suite for ${contractId}`,
          summary: String(tckArtifact.parsed.summary || `TCK conformance suite for ${contractId}`),
          urlPath: `/v0.1/tck/${slug}.tck.json`,
          r2Key: tckArtifact.r2Key,
          rawContent: tckArtifact.raw,
          tags: ['tck', 'conformance', contractId, domainRow.domain],
          searchText: `tck conformance verify ${contractId} ${domainRow.domain} ${String(tckArtifact.parsed.summary || '')}`,
          sourceDomain: domainRow.domain,
        });
        activeChunkIds.add(`tck:${contractId}`);
      }
    }

    let providersSynced = 0;
    if (wk.endpoints?.providers) {
      providersSynced = await syncDomainProviders(
        env,
        domainRow.domain,
        origin,
        wk.endpoints.providers,
        nowIso,
        deps,
        warnings,
      );
    }

    const pruned = await pruneStaleCatalogItems(env, domainRow.domain, activeChunkIds);
    const lastError = warnings.length > 0 ? warnings.join('; ').slice(0, 300) : null;

    await env.DB.prepare(
      `UPDATE federated_domains
       SET registry_id = ?, catalog_version = ?, verified = 1, status = 'active',
           contract_count = ?, last_etag = ?, last_synced_at = ?, last_error = ?
       WHERE domain = ?`,
    )
      .bind(
        wk.registryId || domainRow.domain,
        wk.catalogVersion || '0.1.0',
        synced,
        wkResp.headers['etag'] || null,
        nowIso,
        lastError,
        domainRow.domain,
      )
      .run();

    await env.DB.prepare(
      'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        crypto.randomUUID(),
        'federation.synced',
        null,
        wk.catalogVersion || null,
        'verified',
        `Synced ${synced} contract(s) (${revisionsSynced} revision(s), ${pruned} pruned) from federated domain ${domainRow.domain}`,
        domainRow.domain,
        nowIso,
      )
      .run();

    return {
      ok: true,
      domain: domainRow.domain,
      contracts: synced,
      skipped,
      pruned,
      revisionsSynced,
      providersSynced,
      warnings,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await env.DB.prepare('UPDATE federated_domains SET last_error = ?, last_synced_at = ? WHERE domain = ?')
      .bind(msg.slice(0, 300), new Date().toISOString(), domainRow.domain)
      .run();
    return {
      ok: false,
      domain: domainRow.domain,
      contracts: 0,
      skipped: 0,
      pruned: 0,
      revisionsSynced: 0,
      providersSynced: 0,
      warnings,
      error: msg,
    };
  }
}

async function handleRegisterFederation<TEnv extends FederationEnv>(
  request: Request,
  env: TEnv,
  deps: FederationDeps<TEnv>,
): Promise<Response> {
  const clientIp = extractClientIp(request);
  const rl = await deps.checkRateLimit(env, `fed-reg:${clientIp}`, 5, 3600);
  if (!isRateLimitAllowed(rl)) {
    return jsonResponse(
      request,
      { ok: false, error: 'Rate limit exceeded for federation registration (5/hour)' },
      429,
    );
  }

  let body: FederatedRegisterBody;
  try {
    body = (await request.json()) as FederatedRegisterBody;
  } catch {
    return jsonResponse(request, { ok: false, error: 'Invalid JSON request body' }, 400);
  }

  if (!body || typeof body.wellKnownUrl !== 'string' || !body.wellKnownUrl.trim()) {
    return jsonResponse(request, { ok: false, error: 'Missing wellKnownUrl' }, 400);
  }

  const validation = validatePublicHttpsUrl(body.wellKnownUrl);
  if (!validation.ok) {
    return jsonResponse(request, { ok: false, error: validation.error }, 400);
  }
  const parsed = validation.url;

  if (parsed.pathname !== '/.well-known/harness-spi.json') {
    return jsonResponse(request, { ok: false, error: 'URL path MUST be /.well-known/harness-spi.json' }, 400);
  }

  const domain = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  const wkResp = await deps.safeFetch(parsed.toString(), { headers: { accept: 'application/json' } });
  if (!wkResp.ok) {
    return jsonResponse(
      request,
      { ok: false, error: wkResp.error || `HTTP ${wkResp.status} fetching ${parsed.toString()}` },
      502,
    );
  }

  const wk = parseJsonSafely<WellKnownManifest>(wkResp.text);
  if (!wk) {
    return jsonResponse(request, { ok: false, error: 'Manifest is not valid JSON' }, 502);
  }

  let originMatches = false;
  if (typeof wk.baseUrl === 'string' && wk.baseUrl.trim()) {
    const baseValidation = validatePublicHttpsUrl(wk.baseUrl);
    if (!baseValidation.ok) {
      return jsonResponse(request, { ok: false, error: `Invalid manifest baseUrl: ${baseValidation.error}` }, 400);
    }
    originMatches = baseValidation.url.origin === parsed.origin;
  }

  if (!originMatches) {
    const auth = await deps.authenticatePublisher(request, env);
    if (!auth.ok || !authOwnsDomain(auth, domain)) {
      return jsonResponse(
        request,
        {
          ok: false,
          error: `Manifest baseUrl origin does not match "${domain}" and no authorized domain publisher token was supplied`,
        },
        403,
      );
    }
  }

  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO federated_domains (domain, well_known_url, verified, status, created_at)
     VALUES (?, ?, 0, 'active', ?)
     ON CONFLICT(domain) DO UPDATE SET well_known_url = excluded.well_known_url, status = 'active'`,
  )
    .bind(domain, parsed.toString(), now)
    .run();

  const row = await env.DB.prepare('SELECT * FROM federated_domains WHERE domain = ?')
    .bind(domain)
    .first<FederationDomainRecord>();
  const synced: SyncDomainResult = row
    ? await syncFederatedDomain(env, row, deps)
    : {
        ok: false,
        domain,
        contracts: 0,
        skipped: 0,
        pruned: 0,
        revisionsSynced: 0,
        providersSynced: 0,
        warnings: [],
        error: 'Record missing after upsert',
      };

  return jsonResponse(
    request,
    {
      wellKnownUrl: parsed.toString(),
      ...synced,
    },
    synced.ok ? 200 : 502,
  );
}

async function handleDomainSync<TEnv extends FederationEnv>(
  request: Request,
  env: TEnv,
  domain: string,
  deps: FederationDeps<TEnv>,
): Promise<Response> {
  const rl = await deps.checkRateLimit(env, `fed-sync:${domain}`, 10, 3600);
  if (!isRateLimitAllowed(rl)) {
    return jsonResponse(
      request,
      { ok: false, error: `Rate limit exceeded for domain sync "${domain}"` },
      429,
    );
  }

  const row = await env.DB.prepare('SELECT * FROM federated_domains WHERE domain = ?')
    .bind(domain)
    .first<FederationDomainRecord>();
  if (!row) {
    return jsonResponse(request, { ok: false, error: `Federated domain "${domain}" not found` }, 404);
  }

  const synced = await syncFederatedDomain(env, row, deps);
  return jsonResponse(request, synced, synced.ok ? 200 : 502);
}

async function handleDeleteFederation<TEnv extends FederationEnv>(
  request: Request,
  env: TEnv,
  domain: string,
  deps: FederationDeps<TEnv>,
): Promise<Response> {
  const auth = await deps.authenticatePublisher(request, env);
  if (!auth.ok) {
    return jsonResponse(request, { ok: false, error: auth.error }, 401);
  }
  if (!authOwnsDomain(auth, domain)) {
    return jsonResponse(
      request,
      { ok: false, error: `Publisher "${auth.handle}" is not authorized to delete domain "${domain}"` },
      403,
    );
  }

  const existing = await env.DB.prepare('SELECT domain FROM federated_domains WHERE domain = ?')
    .bind(domain)
    .first<{ readonly domain: string }>();
  if (!existing) {
    return jsonResponse(request, { ok: false, error: `Federated domain "${domain}" not found` }, 404);
  }

  const catalogRows = await env.DB.prepare('SELECT chunk_id, r2_key FROM catalog_items WHERE source_domain = ?')
    .bind(domain)
    .all<{ readonly chunk_id: string; readonly r2_key: string }>();
  const chunkIds: string[] = [];
  const r2KeysToDelete: string[] = [];

  for (const r of catalogRows.results ?? []) {
    chunkIds.push(r.chunk_id);
    r2KeysToDelete.push(r.r2_key);
    await env.DB.prepare('DELETE FROM catalog_fts WHERE chunk_id = ?').bind(r.chunk_id).run();
  }
  await env.DB.prepare('DELETE FROM catalog_items WHERE source_domain = ?').bind(domain).run();

  if (chunkIds.length > 0) {
    try {
      await env.VECTORS.deleteByIds(chunkIds);
    } catch {
      // Best-effort vector cleanup
    }
  }

  const domainLike = `${domain}/%`;
  const revRows = await env.DB.prepare(
    'SELECT r2_contract_key, r2_tck_key FROM contract_revisions WHERE contract_id LIKE ?',
  )
    .bind(domainLike)
    .all<{ readonly r2_contract_key: string; readonly r2_tck_key: string | null }>();
  for (const rev of revRows.results ?? []) {
    r2KeysToDelete.push(rev.r2_contract_key);
    if (rev.r2_tck_key) r2KeysToDelete.push(rev.r2_tck_key);
  }
  await env.DB.prepare('DELETE FROM contract_revisions WHERE contract_id LIKE ?').bind(domainLike).run();

  try {
    await env.DB.prepare('DELETE FROM provider_attestations WHERE contract_id LIKE ?').bind(domainLike).run();
  } catch {
    // Table may not exist on unmigrated schemas
  }

  if (env.ARTIFACTS.delete && r2KeysToDelete.length > 0) {
    try {
      await env.ARTIFACTS.delete([...new Set(r2KeysToDelete)]);
    } catch {
      // Best-effort R2 cleanup
    }
  }

  await env.DB.prepare('DELETE FROM federated_domains WHERE domain = ?').bind(domain).run();

  await env.DB.prepare(
    'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      crypto.randomUUID(),
      'federation.removed',
      null,
      null,
      auth.trust,
      `Removed federated domain ${domain} (${chunkIds.length} catalog item(s) pruned)`,
      auth.handle,
      new Date().toISOString(),
    )
    .run();

  return jsonResponse(request, {
    ok: true,
    domain,
    deletedCatalogItems: chunkIds.length,
    deletedRevisions: (revRows.results ?? []).length,
  });
}

/**
 * Handles /api/v0.1/federate* routes. Returns null for unrelated paths.
 */
export async function handleFederationRoute<TEnv extends FederationEnv>(
  request: Request,
  env: TEnv,
  url: URL,
  deps: FederationDeps<TEnv>,
): Promise<Response | null> {
  const pathname = url.pathname;

  if (pathname === '/api/v0.1/federate') {
    if (request.method === 'GET' || request.method === 'HEAD') {
      const rows = await env.DB.prepare('SELECT * FROM federated_domains ORDER BY domain ASC').all<FederationDomainRecord>();
      return jsonResponse(request, { ok: true, domains: rows.results ?? [] });
    }
    if (request.method === 'POST') {
      return handleRegisterFederation(request, env, deps);
    }
    return jsonResponse(request, { ok: false, error: 'Method not allowed' }, 405);
  }

  const syncMatch = pathname.match(/^\/api\/v0\.1\/federate\/([^/]+)\/sync$/);
  if (syncMatch) {
    if (request.method !== 'POST') {
      return jsonResponse(request, { ok: false, error: 'Method not allowed' }, 405);
    }
    const domain = decodeURIComponent(syncMatch[1]).toLowerCase().replace(/\.+$/, '');
    if (!domain) {
      return jsonResponse(request, { ok: false, error: 'Invalid domain parameter' }, 400);
    }
    return handleDomainSync(request, env, domain, deps);
  }

  const domainMatch = pathname.match(/^\/api\/v0\.1\/federate\/([^/]+)$/);
  if (domainMatch) {
    if (request.method !== 'DELETE') {
      return jsonResponse(request, { ok: false, error: 'Method not allowed' }, 405);
    }
    const domain = decodeURIComponent(domainMatch[1]).toLowerCase().replace(/\.+$/, '');
    if (!domain) {
      return jsonResponse(request, { ok: false, error: 'Invalid domain parameter' }, 400);
    }
    return handleDeleteFederation(request, env, domain, deps);
  }

  return null;
}
