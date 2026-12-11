import {
  type AuthContext,
  type WorkerEnv,
  classifyNamespace,
  constantTimeEqual,
  jsonResponse,
  parseJsonArray,
  sha256Hex,
} from './worker-types';

export type AuthResult =
  | ({ readonly ok: true } & AuthContext)
  | { readonly ok: false; readonly error: string };

export interface RateLimitResult {
  readonly ok: boolean;
  readonly remaining: number;
  readonly resetAt: number;
}

export interface TokenListEntry {
  readonly id: string;
  readonly label: string;
  readonly scopes: string[];
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly createdAt: string;
  readonly active: boolean;
}

interface JoinedTokenRow {
  token_id: string;
  publisher_id: string;
  scopes_json: string;
  expires_at: string | null;
  revoked_at: string | null;
  handle: string;
  allowed_prefixes_json: string;
  trust: string;
}

interface LegacyPublisherRow {
  id: string;
  handle: string;
  allowed_prefixes_json: string;
  trust: string;
}

interface PublisherChallengeRow {
  id: string;
  publisher_id: string;
  challenge_type: string;
  target: string;
  challenge_token: string;
  status: string;
  expires_at: string;
  verified_at: string | null;
  created_at: string;
}

interface PublisherTokenMetaRow {
  id: string;
  label: string;
  scopes_json: string;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

interface RateLimitRow {
  window_start: number;
  req_count: number;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface GitHubOidcClaims {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  sub?: string;
  repository?: string;
  repository_owner?: string;
  actor?: string;
}

interface JwkKey {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

interface JwksDocument {
  keys?: JwkKey[];
}

const DEFAULT_PUBLISHER_SCOPES: readonly string[] = [
  'publish',
  'deprecate',
  'yank',
  'delete',
  'provider',
  'domain',
  'tokens',
];

const VALID_SCOPES = new Set<string>(DEFAULT_PUBLISHER_SCOPES);
const HANDLE_RE = /^[a-z0-9][a-z0-9-]{0,38}$/;
const DOMAIN_RE = /^(?=.{4,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function decodeBase64UrlBytes(input: string): Uint8Array<ArrayBuffer> {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeBase64UrlJson<T>(input: string): T | null {
  try {
    const bytes = decodeBase64UrlBytes(input);
    const text = new TextDecoder().decode(bytes);
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function getClientIp(request: Request): string {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

function isPrivateOrLocalDomain(domain: string): boolean {
  return (
    domain === 'localhost' ||
    domain.endsWith('.local') ||
    domain.endsWith('.localhost') ||
    domain.endsWith('.internal') ||
    /^\d+\.\d+\.\d+\.\d+$/.test(domain)
  );
}

export function hasScope(auth: AuthContext, requiredScope: string): boolean {
  if (auth.isAdmin) return true;
  return auth.scopes.includes('*') || auth.scopes.includes(requiredScope);
}

export function isAuthorizedForContract(auth: AuthContext, contractId: string): boolean {
  if (auth.isAdmin) return true;
  const ns = classifyNamespace(contractId);
  if (ns.tier === 'core') return false;
  if (auth.allowedPrefixes.includes('*')) return true;
  return auth.allowedPrefixes.some((p) => contractId === p || contractId.startsWith(p));
}

export async function authenticatePublisher(request: Request, env: WorkerEnv): Promise<AuthResult> {
  const auth = request.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ')) {
    return { ok: false, error: 'Missing Authorization: Bearer <token>' };
  }
  const token = auth.slice('Bearer '.length).trim();
  if (!token) {
    return { ok: false, error: 'Empty bearer token' };
  }

  if (env.REGISTRY_ADMIN_TOKEN && (await constantTimeEqual(token, env.REGISTRY_ADMIN_TOKEN))) {
    return {
      ok: true,
      isAdmin: true,
      publisherId: null,
      handle: 'admin',
      allowedPrefixes: ['*'],
      trust: 'official',
      scopes: ['*'],
      tokenId: null,
    };
  }

  const tokenHash = await sha256Hex(token);

  const scoped = await env.DB.prepare(
    `SELECT pt.id AS token_id, pt.publisher_id, pt.scopes_json, pt.expires_at, pt.revoked_at,
            p.handle, p.allowed_prefixes_json, p.trust
     FROM publisher_tokens pt
     JOIN publishers p ON p.id = pt.publisher_id
     WHERE pt.token_sha256 = ?`,
  )
    .bind(tokenHash)
    .first<JoinedTokenRow>();

  if (scoped) {
    if (scoped.revoked_at) {
      return { ok: false, error: 'Publisher token has been revoked' };
    }
    if (scoped.expires_at && Date.parse(scoped.expires_at) <= Date.now()) {
      return { ok: false, error: 'Publisher token has expired' };
    }
    const scopes = parseJsonArray(scoped.scopes_json);
    return {
      ok: true,
      isAdmin: false,
      publisherId: scoped.publisher_id,
      handle: scoped.handle,
      allowedPrefixes: parseJsonArray(scoped.allowed_prefixes_json),
      trust: scoped.trust || 'community',
      scopes: scopes.length > 0 ? scopes : ['publish'],
      tokenId: scoped.token_id,
    };
  }

  const legacy = await env.DB.prepare(
    'SELECT id, handle, allowed_prefixes_json, trust FROM publishers WHERE token_sha256 = ?',
  )
    .bind(tokenHash)
    .first<LegacyPublisherRow>();

  if (!legacy) {
    return { ok: false, error: 'Invalid publisher token' };
  }

  return {
    ok: true,
    isAdmin: false,
    publisherId: legacy.id,
    handle: legacy.handle,
    allowedPrefixes: parseJsonArray(legacy.allowed_prefixes_json),
    trust: legacy.trust || 'community',
    scopes: [...DEFAULT_PUBLISHER_SCOPES],
    tokenId: null,
  };
}

export async function checkRateLimit(
  env: WorkerEnv,
  rateKey: string,
  maxRequests: number,
  windowSeconds: number,
): Promise<RateLimitResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const existing = await env.DB.prepare('SELECT window_start, req_count FROM rate_limits WHERE rate_key = ?')
    .bind(rateKey)
    .first<RateLimitRow>();

  if (!existing || nowSec - existing.window_start >= windowSeconds) {
    await env.DB.prepare(
      `INSERT INTO rate_limits (rate_key, window_start, req_count)
       VALUES (?, ?, 1)
       ON CONFLICT(rate_key) DO UPDATE SET window_start = excluded.window_start, req_count = 1`,
    )
      .bind(rateKey, nowSec)
      .run();
    return {
      ok: true,
      remaining: Math.max(0, maxRequests - 1),
      resetAt: nowSec + windowSeconds,
    };
  }

  if (existing.req_count >= maxRequests) {
    return {
      ok: false,
      remaining: 0,
      resetAt: existing.window_start + windowSeconds,
    };
  }

  const nextCount = existing.req_count + 1;
  await env.DB.prepare('UPDATE rate_limits SET req_count = ? WHERE rate_key = ?')
    .bind(nextCount, rateKey)
    .run();

  return {
    ok: true,
    remaining: Math.max(0, maxRequests - nextCount),
    resetAt: existing.window_start + windowSeconds,
  };
}

async function verifyGitHubToken(
  githubToken: string,
  requestedHandle: string,
): Promise<{ readonly ok: true; readonly handle: string } | { readonly ok: false; readonly error: string; readonly status: number }> {
  const resp = await fetch('https://api.github.com/user', {
    headers: {
      authorization: `Bearer ${githubToken}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'harness-spi-registry',
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    return { ok: false, error: `GitHub token verification failed (HTTP ${resp.status})`, status: 401 };
  }
  const user = (await resp.json()) as { login?: string };
  const login = typeof user.login === 'string' ? user.login.toLowerCase() : '';
  if (!login) {
    return { ok: false, error: 'GitHub response missing user login', status: 401 };
  }
  if (requestedHandle && login !== requestedHandle) {
    return {
      ok: false,
      error: `GitHub user "${login}" does not match requested handle "${requestedHandle}"`,
      status: 403,
    };
  }
  return { ok: true, handle: login };
}

async function verifyGitHubOidcJwt(
  oidcToken: string,
  requestedHandle: string,
  env: WorkerEnv,
  requestOrigin: string,
): Promise<{ readonly ok: true; readonly handle: string } | { readonly ok: false; readonly error: string; readonly status: number }> {
  const parts = oidcToken.split('.');
  if (parts.length !== 3) {
    return { ok: false, error: 'Malformed OIDC JWT', status: 400 };
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const header = decodeBase64UrlJson<JwtHeader>(headerB64);
  const claims = decodeBase64UrlJson<GitHubOidcClaims>(payloadB64);
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return { ok: false, error: 'OIDC JWT must use RS256 with a valid kid header', status: 401 };
  }

  const jwksResp = await fetch('https://token.actions.githubusercontent.com/.well-known/jwks', {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!jwksResp.ok) {
    return { ok: false, error: `Failed to fetch GitHub Actions JWKS (HTTP ${jwksResp.status})`, status: 502 };
  }
  const jwks = (await jwksResp.json()) as JwksDocument;
  const matchingKey = (jwks.keys || []).find((k) => k.kid === header.kid && k.kty === 'RSA');
  if (!matchingKey) {
    return { ok: false, error: `No matching RSA JWK found for kid "${header.kid}"`, status: 401 };
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    matchingKey,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const signatureBytes = decodeBase64UrlBytes(sigB64);
  const validSig = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', cryptoKey, signatureBytes, signingInput);
  if (!validSig) {
    return { ok: false, error: 'OIDC JWT signature verification failed', status: 401 };
  }

  if (claims.iss !== 'https://token.actions.githubusercontent.com') {
    return { ok: false, error: `Unexpected OIDC issuer "${String(claims.iss ?? '')}"`, status: 401 };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) {
    return { ok: false, error: 'OIDC JWT has expired', status: 401 };
  }
  if (typeof claims.nbf === 'number' && claims.nbf > nowSec + 60) {
    return { ok: false, error: 'OIDC JWT is not yet valid (nbf)', status: 401 };
  }

  const allowedAudiences = new Set<string>(['harness-spi', 'https://harness-spi.helms.ai', requestOrigin]);
  if (env.REGISTRY_BASE_URL) allowedAudiences.add(env.REGISTRY_BASE_URL);
  const audList = Array.isArray(claims.aud) ? claims.aud : typeof claims.aud === 'string' ? [claims.aud] : [];
  if (audList.length === 0 || !audList.some((a) => allowedAudiences.has(a))) {
    return { ok: false, error: 'OIDC JWT audience mismatch', status: 401 };
  }

  const owner = typeof claims.repository_owner === 'string' ? claims.repository_owner.toLowerCase() : '';
  if (!owner || !HANDLE_RE.test(owner)) {
    return { ok: false, error: 'OIDC JWT missing valid repository_owner claim', status: 401 };
  }
  if (requestedHandle && owner !== requestedHandle) {
    return {
      ok: false,
      error: `OIDC repository_owner "${owner}" does not match requested handle "${requestedHandle}"`,
      status: 403,
    };
  }

  return { ok: true, handle: owner };
}

function normalizeScopes(rawScopes: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) return [...fallback];
  const filtered = rawScopes
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim())
    .filter((s) => VALID_SCOPES.has(s));
  return filtered.length > 0 ? [...new Set(filtered)] : [...fallback];
}

function computeExpiresAt(expiresInDays: unknown): string | null {
  if (typeof expiresInDays !== 'number' || !Number.isFinite(expiresInDays) || expiresInDays <= 0) {
    return null;
  }
  const clampedDays = Math.min(365, expiresInDays);
  return new Date(Date.now() + clampedDays * 86_400_000).toISOString();
}

async function handleRegister(request: Request, env: WorkerEnv, url: URL): Promise<Response> {
  const rl = await checkRateLimit(env, `auth-register:${getClientIp(request)}`, 10, 3600);
  if (!rl.ok) {
    return jsonResponse(request, { ok: false, error: 'Rate limit exceeded for publisher registration' }, 429);
  }

  let body: {
    handle?: string;
    githubToken?: string;
    oidcToken?: string;
    label?: string;
    scopes?: string[];
    allowedPrefixes?: string[];
    trust?: string;
    expiresInDays?: number;
  };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse(request, { ok: false, error: 'Invalid JSON body' }, 400);
  }

  const requestedHandle = typeof body.handle === 'string' ? body.handle.replace(/^@/, '').trim().toLowerCase() : '';
  if (requestedHandle && !HANDLE_RE.test(requestedHandle)) {
    return jsonResponse(request, { ok: false, error: 'Invalid publisher handle format' }, 400);
  }

  const callerAuth = request.headers.get('authorization') ? await authenticatePublisher(request, env) : null;
  let verifiedHandle = requestedHandle;
  let requestedPrefixes: string[] | null = null;
  let requestedTrust: string | null = null;

  if (callerAuth?.ok && callerAuth.isAdmin) {
    if (!verifiedHandle) {
      return jsonResponse(request, { ok: false, error: 'Missing required "handle" for admin registration' }, 400);
    }
    if (Array.isArray(body.allowedPrefixes) && body.allowedPrefixes.length > 0) {
      requestedPrefixes = body.allowedPrefixes.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
    }
    if (body.trust === 'official' || body.trust === 'verified' || body.trust === 'community') {
      requestedTrust = body.trust;
    }
  } else if (typeof body.githubToken === 'string' && body.githubToken.trim()) {
    if (!requestedHandle) {
      return jsonResponse(request, { ok: false, error: 'Missing required "handle" for GitHub token verification' }, 400);
    }
    const gh = await verifyGitHubToken(body.githubToken.trim(), requestedHandle);
    if (!gh.ok) return jsonResponse(request, { ok: false, error: gh.error }, gh.status);
    verifiedHandle = gh.handle;
  } else if (typeof body.oidcToken === 'string' && body.oidcToken.trim()) {
    const oidc = await verifyGitHubOidcJwt(body.oidcToken.trim(), requestedHandle, env, url.origin);
    if (!oidc.ok) return jsonResponse(request, { ok: false, error: oidc.error }, oidc.status);
    verifiedHandle = oidc.handle;
  } else {
    return jsonResponse(
      request,
      { ok: false, error: 'Registration requires githubToken, oidcToken, or REGISTRY_ADMIN_TOKEN bearer auth' },
      401,
    );
  }

  const existing = await env.DB.prepare('SELECT id, handle, allowed_prefixes_json, trust FROM publishers WHERE handle = ?')
    .bind(verifiedHandle)
    .first<LegacyPublisherRow>();

  const defaultPrefix = `@${verifiedHandle}/`;
  const mergedPrefixes = new Set<string>(existing ? parseJsonArray(existing.allowed_prefixes_json) : []);
  mergedPrefixes.add(defaultPrefix);
  if (requestedPrefixes) {
    for (const p of requestedPrefixes) mergedPrefixes.add(p);
  }
  const finalPrefixes = [...mergedPrefixes];
  const finalTrust = requestedTrust || existing?.trust || 'community';
  const publisherId = existing?.id || crypto.randomUUID();
  const now = new Date().toISOString();

  if (!existing) {
    const sentinelHash = await sha256Hex(`managed-token:${publisherId}:${crypto.randomUUID()}`);
    await env.DB.prepare(
      `INSERT INTO publishers (id, handle, token_sha256, allowed_prefixes_json, trust, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
      .bind(publisherId, verifiedHandle, sentinelHash, JSON.stringify(finalPrefixes), finalTrust, now)
      .run();

    await env.DB.prepare(
      'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(
        crypto.randomUUID(),
        'publisher.registered',
        null,
        null,
        finalTrust,
        `Registered publisher @${verifiedHandle} (${finalPrefixes.join(', ')})`,
        verifiedHandle,
        now,
      )
      .run();
  } else {
    await env.DB.prepare('UPDATE publishers SET allowed_prefixes_json = ?, trust = ? WHERE id = ?')
      .bind(JSON.stringify(finalPrefixes), finalTrust, publisherId)
      .run();
  }

  const rawToken = `hspi_${randomHex(24)}`;
  const tokenSha = await sha256Hex(rawToken);
  const tokenId = crypto.randomUUID();
  const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 64) : 'default';
  const scopes = normalizeScopes(body.scopes, DEFAULT_PUBLISHER_SCOPES);
  const expiresAt = computeExpiresAt(body.expiresInDays);

  await env.DB.prepare(
    `INSERT INTO publisher_tokens (id, publisher_id, label, token_sha256, scopes_json, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
  )
    .bind(tokenId, publisherId, label, tokenSha, JSON.stringify(scopes), expiresAt, now)
    .run();

  return jsonResponse(
    request,
    {
      ok: true,
      publisherId,
      handle: verifiedHandle,
      tokenId,
      token: rawToken,
      allowedPrefixes: finalPrefixes,
      trust: finalTrust,
      scopes,
      expiresAt,
      createdAt: now,
    },
    201,
  );
}

async function handleDomainChallenge(request: Request, env: WorkerEnv): Promise<Response> {
  const auth = await authenticatePublisher(request, env);
  if (!auth.ok) return jsonResponse(request, { ok: false, error: auth.error }, 401);
  if (!hasScope(auth, 'domain') || !auth.publisherId) {
    return jsonResponse(request, { ok: false, error: 'Token lacks "domain" scope or publisher identity' }, 403);
  }

  const rl = await checkRateLimit(env, `domain-challenge:${auth.handle}`, 20, 3600);
  if (!rl.ok) return jsonResponse(request, { ok: false, error: 'Rate limit exceeded for domain challenges' }, 429);

  let body: { domain?: string; method?: string; challengeType?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse(request, { ok: false, error: 'Invalid JSON body' }, 400);
  }

  const domain = typeof body.domain === 'string' ? body.domain.trim().toLowerCase() : '';
  if (!DOMAIN_RE.test(domain) || isPrivateOrLocalDomain(domain)) {
    return jsonResponse(request, { ok: false, error: `Invalid or non-public domain "${domain}"` }, 400);
  }

  const rawMethod = body.method ?? body.challengeType ?? 'well-known';
  if (rawMethod !== 'well-known' && rawMethod !== 'dns-txt') {
    return jsonResponse(request, { ok: false, error: 'Challenge method must be "well-known" or "dns-txt"' }, 400);
  }

  const challengeId = crypto.randomUUID();
  const challengeToken = `hspi-verify-${randomHex(16)}`;
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

  await env.DB.prepare(
    `INSERT INTO publisher_challenges (id, publisher_id, challenge_type, target, challenge_token, status, expires_at, verified_at, created_at)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, NULL, ?)`,
  )
    .bind(challengeId, auth.publisherId, rawMethod, domain, challengeToken, expiresAt, now)
    .run();

  const instructions =
    rawMethod === 'well-known'
      ? `Serve "${challengeToken}" at https://${domain}/.well-known/harness-spi-verify.txt`
      : `Publish a DNS TXT record on _harness-spi.${domain} with value "${challengeToken}"`;

  return jsonResponse(
    request,
    {
      ok: true,
      challengeId,
      domain,
      method: rawMethod,
      token: challengeToken,
      expiresAt,
      instructions,
    },
    201,
  );
}

async function verifyWellKnownToken(domain: string, expectedToken: string): Promise<boolean> {
  const resp = await fetch(`https://${domain}/.well-known/harness-spi-verify.txt`, {
    headers: { accept: 'text/plain' },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) return false;
  const text = await resp.text();
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some((line) => line === expectedToken);
}

async function verifyDnsTxtToken(domain: string, expectedToken: string): Promise<boolean> {
  const dohUrl = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(`_harness-spi.${domain}`)}&type=TXT`;
  const resp = await fetch(dohUrl, {
    headers: { accept: 'application/dns-json' },
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) return false;
  const data = (await resp.json()) as { Answer?: Array<{ type?: number; data?: string }> };
  for (const ans of data.Answer || []) {
    if (typeof ans.data !== 'string') continue;
    const normalized = ans.data.replace(/^"|"$/g, '').replace(/"\s*"/g, '').trim();
    if (normalized === expectedToken || normalized.includes(expectedToken)) {
      return true;
    }
  }
  return false;
}

async function handleDomainVerify(request: Request, env: WorkerEnv): Promise<Response> {
  const auth = await authenticatePublisher(request, env);
  if (!auth.ok) return jsonResponse(request, { ok: false, error: auth.error }, 401);
  if (!hasScope(auth, 'domain') || !auth.publisherId) {
    return jsonResponse(request, { ok: false, error: 'Token lacks "domain" scope or publisher identity' }, 403);
  }

  let body: { challengeId?: string; domain?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse(request, { ok: false, error: 'Invalid JSON body' }, 400);
  }

  let challenge: PublisherChallengeRow | null = null;
  if (typeof body.challengeId === 'string' && body.challengeId.trim()) {
    challenge = await env.DB.prepare(
      'SELECT * FROM publisher_challenges WHERE id = ? AND publisher_id = ?',
    )
      .bind(body.challengeId.trim(), auth.publisherId)
      .first<PublisherChallengeRow>();
  } else if (typeof body.domain === 'string' && body.domain.trim()) {
    challenge = await env.DB.prepare(
      "SELECT * FROM publisher_challenges WHERE target = ? AND publisher_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1",
    )
      .bind(body.domain.trim().toLowerCase(), auth.publisherId)
      .first<PublisherChallengeRow>();
  } else {
    return jsonResponse(request, { ok: false, error: 'Provide challengeId or domain' }, 400);
  }

  if (!challenge) {
    return jsonResponse(request, { ok: false, error: 'Domain verification challenge not found' }, 404);
  }
  if (challenge.status === 'verified') {
    return jsonResponse(request, {
      ok: true,
      domain: challenge.target,
      verified: true,
      alreadyVerified: true,
    });
  }
  if (Date.parse(challenge.expires_at) <= Date.now()) {
    await env.DB.prepare("UPDATE publisher_challenges SET status = 'expired' WHERE id = ?")
      .bind(challenge.id)
      .run();
    return jsonResponse(request, { ok: false, error: 'Domain verification challenge has expired' }, 410);
  }

  let verified = false;
  try {
    verified =
      challenge.challenge_type === 'dns-txt'
        ? await verifyDnsTxtToken(challenge.target, challenge.challenge_token)
        : await verifyWellKnownToken(challenge.target, challenge.challenge_token);
  } catch {
    verified = false;
  }

  if (!verified) {
    return jsonResponse(
      request,
      {
        ok: false,
        error: `Domain verification proof not found for ${challenge.target} (${challenge.challenge_type})`,
      },
      422,
    );
  }

  const now = new Date().toISOString();
  const pubRow = await env.DB.prepare('SELECT id, handle, allowed_prefixes_json, trust FROM publishers WHERE id = ?')
    .bind(auth.publisherId)
    .first<LegacyPublisherRow>();
  if (!pubRow) {
    return jsonResponse(request, { ok: false, error: 'Publisher record missing' }, 404);
  }

  const prefixes = new Set<string>(parseJsonArray(pubRow.allowed_prefixes_json));
  prefixes.add(`${challenge.target}/`);
  const nextPrefixes = [...prefixes];
  const nextTrust = pubRow.trust === 'official' ? 'official' : 'verified';

  await env.DB.batch([
    env.DB.prepare("UPDATE publisher_challenges SET status = 'verified', verified_at = ? WHERE id = ?").bind(
      now,
      challenge.id,
    ),
    env.DB.prepare('UPDATE publishers SET allowed_prefixes_json = ?, trust = ? WHERE id = ?').bind(
      JSON.stringify(nextPrefixes),
      nextTrust,
      auth.publisherId,
    ),
    env.DB.prepare(
      'INSERT INTO changelog_events (id, event_type, contract_id, version, trust, summary, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      crypto.randomUUID(),
      'domain.verified',
      null,
      null,
      nextTrust,
      `Verified domain ownership for ${challenge.target} (${challenge.challenge_type})`,
      auth.handle,
      now,
    ),
  ]);

  return jsonResponse(request, {
    ok: true,
    domain: challenge.target,
    verified: true,
    trust: nextTrust,
    allowedPrefixes: nextPrefixes,
  });
}

async function handleTokens(request: Request, env: WorkerEnv, pathname: string, url: URL): Promise<Response> {
  const auth = await authenticatePublisher(request, env);
  if (!auth.ok) return jsonResponse(request, { ok: false, error: auth.error }, 401);

  if (request.method === 'GET' && pathname === '/api/v0.1/auth/tokens') {
    const targetPublisherId = auth.isAdmin
      ? url.searchParams.get('publisherId') || auth.publisherId
      : auth.publisherId;
    if (!targetPublisherId) {
      return jsonResponse(request, { ok: true, tokens: [] });
    }
    const rows = await env.DB.prepare(
      'SELECT id, label, scopes_json, expires_at, revoked_at, created_at FROM publisher_tokens WHERE publisher_id = ? ORDER BY created_at DESC',
    )
      .bind(targetPublisherId)
      .all<PublisherTokenMetaRow>();

    const nowMs = Date.now();
    const tokens: TokenListEntry[] = (rows.results || []).map((r) => ({
      id: r.id,
      label: r.label,
      scopes: parseJsonArray(r.scopes_json),
      expiresAt: r.expires_at,
      revokedAt: r.revoked_at,
      createdAt: r.created_at,
      active: !r.revoked_at && (!r.expires_at || Date.parse(r.expires_at) > nowMs),
    }));
    return jsonResponse(request, { ok: true, tokens });
  }

  if (request.method === 'POST' && pathname === '/api/v0.1/auth/tokens') {
    if (!hasScope(auth, 'tokens') || !auth.publisherId) {
      return jsonResponse(request, { ok: false, error: 'Token lacks "tokens" scope or publisher identity' }, 403);
    }
    let body: { label?: string; scopes?: string[]; expiresInDays?: number };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return jsonResponse(request, { ok: false, error: 'Invalid JSON body' }, 400);
    }

    const requestedScopes = normalizeScopes(body.scopes, ['publish']);
    if (!auth.isAdmin && !auth.scopes.includes('*')) {
      const disallowed = requestedScopes.filter((s) => !auth.scopes.includes(s));
      if (disallowed.length > 0) {
        return jsonResponse(
          request,
          { ok: false, error: `Cannot mint token with unheld scopes: ${disallowed.join(', ')}` },
          403,
        );
      }
    }

    const tokenId = crypto.randomUUID();
    const rawToken = `hspi_${randomHex(24)}`;
    const tokenSha = await sha256Hex(rawToken);
    const label = typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 64) : 'scoped';
    const expiresAt = computeExpiresAt(body.expiresInDays);
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO publisher_tokens (id, publisher_id, label, token_sha256, scopes_json, expires_at, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
      .bind(tokenId, auth.publisherId, label, tokenSha, JSON.stringify(requestedScopes), expiresAt, now)
      .run();

    return jsonResponse(
      request,
      {
        ok: true,
        tokenId,
        label,
        token: rawToken,
        scopes: requestedScopes,
        expiresAt,
        createdAt: now,
      },
      201,
    );
  }

  if (request.method === 'DELETE') {
    if (!hasScope(auth, 'tokens')) {
      return jsonResponse(request, { ok: false, error: 'Token lacks "tokens" scope' }, 403);
    }
    const pathMatch = pathname.match(/^\/api\/v0\.1\/auth\/tokens\/([^/]+)$/);
    let tokenId = pathMatch ? decodeURIComponent(pathMatch[1]!) : url.searchParams.get('id') || '';
    if (!tokenId) {
      try {
        const body = (await request.json()) as { tokenId?: string; id?: string };
        tokenId = (body.tokenId || body.id || '').trim();
      } catch {
        // Optional body when id passed in query or path
      }
    }
    if (!tokenId) {
      return jsonResponse(request, { ok: false, error: 'Missing tokenId to revoke' }, 400);
    }

    const existing = await env.DB.prepare('SELECT id, publisher_id, revoked_at FROM publisher_tokens WHERE id = ?')
      .bind(tokenId)
      .first<{ id: string; publisher_id: string; revoked_at: string | null }>();
    if (!existing) {
      return jsonResponse(request, { ok: false, error: `Token "${tokenId}" not found` }, 404);
    }
    if (!auth.isAdmin && existing.publisher_id !== auth.publisherId) {
      return jsonResponse(request, { ok: false, error: 'Not authorized to revoke this token' }, 403);
    }

    const now = new Date().toISOString();
    await env.DB.prepare('UPDATE publisher_tokens SET revoked_at = ? WHERE id = ?')
      .bind(existing.revoked_at || now, tokenId)
      .run();

    return jsonResponse(request, { ok: true, revoked: true, tokenId });
  }

  return jsonResponse(request, { ok: false, error: `Method ${request.method} not allowed on ${pathname}` }, 405);
}

export async function handleAuthRoute(request: Request, env: WorkerEnv, url: URL): Promise<Response | null> {
  const pathname = url.pathname;

  if (pathname === '/api/v0.1/auth/register' && request.method === 'POST') {
    return handleRegister(request, env, url);
  }
  if (pathname === '/api/v0.1/auth/domain/challenge' && request.method === 'POST') {
    return handleDomainChallenge(request, env);
  }
  if (pathname === '/api/v0.1/auth/domain/verify' && request.method === 'POST') {
    return handleDomainVerify(request, env);
  }
  if (pathname === '/api/v0.1/auth/tokens' || pathname.startsWith('/api/v0.1/auth/tokens/')) {
    return handleTokens(request, env, pathname, url);
  }

  return null;
}
