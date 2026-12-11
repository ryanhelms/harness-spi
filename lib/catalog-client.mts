// Thin HTTP-first + Local Mirror + Multi-Catalog client with ETag revalidation, SHA-256 verification, and offline BM25 fallback.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSpiConfig } from './container.mts';
import {
  DEFAULT_CATALOG_URL,
  ensurePrivateDir,
  readJsonSafe,
  sha256Hex,
  spiCacheDir,
  writeJsonAtomic,
} from './paths.mts';
import {
  buildConstructionBundle,
  filterBaseObjectLang,
  projectFields,
  searchCatalogIndex,
  type BaseObjectArtifact,
  type ConstructionBundleResult,
  type ConstructionBundleSuccess,
  type SearchCatalogResult,
  type SearchIndex,
  type SearchQueryParams,
} from './search-engine.mts';
import type { CatalogMode } from './types.mts';
import {
  ContractUriResolver,
  type FetchContractResult,
  type FetchTckResult,
  type FetchVersionsResult,
} from './uri-resolver.mts';

export interface ResolvedCatalogEntry {
  readonly id: string;
  readonly source: string;
  readonly localDir?: string | null;
  readonly priority: number;
  readonly authTokenEnv?: string | null;
  readonly verifyIntegrity: boolean;
  readonly cacheTtlSeconds?: number;
}

export interface ResolvedCatalogsConfig {
  readonly mode: CatalogMode;
  readonly catalogs: ResolvedCatalogEntry[];
}

export interface CatalogFetchMeta {
  readonly catalogId?: string;
  readonly source: string;
  readonly fromCache?: boolean;
  readonly revalidated304?: boolean;
  readonly offlineFallback?: boolean;
  readonly resolvedContractUri?: string;
  readonly resolvedVersion?: string | null;
}

export interface CatalogFetchErrorItem {
  readonly catalogId: string;
  readonly error: string;
}

export interface CatalogFetchSuccess<T> {
  readonly ok: true;
  readonly data: T;
  readonly meta: CatalogFetchMeta;
}

export interface CatalogFetchFailure {
  readonly ok: false;
  readonly code?: string;
  readonly error: string;
  readonly catalogId?: string;
  readonly errors?: CatalogFetchErrorItem[];
}

export type CatalogFetchResult<T> = CatalogFetchSuccess<T> | CatalogFetchFailure;

export interface DiscoveredCatalogCounts {
  readonly contracts: number;
  readonly baseObjects: number;
  readonly patterns: number;
}

export interface DiscoveredCatalogInfo {
  readonly id: string;
  readonly source: string;
  readonly ok: boolean;
  readonly error?: string;
  readonly transport?: string;
  readonly fromCache?: boolean;
  readonly catalogVersion?: string;
  readonly spiVersion?: string;
  readonly integritySha256?: string | null;
  readonly capabilities?: Record<string, unknown>;
  readonly counts?: DiscoveredCatalogCounts;
}

export interface CatalogContractSummary {
  readonly id: string;
  readonly version?: string;
  readonly name?: string;
  readonly cardinality?: string;
  readonly failMode?: string;
  readonly summary?: string;
  readonly catalogId: string;
  readonly [key: string]: unknown;
}

export interface CatalogBaseObjectSummary {
  readonly id: string;
  readonly name?: string;
  readonly languages?: readonly string[];
  readonly summary?: string;
  readonly catalogId: string;
  readonly [key: string]: unknown;
}

export interface CatalogPatternSummary {
  readonly id: string;
  readonly name?: string;
  readonly cardinality?: string;
  readonly summary?: string;
  readonly catalogId: string;
  readonly [key: string]: unknown;
}

export interface CatalogDiscoverResult {
  readonly ok: boolean;
  readonly mode: CatalogMode;
  readonly catalogs: DiscoveredCatalogInfo[];
  readonly contracts: CatalogContractSummary[];
  readonly baseObjects: CatalogBaseObjectSummary[];
  readonly patterns: CatalogPatternSummary[];
}

export interface CatalogSearchResult extends SearchCatalogResult {
  readonly source?: string;
  readonly catalogId?: string;
}

export interface CatalogIndexSectionSuccess {
  readonly ok: true;
  readonly spiVersion?: string;
  readonly count?: number;
  readonly items?: readonly Record<string, unknown>[];
  readonly meta: CatalogFetchMeta;
  readonly [key: string]: unknown;
}

export type CatalogIndexSectionResult = CatalogIndexSectionSuccess | CatalogFetchFailure;

export interface CatalogSchemaSuccess {
  readonly ok: true;
  readonly id: string;
  readonly schema: Record<string, unknown>;
  readonly meta: CatalogFetchMeta;
}

export type CatalogSchemaResult = CatalogSchemaSuccess | CatalogFetchFailure;

export interface CatalogPatternSuccess {
  readonly ok: true;
  readonly id: string;
  readonly pattern: Record<string, unknown>;
  readonly meta: CatalogFetchMeta;
}

export type CatalogPatternResult = CatalogPatternSuccess | CatalogFetchFailure;

export interface CatalogTemplateSuccess {
  readonly ok: true;
  readonly id: string;
  readonly template: Record<string, unknown>;
  readonly meta: CatalogFetchMeta;
}

export type CatalogTemplateResult = CatalogTemplateSuccess | CatalogFetchFailure;

export interface CatalogBaseObjectSuccess {
  readonly ok: true;
  readonly baseObject: BaseObjectArtifact | Record<string, unknown>;
  readonly meta: CatalogFetchMeta;
}

export type CatalogBaseObjectResult = CatalogBaseObjectSuccess | CatalogFetchFailure;

export interface CatalogConstructionBundleSuccess extends ConstructionBundleSuccess {
  readonly meta?: CatalogFetchMeta;
}

export interface CatalogConstructionBundleFailure {
  readonly ok: false;
  readonly error?: string;
  readonly code?: string;
  readonly resolvedUri?: string | null;
}

export type CatalogConstructionBundleResult = CatalogConstructionBundleSuccess | CatalogConstructionBundleFailure;

function isAllowedHttpUrl(rawUrl: string): { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string } {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL' };
  }
  if (u.protocol === 'https:') return { ok: true, url: u };
  if (u.protocol === 'http:') {
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname);
    if (isLoopback) return { ok: true, url: u };
    return { ok: false, reason: 'Plaintext http:// catalogs are restricted strictly to loopback hosts' };
  }
  if (u.protocol === 'file:') return { ok: true, url: u };
  return { ok: false, reason: `Unsupported catalog protocol: ${u.protocol}` };
}

export function resolveConfiguredCatalogs({ env = process.env }: { readonly env?: NodeJS.ProcessEnv } = {}): ResolvedCatalogsConfig {
  const cfg = readSpiConfig({ env });
  const list: ResolvedCatalogEntry[] = [];

  if (env.HARNESS_SPI_CATALOG_DIR && String(env.HARNESS_SPI_CATALOG_DIR).trim()) {
    const dir = path.resolve(String(env.HARNESS_SPI_CATALOG_DIR).trim());
    list.push({
      id: 'env-local',
      source: `file://${path.join(dir, '.well-known', 'harness-spi.json')}`,
      localDir: dir,
      priority: 1000,
      verifyIntegrity: true,
    });
  }

  if (env.HARNESS_SPI_CATALOG_URL && String(env.HARNESS_SPI_CATALOG_URL).trim()) {
    list.push({
      id: 'env-http',
      source: String(env.HARNESS_SPI_CATALOG_URL).trim(),
      priority: 900,
      verifyIntegrity: env.HARNESS_SPI_SKIP_INTEGRITY !== '1',
    });
  }

  for (const c of cfg.catalogs || []) {
    if (!c || c.enabled === false || !c.source) continue;
    list.push({
      id: c.id || 'custom',
      source: c.source,
      localDir: c.source.startsWith('file://') ? path.dirname(path.dirname(fileURLToPath(c.source))) : null,
      priority: Number(c.priority ?? 100),
      authTokenEnv: c.authTokenEnv || null,
      verifyIntegrity: c.verifyIntegrity !== false,
      cacheTtlSeconds: Number(c.cacheTtlSeconds ?? 3600),
    });
  }

  if (list.length === 0) {
    // Always default to the authoritative remote registry URI (no silent local-checkout bypass!)
    list.push({
      id: 'official',
      source: DEFAULT_CATALOG_URL,
      priority: 100,
      verifyIntegrity: true,
      cacheTtlSeconds: 3600,
    });
  }

  list.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return { mode: cfg.catalogMode || 'http-with-cache', catalogs: list };
}

function cacheFileFor(catalogId: string, relPath: string, env: NodeJS.ProcessEnv): string {
  const clean = String(relPath || '')
    .replace(/^\/+/, '')
    .replace(/[^a-zA-Z0-9._@/-]/g, '_');
  return path.join(spiCacheDir(env), catalogId, clean);
}

function cacheMetaFor(catalogId: string, relPath: string, env: NodeJS.ProcessEnv): string {
  return `${cacheFileFor(catalogId, relPath, env)}.meta.json`;
}

interface RawFetchOk {
  readonly ok: true;
  readonly raw: string;
  readonly fromCache: boolean;
  readonly revalidated304?: boolean;
  readonly offlineFallback?: boolean;
  readonly warning?: string;
  readonly etag?: string | null;
  readonly source: string;
  readonly catalogId: string;
}

interface RawFetchErr {
  readonly ok: false;
  readonly status?: number;
  readonly code?: string;
  readonly error: string;
}

type RawFetchOutcome = RawFetchOk | RawFetchErr;

/**
 * Strongly-typed HTTP-first + local mirror + ETag/SHA-256 cached catalog client.
 * All contract, TCK, and versions lookups delegate strictly through `ContractUriResolver`.
 */
export class SpiCatalogClient {
  readonly mode: CatalogMode;
  readonly catalogs: readonly ResolvedCatalogEntry[];
  readonly uriResolver: ContractUriResolver;
  private readonly env: NodeJS.ProcessEnv;
  private readonly integrityCache = new Map<string, Record<string, string>>();

  constructor({
    env = process.env,
    uriResolver,
  }: { readonly env?: NodeJS.ProcessEnv; readonly uriResolver?: ContractUriResolver } = {}) {
    this.env = env;
    const resolved = resolveConfiguredCatalogs({ env });
    this.mode = resolved.mode;
    this.catalogs = resolved.catalogs;
    this.uriResolver = uriResolver ?? new ContractUriResolver({ env });
  }

  private baseOriginFromDiscoverySource(source: string): string {
    const u = new URL(source);
    return `${u.protocol}//${u.host}`;
  }

  private async loadIntegrityMap(catalog: ResolvedCatalogEntry): Promise<Record<string, string> | null> {
    if (this.integrityCache.has(catalog.id)) return this.integrityCache.get(catalog.id)!;
    const res = await this.fetchResourceRaw(catalog, '/v0.1/integrity.json', { skipIntegrityCheck: true });
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.raw) as { files?: Record<string, string> };
        if (parsed?.files && typeof parsed.files === 'object') {
          this.integrityCache.set(catalog.id, parsed.files);
          return parsed.files;
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  private async fetchResourceRaw(
    catalog: ResolvedCatalogEntry,
    relPath: string,
    {
      query = null,
      skipIntegrityCheck = false,
    }: { readonly query?: Record<string, string | number | null | undefined> | null; readonly skipIntegrityCheck?: boolean } = {},
  ): Promise<RawFetchOutcome> {
    const cleanRel = relPath.startsWith('/') ? relPath : `/${relPath}`;

    if (catalog.source.startsWith('file://')) {
      const rootDir = catalog.localDir || path.dirname(path.dirname(fileURLToPath(catalog.source)));
      const abs = path.resolve(rootDir, cleanRel.replace(/^\/+/, ''));
      if (!abs.startsWith(rootDir + path.sep) && abs !== rootDir) {
        return { ok: false, error: 'Path traversal rejected' };
      }
      if (!fs.existsSync(abs)) return { ok: false, status: 404, error: `Local catalog file not found: ${cleanRel}` };
      const raw = fs.readFileSync(abs, 'utf8');
      if (!skipIntegrityCheck && catalog.verifyIntegrity !== false && !query && cleanRel !== '/.well-known/harness-spi.json') {
        const map = await this.loadIntegrityMap(catalog);
        if (map && map[cleanRel] && sha256Hex(raw) !== map[cleanRel]) {
          return { ok: false, code: 'INTEGRITY_MISMATCH', error: `SHA-256 integrity mismatch for ${cleanRel}` };
        }
      }
      return { ok: true, raw, fromCache: false, source: 'local', catalogId: catalog.id };
    }

    const check = isAllowedHttpUrl(catalog.source);
    if (!check.ok) return { ok: false, error: check.reason };
    const origin = this.baseOriginFromDiscoverySource(catalog.source);
    const fullUrl = new URL(cleanRel, origin);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== null && v !== undefined && v !== '') fullUrl.searchParams.set(k, String(v));
      }
    }

    const canUseCache = !query && this.mode !== 'http-only';
    const cFile = canUseCache ? cacheFileFor(catalog.id, cleanRel, this.env) : null;
    const mFile = canUseCache ? cacheMetaFor(catalog.id, cleanRel, this.env) : null;
    const prevMeta = mFile ? readJsonSafe<{ etag?: string | null } | null>(mFile, null) : null;

    if (this.mode === 'local-only') {
      if (cFile && fs.existsSync(cFile)) {
        return { ok: true, raw: fs.readFileSync(cFile, 'utf8'), fromCache: true, source: 'cache', catalogId: catalog.id };
      }
      return { ok: false, error: 'Offline (local-only mode) and no cached copy available' };
    }

    const headers: Record<string, string> = { accept: 'application/json' };
    if (prevMeta?.etag && canUseCache) headers['if-none-match'] = prevMeta.etag;
    if (catalog.authTokenEnv && this.env[catalog.authTokenEnv]) {
      headers.authorization = `Bearer ${String(this.env[catalog.authTokenEnv]).trim()}`;
    }

    try {
      const resp = await fetch(fullUrl.toString(), { headers, signal: AbortSignal.timeout(5000) });
      if (resp.status === 304 && cFile && fs.existsSync(cFile)) {
        const cachedRaw = fs.readFileSync(cFile, 'utf8');
        return {
          ok: true,
          raw: cachedRaw,
          fromCache: true,
          revalidated304: true,
          etag: prevMeta?.etag || null,
          source: 'http-304',
          catalogId: catalog.id,
        };
      }
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: `HTTP ${resp.status} for ${fullUrl.toString()}` };
      }
      const raw = await resp.text();
      if (!skipIntegrityCheck && catalog.verifyIntegrity !== false && !query && cleanRel !== '/.well-known/harness-spi.json') {
        const map = await this.loadIntegrityMap(catalog);
        if (map && map[cleanRel]) {
          const actual = sha256Hex(raw);
          if (actual !== map[cleanRel]) {
            return {
              ok: false,
              code: 'INTEGRITY_MISMATCH',
              error: `SHA-256 integrity mismatch for ${cleanRel} (expected ${map[cleanRel]}, got ${actual})`,
            };
          }
        }
      }
      if (cFile && mFile) {
        ensurePrivateDir(path.dirname(cFile));
        fs.writeFileSync(cFile, raw, { encoding: 'utf8', mode: 0o600 });
        writeJsonAtomic(mFile, {
          etag: resp.headers.get('etag') || null,
          sha256: sha256Hex(raw),
          fetchedAt: new Date().toISOString(),
          url: fullUrl.toString(),
        });
      }
      return { ok: true, raw, fromCache: false, etag: resp.headers.get('etag') || null, source: 'http', catalogId: catalog.id };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (cFile && fs.existsSync(cFile)) {
        return {
          ok: true,
          raw: fs.readFileSync(cFile, 'utf8'),
          fromCache: true,
          offlineFallback: true,
          warning: msg,
          source: 'cache',
          catalogId: catalog.id,
        };
      }
      return { ok: false, error: `Catalog fetch failed (${fullUrl.toString()}): ${msg}` };
    }
  }

  async fetchJsonAcrossCatalogs<T = Record<string, unknown>>(
    relPath: string,
    opts: { readonly query?: Record<string, string | number | null | undefined> | null; readonly skipIntegrityCheck?: boolean } = {},
  ): Promise<CatalogFetchResult<T>> {
    const errors: CatalogFetchErrorItem[] = [];
    for (const cat of this.catalogs) {
      const res = await this.fetchResourceRaw(cat, relPath, opts);
      if (res.ok) {
        try {
          return {
            ok: true,
            data: JSON.parse(res.raw) as T,
            meta: {
              catalogId: cat.id,
              source: res.source,
              fromCache: res.fromCache,
              revalidated304: Boolean(res.revalidated304),
              offlineFallback: Boolean(res.offlineFallback),
            },
          };
        } catch (err) {
          errors.push({ catalogId: cat.id, error: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}` });
          continue;
        }
      }
      if (res.code === 'INTEGRITY_MISMATCH') {
        return { ok: false, code: 'INTEGRITY_MISMATCH', error: res.error, catalogId: cat.id };
      }
      errors.push({ catalogId: cat.id, error: res.error });
    }
    return { ok: false, error: errors[0]?.error || `Resource not found: ${relPath}`, errors };
  }

  async discoverCatalogs(): Promise<CatalogDiscoverResult> {
    const discovered: DiscoveredCatalogInfo[] = [];
    const contractsById = new Map<string, CatalogContractSummary>();
    const baseObjectsById = new Map<string, CatalogBaseObjectSummary>();
    const patternsById = new Map<string, CatalogPatternSummary>();

    for (const cat of this.catalogs) {
      const wk = await this.fetchResourceRaw(cat, '/.well-known/harness-spi.json', { skipIntegrityCheck: true });
      if (!wk.ok) {
        discovered.push({ id: cat.id, source: cat.source, ok: false, error: wk.error });
        continue;
      }
      const manifest = JSON.parse(wk.raw) as {
        catalogVersion?: string;
        spiVersion?: string;
        integrity?: { manifestSha256?: string };
        capabilities?: Record<string, unknown>;
        endpoints?: { contracts?: string; baseObjects?: string; patterns?: string };
      };
      const contractsRes = await this.fetchResourceRaw(cat, manifest.endpoints?.contracts || '/v0.1/contracts/index.json');
      const baseRes = await this.fetchResourceRaw(cat, manifest.endpoints?.baseObjects || '/v0.1/base-objects/index.json');
      const patRes = await this.fetchResourceRaw(cat, manifest.endpoints?.patterns || '/v0.1/patterns/index.json');

      const contracts = (contractsRes.ok ? (JSON.parse(contractsRes.raw) as { items?: Array<{ id: string; [k: string]: unknown }> }).items : []) || [];
      const baseObjects = (baseRes.ok ? (JSON.parse(baseRes.raw) as { items?: Array<{ id: string; [k: string]: unknown }> }).items : []) || [];
      const patterns = (patRes.ok ? (JSON.parse(patRes.raw) as { items?: Array<{ id: string; [k: string]: unknown }> }).items : []) || [];

      for (const c of contracts) if (!contractsById.has(c.id)) contractsById.set(c.id, { ...c, catalogId: cat.id });
      for (const b of baseObjects) if (!baseObjectsById.has(b.id)) baseObjectsById.set(b.id, { ...b, catalogId: cat.id });
      for (const p of patterns) if (!patternsById.has(p.id)) patternsById.set(p.id, { ...p, catalogId: cat.id });

      discovered.push({
        id: cat.id,
        source: cat.source,
        ok: true,
        transport: wk.source,
        fromCache: wk.fromCache,
        catalogVersion: manifest.catalogVersion,
        spiVersion: manifest.spiVersion,
        integritySha256: manifest.integrity?.manifestSha256 || null,
        capabilities: manifest.capabilities || {},
        counts: { contracts: contracts.length, baseObjects: baseObjects.length, patterns: patterns.length },
      });
    }

    return {
      ok: discovered.some((d) => Boolean(d.ok)),
      mode: this.mode,
      catalogs: discovered,
      contracts: [...contractsById.values()],
      baseObjects: [...baseObjectsById.values()],
      patterns: [...patternsById.values()],
    };
  }

  async searchFramework(params: SearchQueryParams = {}): Promise<CatalogSearchResult> {
    const primary = this.catalogs[0];
    if (primary && !primary.source.startsWith('file://') && this.mode !== 'local-only') {
      const httpSearch = await this.fetchResourceRaw(primary, '/v0.1/search', {
        query: {
          q: params.q || '',
          kind: params.kind,
          cardinality: params.cardinality,
          transport: params.transport,
          lang: params.lang,
          feature: params.feature,
          tag: params.tag,
          maxTokens: params.maxTokens,
          limit: params.limit,
        },
        skipIntegrityCheck: true,
      });
      if (httpSearch.ok) {
        return { ...(JSON.parse(httpSearch.raw) as SearchCatalogResult), source: 'http-search', catalogId: primary.id };
      }
    }

    const idxRes = await this.fetchJsonAcrossCatalogs<SearchIndex>('/v0.1/search-index.json');
    if (!idxRes.ok) return { ok: false, error: idxRes.error, results: [] };
    const out = searchCatalogIndex(idxRes.data, params);
    return { ...out, source: idxRes.meta.fromCache ? 'cache-bm25' : 'local-bm25', catalogId: idxRes.meta.catalogId };
  }

  async getContractVersions(contractId: string, { cwd = process.cwd() }: { readonly cwd?: string } = {}): Promise<FetchVersionsResult> {
    return this.uriResolver.fetchVersions(contractId, { env: this.env, cwd });
  }

  async getContract(
    id: string,
    {
      version = null,
      range = null,
      fields = null,
      cwd = process.cwd(),
    }: { readonly version?: string | null; readonly range?: string | null; readonly fields?: string | null; readonly cwd?: string } = {},
  ): Promise<FetchContractResult> {
    return this.uriResolver.fetchContract(id, { version, range, fields, env: this.env, cwd });
  }

  async listIndexSection(section: string): Promise<CatalogIndexSectionResult> {
    const res = await this.fetchJsonAcrossCatalogs<Record<string, unknown>>(`/v0.1/${section}/index.json`);
    if (!res.ok) return res;
    return { ok: true, ...res.data, meta: res.meta };
  }

  async getSchema(id: string): Promise<CatalogSchemaResult> {
    const clean = String(id || '').replace(/\.schema\.json$/, '');
    const res = await this.fetchJsonAcrossCatalogs<Record<string, unknown>>(`/v0.1/schemas/${clean}.schema.json`);
    if (!res.ok) return res;
    return { ok: true, id: clean, schema: res.data, meta: res.meta };
  }

  async getPattern(id: string): Promise<CatalogPatternResult> {
    const clean = String(id || '').replace(/\.json$/, '');
    const res = await this.fetchJsonAcrossCatalogs<Record<string, unknown>>(`/v0.1/patterns/${clean}.json`);
    if (!res.ok) return res;
    return { ok: true, id: clean, pattern: res.data, meta: res.meta };
  }

  async getTemplate(id: string): Promise<CatalogTemplateResult> {
    const clean = String(id || '').replace(/\.json$/, '');
    const res = await this.fetchJsonAcrossCatalogs<Record<string, unknown>>(`/v0.1/templates/${clean}.json`);
    if (!res.ok) return res;
    return { ok: true, id: clean, template: res.data, meta: res.meta };
  }

  async getBaseObject(
    id: string,
    { lang = null, fields = null }: { readonly lang?: string | null; readonly fields?: string | null } = {},
  ): Promise<CatalogBaseObjectResult> {
    const primary = this.catalogs[0];
    if ((lang || fields) && primary && !primary.source.startsWith('file://') && this.mode !== 'local-only') {
      const res = await this.fetchResourceRaw(primary, `/v0.1/base-objects/${id}.json`, {
        query: { lang, fields },
        skipIntegrityCheck: true,
      });
      if (res.ok) {
        return {
          ok: true,
          baseObject: JSON.parse(res.raw) as BaseObjectArtifact,
          meta: { catalogId: primary.id, source: 'http-projected', fromCache: res.fromCache },
        };
      }
    }
    const res = await this.fetchJsonAcrossCatalogs<BaseObjectArtifact>(`/v0.1/base-objects/${id}.json`);
    if (!res.ok) return res;
    let obj: BaseObjectArtifact | Record<string, unknown> = res.data;
    if (lang) obj = filterBaseObjectLang(obj as BaseObjectArtifact, lang);
    if (fields) obj = projectFields(obj, fields);
    return { ok: true, baseObject: obj, meta: res.meta };
  }

  async getTckSuite(
    contractId: string,
    { version = null, cwd = process.cwd() }: { readonly version?: string | null; readonly cwd?: string } = {},
  ): Promise<FetchTckResult> {
    return this.uriResolver.fetchTck(contractId, { version, env: this.env, cwd });
  }

  async getConstructionBundle({
    contractId,
    version = null,
    role = 'provider',
    lang = 'esm',
    transport = 'exec',
    cwd = process.cwd(),
  }: {
    readonly contractId: string;
    readonly version?: string | null;
    readonly role?: string;
    readonly lang?: string;
    readonly transport?: string;
    readonly cwd?: string;
  }): Promise<CatalogConstructionBundleResult> {
    const resolution = this.uriResolver.resolve(contractId, { version, env: this.env, cwd });
    if (!resolution.ok) return { ok: false, error: resolution.error, code: resolution.code };

    const cRes = await this.uriResolver.fetchContract(contractId, { version, env: this.env, cwd });
    if (!cRes.ok || !cRes.contract) {
      return { ok: false, error: cRes.error || 'Failed to fetch contract', code: cRes.code, resolvedUri: cRes.resolvedUri };
    }
    const resolvedChannel = cRes.contract.id || resolution.contractId || contractId;
    const resolvedVersion = version || resolution.requestedVersion || cRes.contract.version || null;
    const tckRes = await this.uriResolver.fetchTck(contractId, { version: resolvedVersion, env: this.env, cwd });

    const primary = this.catalogs[0];
    if (
      resolution.locationKind === 'remote-registry' &&
      primary &&
      !primary.source.startsWith('file://') &&
      this.mode !== 'local-only'
    ) {
      const res = await this.fetchResourceRaw(primary, '/v0.1/bundle', {
        query: { contract: resolvedChannel, version: resolvedVersion, role, lang, transport },
        skipIntegrityCheck: true,
      });
      if (res.ok) {
        const parsed = JSON.parse(res.raw) as ConstructionBundleResult;
        if (!parsed.ok) return parsed;
        return {
          ...parsed,
          meta: { catalogId: primary.id, source: 'http-bundle', resolvedContractUri: cRes.meta?.resolvedUri },
        };
      }
    }

    const cache = new Map<string, unknown>();
    cache.set(`/v0.1/contracts/${resolvedChannel}.json`, cRes.contract);
    if (tckRes.ok && tckRes.suite) cache.set(`/v0.1/tck/${resolvedChannel}.tck.json`, tckRes.suite);

    const pathsToLoad = [
      `/v0.1/templates/${role}.json`,
      '/v0.1/templates/provider.json',
      '/v0.1/schemas/capabilities.schema.json',
      '/v0.1/schemas/provider-descriptor.schema.json',
      '/v0.1/schemas/wire-envelope.schema.json',
      '/v0.1/base-objects/spi-container-lite.json',
      '/v0.1/base-objects/spi-container-full.json',
      '/v0.1/base-objects/singleton-consumer.json',
      '/v0.1/base-objects/singleton-provider.json',
      '/v0.1/base-objects/collection-extension.json',
      '/v0.1/base-objects/pipeline-middleware.json',
      '/v0.1/base-objects/event-pubsub.json',
      '/v0.1/base-objects/wire-codec.json',
    ];
    for (const p of pathsToLoad) {
      const r = await this.fetchJsonAcrossCatalogs(p);
      if (r.ok) cache.set(p, r.data);
    }
    const bundle = buildConstructionBundle((p) => cache.get(p) || null, { contractId: resolvedChannel, role, lang, transport });
    if (!bundle.ok) return bundle;
    return {
      ...bundle,
      meta: {
        source: cRes.meta?.source === 'file' ? 'uri-local-bundle' : 'uri-remote-bundle',
        resolvedContractUri: cRes.meta?.resolvedUri,
        resolvedVersion,
      },
    };
  }
}

export function createCatalogClient(opts: { readonly env?: NodeJS.ProcessEnv; readonly uriResolver?: ContractUriResolver } = {}): SpiCatalogClient {
  return new SpiCatalogClient(opts);
}
