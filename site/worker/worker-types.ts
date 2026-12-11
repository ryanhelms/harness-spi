// Shared Cloudflare Worker types, structural binding interfaces, and core registry helpers.

export const SPI_VERSION = '0.2';

export const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, POST, DELETE, OPTIONS',
  'access-control-allow-headers': 'Accept, Content-Type, Authorization, If-None-Match',
};

export const CONTRACT_ID_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}@(?:[1-9][0-9]*|0\.(?:0|[1-9][0-9]*))$/;

export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export interface D1ResultLike<T = Record<string, unknown>> {
  results: T[];
  success?: boolean;
}

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<D1ResultLike<T>[]>;
}

export interface R2ObjectBodyLike {
  text(): Promise<string>;
}

export interface R2PutOptionsLike {
  httpMetadata?: {
    contentType?: string;
  };
  customMetadata?: Record<string, string>;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  put(
    key: string,
    value: string | ArrayBuffer | ArrayBufferView | ReadableStream<Uint8Array> | Blob | null,
    options?: R2PutOptionsLike,
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
}

export interface VectorizeMatchLike {
  id: string;
  score: number;
  metadata?: Record<string, unknown>;
}

export interface VectorizeMatchesLike {
  matches: VectorizeMatchLike[];
}

export interface VectorizeVectorLike {
  id: string;
  values: number[];
  metadata?: Record<string, string | number | boolean | string[]>;
}

export interface VectorizeIndexLike {
  query(
    vector: number[],
    options?: {
      topK?: number;
      returnMetadata?: boolean | 'all' | 'indexed' | 'none';
      filter?: Record<string, unknown>;
    },
  ): Promise<VectorizeMatchesLike>;
  upsert(vectors: VectorizeVectorLike[]): Promise<unknown>;
  deleteByIds(ids: string[]): Promise<unknown>;
}

export interface AiLike {
  run(model: string, input: Record<string, unknown>): Promise<unknown>;
}

export interface FetcherLike {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface WorkerEnv {
  ASSETS: FetcherLike;
  DB: D1DatabaseLike;
  ARTIFACTS: R2BucketLike;
  VECTORS: VectorizeIndexLike;
  AI: AiLike;
  REGISTRY_ADMIN_TOKEN?: string;
  REGISTRY_ID?: string;
  REGISTRY_NAME?: string;
  REGISTRY_BASE_URL?: string;
  EMBEDDING_MODEL?: string;
  REGISTRY_SIGNING_PRIVATE_JWK?: string;
  REGISTRY_SIGNING_PUBLIC_JWK?: string;
  REGISTRY_SIGNING_KID?: string;
}

export interface AuthContext {
  readonly isAdmin: boolean;
  readonly publisherId: string | null;
  readonly handle: string;
  readonly allowedPrefixes: string[];
  readonly trust: string;
  readonly scopes: string[];
  readonly tokenId: string | null;
}

export interface CatalogItemRow {
  chunk_id: string;
  kind: string;
  item_id: string;
  namespace: string;
  owner: string | null;
  revision: string;
  status: string;
  trust: string;
  cardinality: string | null;
  fail_mode: string | null;
  title: string;
  summary: string;
  url_path: string;
  r2_key: string;
  sha256: string;
  estimated_tokens: number;
  transports_json: string;
  languages_json: string;
  features_json: string;
  tags_json: string;
  synonyms_json: string;
  search_text: string;
  source_domain: string | null;
  updated_at: string;
}

export interface FederatedDomainRow {
  domain: string;
  well_known_url: string;
  registry_id: string | null;
  catalog_version: string | null;
  verified: number;
  status: string;
  contract_count: number;
  last_etag: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  created_at: string;
}

export interface ContractRevisionRow {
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
}

export interface ProviderAttestationRow {
  id: string;
  provider_id: string;
  contract_id: string;
  contract_version: string;
  plugin_name: string;
  plugin_version: string;
  repository_url: string | null;
  marketplace: string | null;
  tck_passed: number;
  tck_checks_passed: number;
  tck_checks_total: number;
  tck_sha256: string | null;
  publisher_handle: string | null;
  trust: string;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface LintResult {
  readonly ok: boolean;
  readonly errors: string[];
  readonly warnings: string[];
}

export interface SemverParts {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string[];
  readonly raw: string;
}

export interface NamespaceClassification {
  readonly tier: 'core' | 'org' | 'domain';
  readonly owner: string | null;
  readonly name: string;
  readonly epoch: string;
  readonly major: number;
  readonly minor: number | null;
  readonly preReleaseChannel: boolean;
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const ua = new Uint8Array(ha);
  const ub = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ua.length; i += 1) {
    diff |= ua[i]! ^ ub[i]!;
  }
  return diff === 0;
}

export function parseJsonArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export function contractSlug(id: string): string {
  return id.replace(/\//g, '__');
}

export function classifyNamespace(id: string): NamespaceClassification {
  const at = id.lastIndexOf('@');
  const epoch = id.slice(at + 1);
  const preReleaseChannel = epoch.startsWith('0.');
  const major = preReleaseChannel ? 0 : Number(epoch);
  const minor = preReleaseChannel ? Number(epoch.slice(2)) : null;
  const stem = id.slice(0, at);
  const slash = stem.indexOf('/');
  const base = { epoch, major, minor, preReleaseChannel };
  if (slash === -1) return { ...base, tier: 'core', owner: null, name: stem };
  const prefix = stem.slice(0, slash);
  const name = stem.slice(slash + 1);
  return { ...base, tier: prefix.startsWith('@') ? 'org' : 'domain', owner: prefix, name };
}

export function parseSemver(v: string): SemverParts | null {
  const raw = String(v || '').trim();
  const m = raw.match(SEMVER_RE);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    raw,
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  for (let i = 0; i < Math.max(pa.prerelease.length, pb.prerelease.length); i += 1) {
    if (i >= pa.prerelease.length) return -1;
    if (i >= pb.prerelease.length) return 1;
    const ai = pa.prerelease[i]!;
    const bi = pb.prerelease[i]!;
    if (ai === bi) continue;
    const an = /^\d+$/.test(ai);
    const bn = /^\d+$/.test(bi);
    if (an && bn) return Number(ai) - Number(bi);
    if (an) return -1;
    if (bn) return 1;
    return ai < bi ? -1 : 1;
  }
  return 0;
}

export function contractVersionMatchesChannel(contractId: string, version: string): boolean {
  const ns = classifyNamespace(contractId);
  const sv = parseSemver(version);
  if (!sv) return false;
  if (ns.major > 0) return sv.major === ns.major;
  return sv.major === 0 && sv.minor === ns.minor;
}

export async function respondWithEtag(
  request: Request,
  body: string,
  contentType: string,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const hash = (await sha256Hex(body)).slice(0, 24);
  const etag = `"spi-${hash}"`;
  const headers: Record<string, string> = {
    ...CORS_HEADERS,
    'content-type': contentType,
    etag,
    vary: 'Accept',
    'cache-control': 'public, max-age=60, must-revalidate',
    ...extraHeaders,
  };
  const inm = request.headers.get('if-none-match');
  if (status === 200 && inm && inm.trim() === etag) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : body, { status, headers });
}

export function jsonResponse(
  request: Request,
  payload: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  return respondWithEtag(
    request,
    `${JSON.stringify(payload, null, 2)}\n`,
    'application/json; charset=utf-8',
    status,
    extraHeaders,
  );
}
