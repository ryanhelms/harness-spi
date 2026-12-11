// Thin HTTP-first + Local Mirror + Multi-Catalog client with ETag revalidation, SHA-256 verification, and offline BM25 fallback.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSpiConfig } from './container.mjs';
import {
  DEFAULT_CATALOG_URL,
  contractSlug,
  ensurePrivateDir,
  readJsonSafe,
  sha256Hex,
  spiCacheDir,
  writeJsonAtomic,
} from './paths.mjs';
import { maxSatisfying, parseContractRef } from './semver.mjs';
import {
  buildConstructionBundle,
  filterBaseObjectLang,
  projectFields,
  searchCatalogIndex,
} from './search-engine.mjs';

const REPO_DIST_CATALOG = path.resolve(fileURLToPath(new URL('../dist/catalog', import.meta.url)));

function isAllowedHttpUrl(rawUrl) {
  let u;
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

export function resolveConfiguredCatalogs({ env = process.env } = {}) {
  const cfg = readSpiConfig({ env });
  const list = [];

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
      verifyIntegrity: env.HARNESS_SPI_SKIP_INTEGRITY === '1' ? false : true,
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
    // Dev/local fallback: if dist-catalog exists beside this repo checkout, allow local-first when no remote configured
    if (fs.existsSync(path.join(REPO_DIST_CATALOG, '.well-known', 'harness-spi.json'))) {
      list.push({
        id: 'local-checkout',
        source: `file://${path.join(REPO_DIST_CATALOG, '.well-known', 'harness-spi.json')}`,
        localDir: REPO_DIST_CATALOG,
        priority: 100,
        verifyIntegrity: true,
      });
    } else {
      list.push({
        id: 'official',
        source: DEFAULT_CATALOG_URL,
        priority: 100,
        verifyIntegrity: true,
        cacheTtlSeconds: 3600,
      });
    }
  }

  list.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return { mode: cfg.catalogMode || 'http-with-cache', catalogs: list };
}

function cacheFileFor(catalogId, relPath, env) {
  const clean = String(relPath || '').replace(/^\/+/, '').replace(/[^a-zA-Z0-9._@/-]/g, '_');
  return path.join(spiCacheDir(env), catalogId, clean);
}

function cacheMetaFor(catalogId, relPath, env) {
  return `${cacheFileFor(catalogId, relPath, env)}.meta.json`;
}

export function createCatalogClient({ env = process.env } = {}) {
  const { mode, catalogs } = resolveConfiguredCatalogs({ env });
  const integrityCache = new Map();

  function baseOriginFromDiscoverySource(source) {
    const u = new URL(source);
    return `${u.protocol}//${u.host}`;
  }

  async function loadIntegrityMap(catalog) {
    if (integrityCache.has(catalog.id)) return integrityCache.get(catalog.id);
    const res = await fetchResourceRaw(catalog, '/v0.1/integrity.json', { skipIntegrityCheck: true });
    if (res.ok) {
      try {
        const parsed = JSON.parse(res.raw);
        if (parsed?.files && typeof parsed.files === 'object') {
          integrityCache.set(catalog.id, parsed.files);
          return parsed.files;
        }
      } catch {
        // ignore
      }
    }
    return null;
  }

  async function fetchResourceRaw(catalog, relPath, { query = null, skipIntegrityCheck = false } = {}) {
    const cleanRel = relPath.startsWith('/') ? relPath : `/${relPath}`;

    // Local file:// catalog mirror
    if (catalog.source.startsWith('file://')) {
      const rootDir = catalog.localDir || path.dirname(path.dirname(fileURLToPath(catalog.source)));
      const abs = path.resolve(rootDir, cleanRel.replace(/^\/+/, ''));
      if (!abs.startsWith(rootDir + path.sep) && abs !== rootDir) {
        return { ok: false, error: 'Path traversal rejected' };
      }
      if (!fs.existsSync(abs)) return { ok: false, status: 404, error: `Local catalog file not found: ${cleanRel}` };
      const raw = fs.readFileSync(abs, 'utf8');
      if (!skipIntegrityCheck && catalog.verifyIntegrity !== false && !query && cleanRel !== '/.well-known/harness-spi.json') {
        const map = await loadIntegrityMap(catalog);
        if (map && map[cleanRel] && sha256Hex(raw) !== map[cleanRel]) {
          return { ok: false, code: 'INTEGRITY_MISMATCH', error: `SHA-256 integrity mismatch for ${cleanRel}` };
        }
      }
      return { ok: true, raw, fromCache: false, source: 'local', catalogId: catalog.id };
    }

    // HTTP/HTTPS catalog
    const check = isAllowedHttpUrl(catalog.source);
    if (!check.ok) return { ok: false, error: check.reason };
    const origin = baseOriginFromDiscoverySource(catalog.source);
    const fullUrl = new URL(cleanRel, origin);
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== null && v !== undefined && v !== '') fullUrl.searchParams.set(k, String(v));
      }
    }

    const canUseCache = !query && mode !== 'http-only';
    const cFile = canUseCache ? cacheFileFor(catalog.id, cleanRel, env) : null;
    const mFile = canUseCache ? cacheMetaFor(catalog.id, cleanRel, env) : null;
    const prevMeta = mFile ? readJsonSafe(mFile, null) : null;

    if (mode === 'local-only') {
      if (cFile && fs.existsSync(cFile)) {
        return { ok: true, raw: fs.readFileSync(cFile, 'utf8'), fromCache: true, source: 'cache', catalogId: catalog.id };
      }
      return { ok: false, error: 'Offline (local-only mode) and no cached copy available' };
    }

    const headers = { accept: 'application/json' };
    if (prevMeta?.etag && canUseCache) headers['if-none-match'] = prevMeta.etag;
    if (catalog.authTokenEnv && env[catalog.authTokenEnv]) {
      headers.authorization = `Bearer ${String(env[catalog.authTokenEnv]).trim()}`;
    }

    try {
      const resp = await fetch(fullUrl.toString(), { headers, signal: AbortSignal.timeout(5000) });
      if (resp.status === 304 && cFile && fs.existsSync(cFile)) {
        const cachedRaw = fs.readFileSync(cFile, 'utf8');
        return { ok: true, raw: cachedRaw, fromCache: true, revalidated304: true, etag: prevMeta?.etag || null, source: 'http-304', catalogId: catalog.id };
      }
      if (!resp.ok) {
        return { ok: false, status: resp.status, error: `HTTP ${resp.status} for ${fullUrl.toString()}` };
      }
      const raw = await resp.text();
      // Verify SHA-256 against /v0.1/integrity.json for canonical static resources
      if (!skipIntegrityCheck && catalog.verifyIntegrity !== false && !query && cleanRel !== '/.well-known/harness-spi.json') {
        const map = await loadIntegrityMap(catalog);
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
      if (cFile && fs.existsSync(cFile)) {
        return {
          ok: true,
          raw: fs.readFileSync(cFile, 'utf8'),
          fromCache: true,
          offlineFallback: true,
          warning: err.message,
          source: 'cache',
          catalogId: catalog.id,
        };
      }
      return { ok: false, error: `Catalog fetch failed (${fullUrl.toString()}): ${err.message}` };
    }
  }

  async function fetchJsonAcrossCatalogs(relPath, opts = {}) {
    const errors = [];
    for (const cat of catalogs) {
      const res = await fetchResourceRaw(cat, relPath, opts);
      if (res.ok) {
        try {
          return { ok: true, data: JSON.parse(res.raw), meta: { catalogId: cat.id, source: res.source, fromCache: res.fromCache, revalidated304: Boolean(res.revalidated304), offlineFallback: Boolean(res.offlineFallback) } };
        } catch (err) {
          errors.push({ catalogId: cat.id, error: `Invalid JSON: ${err.message}` });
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

  async function discoverCatalogs() {
    const discovered = [];
    const contractsById = new Map();
    const baseObjectsById = new Map();
    const patternsById = new Map();

    for (const cat of catalogs) {
      const wk = await fetchResourceRaw(cat, '/.well-known/harness-spi.json', { skipIntegrityCheck: true });
      if (!wk.ok) {
        discovered.push({ id: cat.id, source: cat.source, ok: false, error: wk.error });
        continue;
      }
      const manifest = JSON.parse(wk.raw);
      const contractsRes = await fetchResourceRaw(cat, manifest.endpoints?.contracts || '/v0.1/contracts/index.json');
      const baseRes = await fetchResourceRaw(cat, manifest.endpoints?.baseObjects || '/v0.1/base-objects/index.json');
      const patRes = await fetchResourceRaw(cat, manifest.endpoints?.patterns || '/v0.1/patterns/index.json');

      const contracts = contractsRes.ok ? JSON.parse(contractsRes.raw).items || [] : [];
      const baseObjects = baseRes.ok ? JSON.parse(baseRes.raw).items || [] : [];
      const patterns = patRes.ok ? JSON.parse(patRes.raw).items || [] : [];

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
      ok: discovered.some((d) => d.ok),
      mode,
      catalogs: discovered,
      contracts: [...contractsById.values()],
      baseObjects: [...baseObjectsById.values()],
      patterns: [...patternsById.values()],
    };
  }

  async function searchFramework(params = {}) {
    // Prefer server-side /v0.1/search for HTTP catalogs; automatically fall back to client-side BM25 over cached/local search-index.json!
    const primary = catalogs[0];
    if (primary && !primary.source.startsWith('file://') && mode !== 'local-only') {
      const httpSearch = await fetchResourceRaw(primary, '/v0.1/search', {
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
        return { ...JSON.parse(httpSearch.raw), source: 'http-search', catalogId: primary.id };
      }
    }

    // Offline / local mirror BM25 search using identical algorithm
    const idxRes = await fetchJsonAcrossCatalogs('/v0.1/search-index.json');
    if (!idxRes.ok) return idxRes;
    const out = searchCatalogIndex(idxRes.data, params);
    return { ...out, source: idxRes.meta.fromCache ? 'cache-bm25' : 'local-bm25', catalogId: idxRes.meta.catalogId };
  }

  async function getContractVersions(contractId) {
    const parsed = parseContractRef(contractId);
    const channel = parsed ? parsed.contract : contractId;
    const slug = contractSlug(channel);
    const res = await fetchJsonAcrossCatalogs(`/v0.1/contracts/${slug}/versions.json`);
    if (!res.ok) return res;
    return { ok: true, ...res.data, meta: res.meta };
  }

  async function getContract(id, { version = null, range = null, fields = null } = {}) {
    const ref = parseContractRef(id);
    const channel = ref ? ref.contract : id;
    const slug = contractSlug(channel);
    let targetVersion = version || ref?.contractVersion || null;
    const targetRange = range || (!targetVersion ? ref?.contractRange : null) || null;

    if (!targetVersion && targetRange) {
      const vers = await getContractVersions(channel);
      if (vers.ok && Array.isArray(vers.versions)) {
        const list = vers.versions.map((v) => (typeof v === 'string' ? v : v.version)).filter(Boolean);
        targetVersion = maxSatisfying(list, targetRange);
        if (!targetVersion) {
          return {
            ok: false,
            error: `No published revision of "${channel}" satisfies SemVer range "${targetRange}" (available: ${list.join(', ') || 'none'})`,
          };
        }
      }
    }

    const relPath = targetVersion
      ? `/v0.1/contracts/${slug}/${targetVersion}/contract.json`
      : `/v0.1/contracts/${slug}.json`;
    const primary = catalogs[0];
    if (fields && primary && !primary.source.startsWith('file://') && mode !== 'local-only') {
      const res = await fetchResourceRaw(primary, relPath, {
        query: { fields },
        skipIntegrityCheck: true,
      });
      if (res.ok) {
        return {
          ok: true,
          contract: JSON.parse(res.raw),
          meta: { catalogId: primary.id, source: 'http-projected', url: relPath, resolvedVersion: targetVersion },
        };
      }
    }
    const res = await fetchJsonAcrossCatalogs(relPath);
    if (!res.ok) return res;
    return {
      ok: true,
      contract: fields ? projectFields(res.data, fields) : res.data,
      meta: { ...res.meta, url: relPath, resolvedVersion: targetVersion || res.data?.version || null },
    };
  }

  async function getBaseObject(id, { lang = null, fields = null } = {}) {
    const primary = catalogs[0];
    if ((lang || fields) && primary && !primary.source.startsWith('file://') && mode !== 'local-only') {
      const res = await fetchResourceRaw(primary, `/v0.1/base-objects/${id}.json`, {
        query: { lang, fields },
        skipIntegrityCheck: true,
      });
      if (res.ok) return { ok: true, baseObject: JSON.parse(res.raw), meta: { catalogId: primary.id, source: 'http-projected' } };
    }
    const res = await fetchJsonAcrossCatalogs(`/v0.1/base-objects/${id}.json`);
    if (!res.ok) return res;
    let obj = res.data;
    if (lang) obj = filterBaseObjectLang(obj, lang);
    if (fields) obj = projectFields(obj, fields);
    return { ok: true, baseObject: obj, meta: res.meta };
  }

  async function getTckSuite(contractId, { version = null } = {}) {
    const ref = parseContractRef(contractId);
    const channel = ref ? ref.contract : contractId;
    const slug = contractSlug(channel);
    const targetVersion = version || ref?.contractVersion || null;

    if (targetVersion) {
      const pinnedPath = `/v0.1/contracts/${slug}/${targetVersion}/tck.json`;
      const pinned = await fetchJsonAcrossCatalogs(pinnedPath);
      if (pinned.ok) {
        return {
          ok: true,
          suite: pinned.data,
          meta: { ...pinned.meta, url: pinnedPath, pinnedVersion: targetVersion, fallbackFloating: false },
        };
      }
    }

    const floatingPath = `/v0.1/tck/${slug}.tck.json`;
    const res = await fetchJsonAcrossCatalogs(floatingPath);
    if (!res.ok) return res;
    return {
      ok: true,
      suite: res.data,
      meta: { ...res.meta, url: floatingPath, pinnedVersion: null, fallbackFloating: Boolean(targetVersion) },
    };
  }

  async function getConstructionBundle({ contractId, version = null, role = 'provider', lang = 'esm', transport = 'exec' }) {
    const ref = parseContractRef(contractId);
    const channel = ref ? ref.contract : contractId;
    const slug = contractSlug(channel);
    const targetVersion = version || ref?.contractVersion || null;

    const primary = catalogs[0];
    if (primary && !primary.source.startsWith('file://') && mode !== 'local-only') {
      const res = await fetchResourceRaw(primary, '/v0.1/bundle', {
        query: { contract: channel, version: targetVersion, role, lang, transport },
        skipIntegrityCheck: true,
      });
      if (res.ok) return { ...JSON.parse(res.raw), meta: { catalogId: primary.id, source: 'http-bundle' } };
    }

    // Local / cached fallback assembling the exact same bundle
    const cache = new Map();
    const contractPath = targetVersion
      ? `/v0.1/contracts/${slug}/${targetVersion}/contract.json`
      : `/v0.1/contracts/${slug}.json`;
    const tckPath = targetVersion
      ? `/v0.1/contracts/${slug}/${targetVersion}/tck.json`
      : `/v0.1/tck/${slug}.tck.json`;
    const pathsToLoad = [
      contractPath,
      `/v0.1/contracts/${slug}.json`,
      tckPath,
      `/v0.1/tck/${slug}.tck.json`,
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
      const r = await fetchJsonAcrossCatalogs(p);
      if (r.ok) cache.set(p, r.data);
    }
    if (targetVersion && cache.has(contractPath)) {
      cache.set(`/v0.1/contracts/${channel}.json`, cache.get(contractPath));
    } else if (cache.has(`/v0.1/contracts/${slug}.json`)) {
      cache.set(`/v0.1/contracts/${channel}.json`, cache.get(`/v0.1/contracts/${slug}.json`));
    }
    if (targetVersion && cache.has(tckPath)) {
      cache.set(`/v0.1/tck/${channel}.tck.json`, cache.get(tckPath));
    } else if (cache.has(`/v0.1/tck/${slug}.tck.json`)) {
      cache.set(`/v0.1/tck/${channel}.tck.json`, cache.get(`/v0.1/tck/${slug}.tck.json`));
    }
    const bundle = buildConstructionBundle((p) => cache.get(p) || null, { contractId: channel, role, lang, transport });
    return { ...bundle, meta: { source: 'local-bundle', resolvedVersion: targetVersion || bundle.contract?.version || null } };
  }

  return {
    catalogs,
    mode,
    discoverCatalogs,
    searchFramework,
    getContract,
    getContractVersions,
    getBaseObject,
    getTckSuite,
    getConstructionBundle,
    fetchJsonAcrossCatalogs,
  };
}
