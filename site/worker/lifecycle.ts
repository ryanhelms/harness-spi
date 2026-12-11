import { checkRateLimit, hasScope, isAuthorizedForContract } from './auth';
import { selectLatestFloatingVersion } from './validation';
import {
  type AuthContext,
  CONTRACT_ID_RE,
  type ContractRevisionRow,
  type ProviderAttestationRow,
  SPI_VERSION,
  type WorkerEnv,
  contractVersionMatchesChannel,
  jsonResponse,
  parseSemver,
  sha256Hex,
} from './worker-types';

export interface ProviderAttestationView {
  readonly id: string;
  readonly providerId: string;
  readonly contractId: string;
  readonly contractVersion: string;
  readonly pluginName: string;
  readonly pluginVersion: string;
  readonly repositoryUrl: string | null;
  readonly marketplace: string | null;
  readonly tckPassed: boolean;
  readonly tckChecksPassed: number;
  readonly tckChecksTotal: number;
  readonly tckSha256: string | null;
  readonly publisherHandle: string;
  readonly trust: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{1,80}$/;

function formatProviderRow(row: ProviderAttestationRow): ProviderAttestationView {
  return {
    id: row.id,
    providerId: row.provider_id,
    contractId: row.contract_id,
    contractVersion: row.contract_version,
    pluginName: row.plugin_name,
    pluginVersion: row.plugin_version,
    repositoryUrl: row.repository_url,
    marketplace: row.marketplace,
    tckPassed: row.tck_passed === 1,
    tckChecksPassed: row.tck_checks_passed,
    tckChecksTotal: row.tck_checks_total,
    tckSha256: row.tck_sha256,
    publisherHandle: row.publisher_handle || 'community',
    trust: row.trust,
    summary: row.summary || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function handleDeprecate(
  request: Request,
  env: WorkerEnv,
  slug: string,
  authCtx: AuthContext | null,
): Promise<Response> {
  if (!authCtx) return jsonResponse(request, { ok: false, error: 'Authentication required' }, 401);
  if (!hasScope(authCtx, 'deprecate')) {
    return jsonResponse(request, { ok: false, error: 'Token lacks "deprecate" scope' }, 403);
  }

  const contractId = slug.replace(/__/g, '/');
  if (!CONTRACT_ID_RE.test(contractId)) {
    return jsonResponse(request, { ok: false, error: `Invalid contract identifier "${contractId}"` }, 400);
  }
  if (!isAuthorizedForContract(authCtx, contractId)) {
    return jsonResponse(
      request,
      { ok: false, error: `Publisher "${authCtx.handle}" is not authorized to deprecate "${contractId}"` },
      403,
    );
  }

  let body: { reason?: string; replacementId?: string | null };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse(request, { ok: false, error: 'Invalid JSON body' }, 400);
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) {
    return jsonResponse(request, { ok: false, error: 'Missing required non-empty deprecation "reason"' }, 400);
  }

  const replacementId =
    typeof body.replacementId === 'string' && body.replacementId.trim() ? body.replacementId.trim() : null;
  if (replacementId && !CONTRACT_ID_RE.test(replacementId)) {
    return jsonResponse(request, { ok: false, error: `Invalid replacementId "${replacementId}"` }, 400);
  }

  const existing = await env.DB.prepare(
    "SELECT chunk_id, r2_key FROM catalog_items WHERE kind = 'contract' AND item_id = ?",
  )
    .bind(contractId)
    .first<{ chunk_id: string; r2_key: string }>();
  if (!existing) {
    return jsonResponse(request, { ok: false, error: `Contract "${contractId}" not found` }, 404);
  }

  const now = new Date().toISOString();

  // Annotate floating R2 contract copy if available (immutable revision blobs remain untouched)
  const r2Obj = await env.ARTIFACTS.get(existing.r2_key);
  if (r2Obj) {
    try {
      const parsed = JSON.parse(await r2Obj.text()) as Record<string, unknown>;
      parsed.status = 'deprecated';
      parsed.deprecation = {
        reason,
        replacementId,
        deprecatedAt: now,
      };
      await env.ARTIFACTS.put(existing.r2_key, `${JSON.stringify(parsed, null, 2)}\n`, {
        httpMetadata: { contentType: 'application/json; charset=utf-8' },
      });
    } catch {
      // Non-fatal if R2 blob was non-JSON
    }
  }

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO contract_deprecations (contract_id, reason, replacement_id, actor, deprecated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(contract_id) DO UPDATE SET
         reason = excluded.reason,
         replacement_id = excluded.replacement_id,
         actor = excluded.actor,
         deprecated_at = excluded.deprecated_at`,
    ).bind(contractId, reason, replacementId, authCtx.handle, now),
    env.DB.prepare("UPDATE catalog_items SET status = 'deprecated', updated_at = ? WHERE kind = 'contract' AND item_id = ?").bind(
      now,
      contractId,
    ),
    env.DB.prepare(
      'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      crypto.randomUUID(),
      'contract.deprecated',
      contractId,
      null,
      authCtx.trust,
      `Deprecated ${contractId}: ${reason}`,
      authCtx.handle,
      now,
    ),
  ]);

  return jsonResponse(request, {
    ok: true,
    contractId,
    status: 'deprecated',
    reason,
    replacementId,
    deprecatedAt: now,
  });
}

async function handleYank(
  request: Request,
  env: WorkerEnv,
  slug: string,
  version: string,
  authCtx: AuthContext | null,
): Promise<Response> {
  if (!authCtx) return jsonResponse(request, { ok: false, error: 'Authentication required' }, 401);
  if (!hasScope(authCtx, 'yank')) {
    return jsonResponse(request, { ok: false, error: 'Token lacks "yank" scope' }, 403);
  }

  const contractId = slug.replace(/__/g, '/');
  if (!CONTRACT_ID_RE.test(contractId) || !parseSemver(version)) {
    return jsonResponse(request, { ok: false, error: 'Invalid contract id or SemVer version' }, 400);
  }
  if (!isAuthorizedForContract(authCtx, contractId)) {
    return jsonResponse(
      request,
      { ok: false, error: `Publisher "${authCtx.handle}" is not authorized to yank "${contractId}"` },
      403,
    );
  }

  let body: { reason?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse(request, { ok: false, error: 'Invalid JSON body' }, 400);
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) {
    return jsonResponse(request, { ok: false, error: 'Missing required non-empty yank "reason"' }, 400);
  }

  const targetRev = await env.DB.prepare(
    'SELECT * FROM contract_revisions WHERE contract_id = ? AND version = ?',
  )
    .bind(contractId, version)
    .first<ContractRevisionRow>();
  if (!targetRev) {
    return jsonResponse(request, { ok: false, error: `Revision ${contractId}@${version} not found` }, 404);
  }

  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO yanked_revisions (contract_id, version, reason, actor, yanked_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(contract_id, version) DO UPDATE SET
         reason = excluded.reason,
         actor = excluded.actor,
         yanked_at = excluded.yanked_at`,
    ).bind(contractId, version, reason, authCtx.handle, now),
    env.DB.prepare("UPDATE contract_revisions SET status = 'yanked' WHERE contract_id = ? AND version = ?").bind(
      contractId,
      version,
    ),
  ]);

  const allRevsRes = await env.DB.prepare('SELECT * FROM contract_revisions WHERE contract_id = ?')
    .bind(contractId)
    .all<ContractRevisionRow>();
  const allRevs = allRevsRes.results || [];
  const nextLatest = selectLatestFloatingVersion(allRevs);

  if (nextLatest) {
    const nextRev = allRevs.find((r) => r.version === nextLatest);
    if (nextRev) {
      let nextContractSha = nextRev.contract_sha256;
      const immContractObj = await env.ARTIFACTS.get(nextRev.r2_contract_key);
      if (immContractObj) {
        const rawContract = await immContractObj.text();
        nextContractSha = await sha256Hex(rawContract);
        await env.ARTIFACTS.put(`v0.1/contracts/${slug}.json`, rawContract, {
          httpMetadata: { contentType: 'application/json; charset=utf-8' },
        });
      }

      await env.DB.prepare(
        "UPDATE catalog_items SET revision = ?, status = ?, sha256 = ?, updated_at = ? WHERE kind = 'contract' AND item_id = ?",
      )
        .bind(nextLatest, nextRev.status || 'stable', nextContractSha, now, contractId)
        .run();

      if (nextRev.r2_tck_key) {
        let nextTckSha = nextRev.tck_sha256;
        const immTckObj = await env.ARTIFACTS.get(nextRev.r2_tck_key);
        if (immTckObj) {
          const rawTck = await immTckObj.text();
          nextTckSha = await sha256Hex(rawTck);
          await env.ARTIFACTS.put(`v0.1/tck/${slug}.tck.json`, rawTck, {
            httpMetadata: { contentType: 'application/json; charset=utf-8' },
          });
        }
        await env.DB.prepare(
          "UPDATE catalog_items SET revision = ?, status = ?, sha256 = COALESCE(?, sha256), updated_at = ? WHERE kind = 'tck' AND item_id = ?",
        )
          .bind(nextLatest, nextRev.status || 'stable', nextTckSha, now, contractId)
          .run();
      }
    }
  } else {
    await env.DB.prepare(
      "UPDATE catalog_items SET status = 'yanked', updated_at = ? WHERE item_id = ? AND kind IN ('contract', 'tck')",
    )
      .bind(now, contractId)
      .run();
  }

  await env.DB.prepare(
    'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      crypto.randomUUID(),
      'contract.yanked',
      contractId,
      version,
      authCtx.trust,
      `Yanked ${contractId}@${version}: ${reason}`,
      authCtx.handle,
      now,
    )
    .run();

  return jsonResponse(request, {
    ok: true,
    contractId,
    yankedVersion: version,
    reason,
    floatingLatest: nextLatest,
    yankedAt: now,
  });
}

async function handleDeleteContract(
  request: Request,
  env: WorkerEnv,
  slug: string,
  authCtx: AuthContext | null,
): Promise<Response> {
  if (!authCtx) return jsonResponse(request, { ok: false, error: 'Authentication required' }, 401);
  if (!hasScope(authCtx, 'delete')) {
    return jsonResponse(request, { ok: false, error: 'Token lacks "delete" scope' }, 403);
  }

  const contractId = slug.replace(/__/g, '/');
  if (!CONTRACT_ID_RE.test(contractId)) {
    return jsonResponse(request, { ok: false, error: `Invalid contract identifier "${contractId}"` }, 400);
  }
  if (!isAuthorizedForContract(authCtx, contractId)) {
    return jsonResponse(
      request,
      { ok: false, error: `Publisher "${authCtx.handle}" is not authorized to delete "${contractId}"` },
      403,
    );
  }

  const existing = await env.DB.prepare(
    "SELECT chunk_id FROM catalog_items WHERE kind = 'contract' AND item_id = ?",
  )
    .bind(contractId)
    .first<{ chunk_id: string }>();
  if (!existing) {
    return jsonResponse(request, { ok: false, error: `Contract "${contractId}" not found` }, 404);
  }

  const now = new Date().toISOString();
  const contractChunk = `contract:${contractId}`;
  const tckChunk = `tck:${contractId}`;

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE catalog_items SET status = 'archived', updated_at = ? WHERE item_id = ? AND kind IN ('contract', 'tck')",
    ).bind(now, contractId),
    env.DB.prepare("UPDATE contract_revisions SET status = 'archived' WHERE contract_id = ?").bind(contractId),
    env.DB.prepare('DELETE FROM catalog_fts WHERE chunk_id IN (?, ?)').bind(contractChunk, tckChunk),
    env.DB.prepare(
      'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      crypto.randomUUID(),
      'contract.archived',
      contractId,
      null,
      authCtx.trust,
      `Archived contract ${contractId}`,
      authCtx.handle,
      now,
    ),
  ]);

  let vectorsDeleted = false;
  try {
    await env.VECTORS.deleteByIds([contractChunk, tckChunk]);
    vectorsDeleted = true;
  } catch {
    vectorsDeleted = false;
  }

  return jsonResponse(request, {
    ok: true,
    contractId,
    status: 'archived',
    vectorsDeleted,
    archivedAt: now,
  });
}

async function handleListProviders(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  const contract = url.searchParams.get('contract');
  const trust = url.searchParams.get('trust');
  const providerId = url.searchParams.get('providerId');
  const tckPassedRaw = url.searchParams.get('tckPassed');

  const where: string[] = [];
  const binds: unknown[] = [];

  if (contract) {
    where.push('contract_id = ?');
    binds.push(contract);
  }
  if (trust) {
    where.push('trust = ?');
    binds.push(trust);
  }
  if (providerId) {
    where.push('provider_id = ?');
    binds.push(providerId);
  }
  if (tckPassedRaw === 'true' || tckPassedRaw === '1') {
    where.push('tck_passed = 1');
  } else if (tckPassedRaw === 'false' || tckPassedRaw === '0') {
    where.push('tck_passed = 0');
  }

  const sql =
    where.length > 0
      ? `SELECT * FROM provider_attestations WHERE ${where.join(' AND ')} ORDER BY tck_passed DESC, updated_at DESC`
      : 'SELECT * FROM provider_attestations ORDER BY tck_passed DESC, updated_at DESC';

  const res = await env.DB.prepare(sql).bind(...binds).all<ProviderAttestationRow>();
  const items = (res.results || []).map(formatProviderRow);

  return jsonResponse(request, {
    spiVersion: SPI_VERSION,
    ok: true,
    count: items.length,
    items,
  });
}

async function handlePostProvider(
  request: Request,
  env: WorkerEnv,
  authCtx: AuthContext | null,
): Promise<Response> {
  if (!authCtx) return jsonResponse(request, { ok: false, error: 'Authentication required' }, 401);
  if (!hasScope(authCtx, 'provider')) {
    return jsonResponse(request, { ok: false, error: 'Token lacks "provider" scope' }, 403);
  }

  const rl = await checkRateLimit(env, `provider-attest:${authCtx.handle}`, 60, 3600);
  if (!rl.ok) {
    return jsonResponse(request, { ok: false, error: 'Rate limit exceeded for provider attestations' }, 429);
  }

  let body: {
    providerId?: string;
    contractId?: string;
    contractVersion?: string;
    pluginName?: string;
    pluginVersion?: string;
    repositoryUrl?: string | null;
    marketplace?: string | null;
    tckPassed?: boolean;
    tckChecksPassed?: number;
    tckChecksTotal?: number;
    tckSha256?: string | null;
    summary?: string | null;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse(request, { ok: false, error: 'Invalid JSON body' }, 400);
  }

  const providerId = typeof body.providerId === 'string' ? body.providerId.trim() : '';
  const contractId = typeof body.contractId === 'string' ? body.contractId.trim() : '';
  const contractVersion = typeof body.contractVersion === 'string' ? body.contractVersion.trim() : '';
  const pluginName = typeof body.pluginName === 'string' ? body.pluginName.trim() : '';
  const pluginVersion = typeof body.pluginVersion === 'string' ? body.pluginVersion.trim() : '';

  if (!PROVIDER_ID_RE.test(providerId)) {
    return jsonResponse(request, { ok: false, error: 'Invalid or missing providerId' }, 400);
  }
  if (!CONTRACT_ID_RE.test(contractId)) {
    return jsonResponse(request, { ok: false, error: 'Invalid or missing contractId' }, 400);
  }
  if (!parseSemver(contractVersion) || !contractVersionMatchesChannel(contractId, contractVersion)) {
    return jsonResponse(request, { ok: false, error: 'contractVersion must be valid SemVer matching contract channel' }, 400);
  }
  if (!pluginName) {
    return jsonResponse(request, { ok: false, error: 'Missing required pluginName' }, 400);
  }
  if (!parseSemver(pluginVersion)) {
    return jsonResponse(request, { ok: false, error: 'pluginVersion must be valid SemVer' }, 400);
  }

  let repositoryUrl: string | null = null;
  if (typeof body.repositoryUrl === 'string' && body.repositoryUrl.trim()) {
    try {
      const parsed = new URL(body.repositoryUrl.trim());
      if (parsed.protocol !== 'https:') {
        return jsonResponse(request, { ok: false, error: 'repositoryUrl must use https://' }, 400);
      }
      repositoryUrl = parsed.toString();
    } catch {
      return jsonResponse(request, { ok: false, error: 'Invalid repositoryUrl' }, 400);
    }
  }

  const marketplace = typeof body.marketplace === 'string' && body.marketplace.trim() ? body.marketplace.trim() : null;
  const tckPassed = body.tckPassed === true;
  const tckChecksPassed =
    typeof body.tckChecksPassed === 'number' && Number.isFinite(body.tckChecksPassed) && body.tckChecksPassed >= 0
      ? Math.floor(body.tckChecksPassed)
      : 0;
  const tckChecksTotal =
    typeof body.tckChecksTotal === 'number' && Number.isFinite(body.tckChecksTotal) && body.tckChecksTotal >= 0
      ? Math.floor(body.tckChecksTotal)
      : 0;
  const tckSha256 = typeof body.tckSha256 === 'string' && body.tckSha256.trim() ? body.tckSha256.trim() : null;
  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';

  const existing = await env.DB.prepare(
    'SELECT id, publisher_handle FROM provider_attestations WHERE provider_id = ? AND contract_id = ? AND contract_version = ? AND plugin_version = ?',
  )
    .bind(providerId, contractId, contractVersion, pluginVersion)
    .first<{ id: string; publisher_handle: string | null }>();

  if (existing && existing.publisher_handle && existing.publisher_handle !== authCtx.handle && !authCtx.isAdmin) {
    return jsonResponse(
      request,
      { ok: false, error: `Provider attestation owned by "${existing.publisher_handle}"` },
      403,
    );
  }

  const id = existing?.id || crypto.randomUUID();
  const now = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO provider_attestations (
         id, provider_id, contract_id, contract_version, plugin_name, plugin_version,
         repository_url, marketplace, tck_passed, tck_checks_passed, tck_checks_total, tck_sha256,
         publisher_handle, trust, summary, created_at, updated_at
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
    ).bind(
      id,
      providerId,
      contractId,
      contractVersion,
      pluginName,
      pluginVersion,
      repositoryUrl,
      marketplace,
      tckPassed ? 1 : 0,
      tckChecksPassed,
      tckChecksTotal,
      tckSha256,
      authCtx.handle,
      authCtx.trust,
      summary,
      now,
      now,
    ),
    env.DB.prepare(
      'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      crypto.randomUUID(),
      'provider.attested',
      contractId,
      contractVersion,
      authCtx.trust,
      `Attested provider ${providerId} (${pluginName}@${pluginVersion}) for ${contractId}@${contractVersion} (${tckPassed ? 'PASS' : 'FAIL'})`,
      authCtx.handle,
      now,
    ),
  ]);

  return jsonResponse(
    request,
    {
      ok: true,
      id,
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
      publisherHandle: authCtx.handle,
      trust: authCtx.trust,
      summary,
      updatedAt: now,
    },
    201,
  );
}

export async function handleLifecycleRoute(
  request: Request,
  env: WorkerEnv,
  url: URL,
  authCtx: AuthContext | null,
): Promise<Response | null> {
  const pathname = url.pathname;

  if (request.method === 'POST') {
    const deprecateMatch = pathname.match(/^\/api\/v0\.1\/contracts\/([^/]+)\/deprecate$/);
    if (deprecateMatch) {
      return handleDeprecate(request, env, decodeURIComponent(deprecateMatch[1]!), authCtx);
    }

    const yankMatch = pathname.match(/^\/api\/v0\.1\/contracts\/([^/]+)\/([^/]+)\/yank$/);
    if (yankMatch) {
      return handleYank(
        request,
        env,
        decodeURIComponent(yankMatch[1]!),
        decodeURIComponent(yankMatch[2]!),
        authCtx,
      );
    }

    if (pathname === '/api/v0.1/providers') {
      return handlePostProvider(request, env, authCtx);
    }
  }

  if (request.method === 'DELETE') {
    const deleteMatch = pathname.match(/^\/api\/v0\.1\/contracts\/([^/]+)$/);
    if (deleteMatch) {
      return handleDeleteContract(request, env, decodeURIComponent(deleteMatch[1]!), authCtx);
    }
  }

  if (request.method === 'GET' || request.method === 'HEAD') {
    if (pathname === '/v0.1/providers/index.json' || pathname === '/api/v0.1/providers') {
      return handleListProviders(request, env, url);
    }
  }

  return null;
}
