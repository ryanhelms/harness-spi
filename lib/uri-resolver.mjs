// Authoritative Contract URI Resolver & Fetcher for Harness SPI.
// Enforces that EVERY contract, TCK, and versions retrieval resolves its canonical URI first
// and fetches directly from that authoritative local (file://, local/*) or remote (https://, domain/.well-known, registry) location.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_CATALOG_URL,
  SPI_VERSION,
  classifyContractNamespace,
  contractSlug,
  ensurePrivateDir,
  isValidContractId,
  readJsonSafe,
  sha256Hex,
  spiCacheDir,
  spiConfigPath,
  spiLocalContractsDir,
  writeJsonAtomic,
} from './paths.mjs';
import {
  compareSemver,
  contractVersionMatchesChannel,
  isValidSemver,
  maxSatisfying,
  parseContractRef,
} from './semver.mjs';

function isAllowedRemoteUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return { ok: false, reason: `Invalid URL: "${rawUrl}"` };
  }
  if (u.protocol === 'https:') return { ok: true, url: u };
  if (u.protocol === 'http:') {
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname);
    if (isLoopback) return { ok: true, url: u };
    return { ok: false, reason: `Plaintext http:// contract URIs are restricted strictly to loopback hosts (got "${u.hostname}")` };
  }
  return { ok: false, reason: `Unsupported remote URI protocol: "${u.protocol}"` };
}

function readRawSpiConfig(env = process.env) {
  return readJsonSafe(spiConfigPath(env), {}) || {};
}

function parseDomainMapEnv(env = process.env) {
  if (!env.HARNESS_SPI_DOMAIN_MAP) return {};
  try {
    const parsed = JSON.parse(env.HARNESS_SPI_DOMAIN_MAP);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function resolvePrimaryRegistrySource(env = process.env) {
  const cfg = readRawSpiConfig(env);
  if (env.HARNESS_SPI_CATALOG_DIR && String(env.HARNESS_SPI_CATALOG_DIR).trim()) {
    const dir = path.resolve(String(env.HARNESS_SPI_CATALOG_DIR).trim());
    return {
      id: 'env-local',
      locationKind: 'local-mirror',
      scheme: 'file',
      source: pathToFileURL(path.join(dir, '.well-known', 'harness-spi.json')).toString(),
      localDir: dir,
      verifyIntegrity: true,
    };
  }
  if (env.HARNESS_SPI_CATALOG_URL && String(env.HARNESS_SPI_CATALOG_URL).trim()) {
    const src = String(env.HARNESS_SPI_CATALOG_URL).trim();
    const u = new URL(src);
    return {
      id: 'env-http',
      locationKind: u.protocol === 'file:' ? 'local-mirror' : 'remote-registry',
      scheme: u.protocol.replace(':', ''),
      source: src,
      localDir: u.protocol === 'file:' ? path.dirname(path.dirname(fileURLToPath(src))) : null,
      verifyIntegrity: env.HARNESS_SPI_SKIP_INTEGRITY === '1' ? false : true,
    };
  }
  const enabledCatalogs = (Array.isArray(cfg.catalogs) ? cfg.catalogs : [])
    .filter((c) => c && c.enabled !== false && c.source && !Array.isArray(c.domains))
    .sort((a, b) => Number(b.priority ?? 100) - Number(a.priority ?? 100));
  if (enabledCatalogs.length > 0) {
    const top = enabledCatalogs[0];
    const u = new URL(top.source);
    return {
      id: top.id || 'custom',
      locationKind: u.protocol === 'file:' ? 'local-mirror' : 'remote-registry',
      scheme: u.protocol.replace(':', ''),
      source: top.source,
      localDir: u.protocol === 'file:' ? path.dirname(path.dirname(fileURLToPath(top.source))) : null,
      authTokenEnv: top.authTokenEnv || null,
      verifyIntegrity: top.verifyIntegrity !== false,
    };
  }
  return {
    id: 'official',
    locationKind: 'remote-registry',
    scheme: 'https',
    source: DEFAULT_CATALOG_URL,
    localDir: null,
    verifyIntegrity: true,
  };
}

function resolveDomainOverride(domain, env = process.env) {
  const envMap = parseDomainMapEnv(env);
  if (envMap[domain]) return { source: String(envMap[domain]), authTokenEnv: null, verifyIntegrity: true };

  const cfg = readRawSpiConfig(env);
  if (cfg.domainResolvers && typeof cfg.domainResolvers === 'object' && cfg.domainResolvers[domain]) {
    const entry = cfg.domainResolvers[domain];
    if (typeof entry === 'string') return { source: entry, authTokenEnv: null, verifyIntegrity: true };
    if (entry && typeof entry === 'object' && entry.source) {
      return { source: entry.source, authTokenEnv: entry.authTokenEnv || null, verifyIntegrity: entry.verifyIntegrity !== false };
    }
  }
  for (const c of cfg.catalogs || []) {
    if (!c || c.enabled === false || !c.source) continue;
    if (Array.isArray(c.domains) && c.domains.includes(domain)) {
      return { source: c.source, authTokenEnv: c.authTokenEnv || null, verifyIntegrity: c.verifyIntegrity !== false };
    }
  }
  return null;
}

function normalizeOriginOrWellKnown(source) {
  if (source.startsWith('file://')) {
    const p = fileURLToPath(source);
    const rootDir = p.endsWith('harness-spi.json') ? path.dirname(path.dirname(p)) : p;
    return {
      scheme: 'file',
      localDir: rootDir,
      wellKnownUri: pathToFileURL(path.join(rootDir, '.well-known', 'harness-spi.json')).toString(),
      origin: null,
    };
  }
  const u = new URL(source);
  const origin = `${u.protocol}//${u.host}`;
  const wellKnownUri = u.pathname.endsWith('harness-spi.json') ? u.toString() : `${origin}/.well-known/harness-spi.json`;
  return { scheme: u.protocol.replace(':', ''), localDir: null, wellKnownUri, origin };
}

function resolveLocalContractPaths(slug, version, { env = process.env, cwd = process.cwd() } = {}) {
  const roots = [
    path.join(path.resolve(cwd), '.harness-spi', 'contracts', slug),
    path.join(spiLocalContractsDir(env), slug),
  ];
  let chosenRoot = roots.find((r) => fs.existsSync(r)) || roots[1];
  const contractFile = version
    ? path.join(chosenRoot, version, 'contract.json')
    : path.join(chosenRoot, 'contract.json');
  const fallbackFlatContract = path.join(chosenRoot, 'contract.json');
  const tckFile = version
    ? path.join(chosenRoot, version, 'tck.json')
    : path.join(chosenRoot, 'tck.json');
  const versionsFile = path.join(chosenRoot, 'versions.json');

  return {
    rootDir: chosenRoot,
    searchRoots: roots,
    contractFile: fs.existsSync(contractFile) ? contractFile : version ? contractFile : fallbackFlatContract,
    tckFile: fs.existsSync(tckFile) ? tckFile : path.join(chosenRoot, 'tck.json'),
    versionsFile,
  };
}

// Pure deterministic resolution: maps ANY contract ref or URI to its authoritative local/remote location.
export function resolveContractUri(refOrUri, { version = null, range = null, env = process.env, cwd = process.cwd() } = {}) {
  const raw = String(refOrUri || '').trim();
  if (!raw) {
    return { ok: false, error: 'Missing contract ID or URI' };
  }

  // 1. Direct file:// URI or filesystem path
  if (raw.startsWith('file://') || path.isAbsolute(raw) || raw.startsWith('./') || raw.startsWith('../')) {
    let abs;
    try {
      abs = raw.startsWith('file://') ? fileURLToPath(raw) : path.resolve(cwd, raw);
    } catch (err) {
      return { ok: false, error: `Invalid file URI "${raw}": ${err.message}` };
    }
    const isDir = fs.existsSync(abs) && fs.statSync(abs).isDirectory();
    const contractFile = isDir ? path.join(abs, 'contract.json') : abs;
    const baseDir = path.dirname(contractFile);
    const tckFile = path.join(baseDir, 'tck.json');
    const versionsFile = path.join(baseDir, 'versions.json');
    return {
      ok: true,
      input: raw,
      locationKind: 'local-file',
      scheme: 'file',
      authority: 'localhost',
      contractId: null,
      slug: null,
      namespace: null,
      requestedVersion: version || null,
      requestedRange: range || null,
      resolvedContractUri: pathToFileURL(contractFile).toString(),
      resolvedTckUri: pathToFileURL(tckFile).toString(),
      resolvedVersionsUri: fs.existsSync(versionsFile) ? pathToFileURL(versionsFile).toString() : null,
      localContractPath: contractFile,
      localTckPath: tckFile,
      localVersionsPath: fs.existsSync(versionsFile) ? versionsFile : null,
      wellKnownUri: null,
      integrityUri: null,
    };
  }

  // 2. Direct remote https:// (or loopback http://) URI
  if (raw.startsWith('https://') || raw.startsWith('http://')) {
    const check = isAllowedRemoteUrl(raw);
    if (!check.ok) return { ok: false, code: 'PERMISSION_DENIED', error: check.reason };
    const u = check.url;
    const origin = `${u.protocol}//${u.host}`;
    let tckUri = null;
    let versionsUri = null;
    if (u.pathname.endsWith('/contract.json')) {
      tckUri = new URL('tck.json', u).toString();
      versionsUri = new URL('../versions.json', u).toString();
    } else if (u.pathname.match(/^\/v0\.1\/contracts\/([^/]+)\.json$/)) {
      const slug = u.pathname.match(/^\/v0\.1\/contracts\/([^/]+)\.json$/)[1];
      tckUri = `${origin}/v0.1/tck/${slug}.tck.json`;
      versionsUri = `${origin}/v0.1/contracts/${slug}/versions.json`;
    }
    return {
      ok: true,
      input: raw,
      locationKind: u.protocol === 'http:' ? 'remote-loopback' : 'remote-direct',
      scheme: u.protocol.replace(':', ''),
      authority: u.host,
      contractId: null,
      slug: null,
      namespace: null,
      requestedVersion: version || null,
      requestedRange: range || null,
      resolvedContractUri: u.toString(),
      resolvedTckUri: tckUri,
      resolvedVersionsUri: versionsUri,
      wellKnownUri: `${origin}/.well-known/harness-spi.json`,
      integrityUri: `${origin}/v0.1/integrity.json`,
      verifyIntegrity: env.HARNESS_SPI_SKIP_INTEGRITY === '1' ? false : true,
    };
  }

  // 3. spi:// scheme normalization
  let normalized = raw;
  if (normalized.startsWith('spi://')) {
    normalized = normalized.slice('spi://'.length);
    if (normalized.startsWith('core/')) normalized = normalized.slice('core/'.length);
  }

  const parsedRef = parseContractRef(normalized);
  if (!parsedRef || !isValidContractId(parsedRef.contract)) {
    return {
      ok: false,
      error: `Invalid contract ID or URI: "${raw}". Use <id>@<epoch>, @<org>/<id>@<epoch>, <domain>/<id>@<epoch>, local/<id>@<epoch>, spi://..., https://..., or file://...`,
    };
  }

  const contractId = parsedRef.contract;
  const ns = classifyContractNamespace(contractId);
  const slug = contractSlug(contractId);
  const targetVersion = version || parsedRef.contractVersion || null;
  const targetRange = range || (!targetVersion ? parsedRef.contractRange : null) || null;

  // 4. local/* namespace -> strictly local filesystem resolution
  if (ns.tier === 'local') {
    const lp = resolveLocalContractPaths(slug, targetVersion, { env, cwd });
    return {
      ok: true,
      input: raw,
      normalizedRef: `spi://${contractId}`,
      locationKind: 'local-registry',
      scheme: 'file',
      authority: 'local',
      contractId,
      slug,
      namespace: ns,
      requestedVersion: targetVersion,
      requestedRange: targetRange,
      resolvedContractUri: pathToFileURL(lp.contractFile).toString(),
      resolvedTckUri: pathToFileURL(lp.tckFile).toString(),
      resolvedVersionsUri: pathToFileURL(lp.versionsFile).toString(),
      localRootDir: lp.rootDir,
      localContractPath: lp.contractFile,
      localTckPath: lp.tckFile,
      localVersionsPath: lp.versionsFile,
      searchRoots: lp.searchRoots,
      wellKnownUri: null,
      integrityUri: null,
    };
  }

  // 5. Reverse-DNS domain namespace (acme.com/ticket@1) -> resolves directly to domain's authoritative location!
  if (ns.tier === 'domain') {
    const override = resolveDomainOverride(ns.owner, env);
    const domainSource = override ? override.source : `https://${ns.owner}/.well-known/harness-spi.json`;
    const norm = normalizeOriginOrWellKnown(domainSource);
    const relContract = targetVersion
      ? `/v0.1/contracts/${slug}/${targetVersion}/contract.json`
      : `/v0.1/contracts/${slug}.json`;
    const relTck = targetVersion
      ? `/v0.1/contracts/${slug}/${targetVersion}/tck.json`
      : `/v0.1/tck/${slug}.tck.json`;
    const relVersions = `/v0.1/contracts/${slug}/versions.json`;

    if (norm.scheme === 'file') {
      const cPath = path.join(norm.localDir, relContract.replace(/^\/+/, ''));
      const tPath = path.join(norm.localDir, relTck.replace(/^\/+/, ''));
      const vPath = path.join(norm.localDir, relVersions.replace(/^\/+/, ''));
      return {
        ok: true,
        input: raw,
        normalizedRef: `spi://${contractId}`,
        locationKind: 'local-domain-mirror',
        scheme: 'file',
        authority: ns.owner,
        contractId,
        slug,
        namespace: ns,
        requestedVersion: targetVersion,
        requestedRange: targetRange,
        resolvedContractUri: pathToFileURL(cPath).toString(),
        resolvedTckUri: pathToFileURL(tPath).toString(),
        resolvedVersionsUri: pathToFileURL(vPath).toString(),
        localContractPath: cPath,
        localTckPath: tPath,
        localVersionsPath: vPath,
        localDir: norm.localDir,
        wellKnownUri: norm.wellKnownUri,
        integrityUri: pathToFileURL(path.join(norm.localDir, 'v0.1', 'integrity.json')).toString(),
        verifyIntegrity: override ? override.verifyIntegrity : true,
      };
    }

    const remoteCheck = isAllowedRemoteUrl(norm.wellKnownUri);
    if (!remoteCheck.ok) return { ok: false, code: 'PERMISSION_DENIED', error: remoteCheck.reason };

    return {
      ok: true,
      input: raw,
      normalizedRef: `spi://${contractId}`,
      locationKind: 'remote-domain',
      scheme: norm.scheme,
      authority: ns.owner,
      contractId,
      slug,
      namespace: ns,
      requestedVersion: targetVersion,
      requestedRange: targetRange,
      resolvedContractUri: `${norm.origin}${relContract}`,
      resolvedTckUri: `${norm.origin}${relTck}`,
      resolvedVersionsUri: `${norm.origin}${relVersions}`,
      wellKnownUri: norm.wellKnownUri,
      integrityUri: `${norm.origin}/v0.1/integrity.json`,
      authTokenEnv: override?.authTokenEnv || null,
      verifyIntegrity: override ? override.verifyIntegrity : env.HARNESS_SPI_SKIP_INTEGRITY !== '1',
    };
  }

  // 6. Bare core (harness-discovery@1) and @org (@acme/ticket@1) -> resolves to authoritative registry (remote or configured local mirror)
  const reg = resolvePrimaryRegistrySource(env);
  const relContract = targetVersion
    ? `/v0.1/contracts/${slug}/${targetVersion}/contract.json`
    : `/v0.1/contracts/${slug}.json`;
  const relTck = targetVersion
    ? `/v0.1/contracts/${slug}/${targetVersion}/tck.json`
    : `/v0.1/tck/${slug}.tck.json`;
  const relVersions = `/v0.1/contracts/${slug}/versions.json`;

  if (reg.scheme === 'file') {
    const cPath = path.join(reg.localDir, relContract.replace(/^\/+/, ''));
    const tPath = path.join(reg.localDir, relTck.replace(/^\/+/, ''));
    const vPath = path.join(reg.localDir, relVersions.replace(/^\/+/, ''));
    return {
      ok: true,
      input: raw,
      normalizedRef: ns.tier === 'core' ? `spi://core/${contractId}` : `spi://${contractId}`,
      locationKind: 'local-mirror',
      scheme: 'file',
      authority: reg.id,
      contractId,
      slug,
      namespace: ns,
      requestedVersion: targetVersion,
      requestedRange: targetRange,
      resolvedContractUri: pathToFileURL(cPath).toString(),
      resolvedTckUri: pathToFileURL(tPath).toString(),
      resolvedVersionsUri: pathToFileURL(vPath).toString(),
      localContractPath: cPath,
      localTckPath: tPath,
      localVersionsPath: vPath,
      localDir: reg.localDir,
      wellKnownUri: reg.source,
      integrityUri: pathToFileURL(path.join(reg.localDir, 'v0.1', 'integrity.json')).toString(),
      verifyIntegrity: reg.verifyIntegrity,
    };
  }

  const norm = normalizeOriginOrWellKnown(reg.source);
  const remoteCheck = isAllowedRemoteUrl(norm.wellKnownUri);
  if (!remoteCheck.ok) return { ok: false, code: 'PERMISSION_DENIED', error: remoteCheck.reason };

  return {
    ok: true,
    input: raw,
    normalizedRef: ns.tier === 'core' ? `spi://core/${contractId}` : `spi://${contractId}`,
    locationKind: reg.locationKind,
    scheme: norm.scheme,
    authority: new URL(norm.origin).host,
    contractId,
    slug,
    namespace: ns,
    requestedVersion: targetVersion,
    requestedRange: targetRange,
    resolvedContractUri: `${norm.origin}${relContract}`,
    resolvedTckUri: `${norm.origin}${relTck}`,
    resolvedVersionsUri: `${norm.origin}${relVersions}`,
    wellKnownUri: norm.wellKnownUri,
    integrityUri: `${norm.origin}/v0.1/integrity.json`,
    authTokenEnv: reg.authTokenEnv || null,
    verifyIntegrity: reg.verifyIntegrity,
  };
}

function uriCacheKey(urlStr, env) {
  const u = new URL(urlStr);
  const hostSlug = u.host.replace(/[^a-zA-Z0-9._-]/g, '_');
  const relSlug = u.pathname.replace(/^\/+/, '').replace(/[^a-zA-Z0-9._@/-]/g, '_') || 'index.json';
  const file = path.join(spiCacheDir(env), 'uri', hostSlug, relSlug);
  return { file, meta: `${file}.meta.json` };
}

async function fetchJsonFromResolvedLocation(uri, { integrityUri = null, verifyIntegrity = true, authTokenEnv = null, query = null, env = process.env } = {}) {
  if (!uri) return { ok: false, error: 'Missing URI' };

  // Local file:// retrieval
  if (uri.startsWith('file://')) {
    const abs = fileURLToPath(uri);
    if (!fs.existsSync(abs)) {
      return { ok: false, status: 404, resolvedUri: uri, error: `Local artifact not found at ${abs}` };
    }
    const raw = fs.readFileSync(abs, 'utf8');
    const actualSha = sha256Hex(raw);
    if (verifyIntegrity && integrityUri && integrityUri.startsWith('file://')) {
      const intPath = fileURLToPath(integrityUri);
      const intMap = readJsonSafe(intPath, null)?.files;
      if (intMap) {
        const rootDir = path.dirname(path.dirname(intPath));
        const rel = `/${path.relative(rootDir, abs).split(path.sep).join('/')}`;
        if (intMap[rel] && intMap[rel] !== actualSha) {
          return {
            ok: false,
            code: 'INTEGRITY_MISMATCH',
            resolvedUri: uri,
            error: `SHA-256 integrity mismatch for ${uri}`,
          };
        }
      }
    }
    try {
      return {
        ok: true,
        data: JSON.parse(raw),
        meta: { resolvedUri: uri, source: 'file', fromCache: false, sha256: actualSha },
      };
    } catch (err) {
      return { ok: false, resolvedUri: uri, error: `Invalid JSON at ${abs}: ${err.message}` };
    }
  }

  // Remote HTTP/HTTPS retrieval directly from the resolved URI
  const check = isAllowedRemoteUrl(uri);
  if (!check.ok) return { ok: false, code: 'PERMISSION_DENIED', resolvedUri: uri, error: check.reason };
  const targetUrl = new URL(uri);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== null && v !== undefined && v !== '') targetUrl.searchParams.set(k, String(v));
    }
  }

  const cfg = readRawSpiConfig(env);
  const mode = cfg.catalogMode || 'http-with-cache';
  const canUseCache = !query && mode !== 'http-only';
  const cache = canUseCache ? uriCacheKey(targetUrl.toString(), env) : null;
  const prevMeta = cache ? readJsonSafe(cache.meta, null) : null;

  if (mode === 'local-only') {
    if (cache && fs.existsSync(cache.file)) {
      const raw = fs.readFileSync(cache.file, 'utf8');
      return {
        ok: true,
        data: JSON.parse(raw),
        meta: { resolvedUri: targetUrl.toString(), source: 'cache', fromCache: true, sha256: sha256Hex(raw) },
      };
    }
    return { ok: false, resolvedUri: targetUrl.toString(), error: 'Offline (local-only mode) and no cached copy available' };
  }

  const headers = { accept: 'application/json' };
  if (prevMeta?.etag && canUseCache) headers['if-none-match'] = prevMeta.etag;
  if (authTokenEnv && env[authTokenEnv]) {
    headers.authorization = `Bearer ${String(env[authTokenEnv]).trim()}`;
  }

  try {
    const resp = await fetch(targetUrl.toString(), { headers, signal: AbortSignal.timeout(6000) });
    if (resp.status === 304 && cache && fs.existsSync(cache.file)) {
      const raw = fs.readFileSync(cache.file, 'utf8');
      return {
        ok: true,
        data: JSON.parse(raw),
        meta: {
          resolvedUri: targetUrl.toString(),
          source: 'http-304',
          fromCache: true,
          revalidated304: true,
          etag: prevMeta?.etag || null,
          sha256: sha256Hex(raw),
        },
      };
    }
    if (!resp.ok) {
      return { ok: false, status: resp.status, resolvedUri: targetUrl.toString(), error: `HTTP ${resp.status} fetching ${targetUrl.toString()}` };
    }
    const raw = await resp.text();
    const actualSha = sha256Hex(raw);

    // Optional SHA-256 verification against origin /v0.1/integrity.json when available
    if (verifyIntegrity && !query && integrityUri && integrityUri.startsWith('http')) {
      try {
        const iResp = await fetch(integrityUri, { signal: AbortSignal.timeout(3000) });
        if (iResp.ok) {
          const iJson = await iResp.json();
          const expected = iJson?.files?.[targetUrl.pathname];
          if (expected && expected !== actualSha) {
            return {
              ok: false,
              code: 'INTEGRITY_MISMATCH',
              resolvedUri: targetUrl.toString(),
              error: `SHA-256 integrity mismatch for ${targetUrl.toString()} (expected ${expected}, got ${actualSha})`,
            };
          }
        }
      } catch {
        // origin may not publish /v0.1/integrity.json (e.g., standalone direct URL)
      }
    }

    if (cache) {
      ensurePrivateDir(path.dirname(cache.file));
      fs.writeFileSync(cache.file, raw, { encoding: 'utf8', mode: 0o600 });
      writeJsonAtomic(cache.meta, {
        etag: resp.headers.get('etag') || null,
        sha256: actualSha,
        fetchedAt: new Date().toISOString(),
        url: targetUrl.toString(),
      });
    }

    return {
      ok: true,
      data: JSON.parse(raw),
      meta: {
        resolvedUri: targetUrl.toString(),
        source: 'http',
        fromCache: false,
        etag: resp.headers.get('etag') || null,
        sha256: actualSha,
      },
    };
  } catch (err) {
    if (cache && fs.existsSync(cache.file)) {
      const raw = fs.readFileSync(cache.file, 'utf8');
      return {
        ok: true,
        data: JSON.parse(raw),
        meta: {
          resolvedUri: targetUrl.toString(),
          source: 'cache',
          fromCache: true,
          offlineFallback: true,
          warning: err.message,
          sha256: sha256Hex(raw),
        },
      };
    }
    return { ok: false, resolvedUri: targetUrl.toString(), error: `Fetch failed (${targetUrl.toString()}): ${err.message}` };
  }
}

export async function fetchVersionsFromUri(refOrUri, { env = process.env, cwd = process.cwd() } = {}) {
  const resolved = resolveContractUri(refOrUri, { env, cwd });
  if (!resolved.ok) return resolved;

  // Local registry: read versions.json OR synthesize from local subdirectories/flat contract.json
  if (resolved.locationKind === 'local-registry') {
    if (resolved.localVersionsPath && fs.existsSync(resolved.localVersionsPath)) {
      const data = readJsonSafe(resolved.localVersionsPath, null);
      if (data) return { ok: true, ...data, meta: { resolvedUri: resolved.resolvedVersionsUri, locationKind: resolved.locationKind, source: 'file' } };
    }
    const versions = [];
    if (resolved.localRootDir && fs.existsSync(resolved.localRootDir)) {
      for (const ent of fs.readdirSync(resolved.localRootDir, { withFileTypes: true })) {
        if (ent.isDirectory() && isValidSemver(ent.name)) {
          const cf = path.join(resolved.localRootDir, ent.name, 'contract.json');
          if (fs.existsSync(cf)) {
            const tf = path.join(resolved.localRootDir, ent.name, 'tck.json');
            versions.push({
              version: ent.name,
              status: 'draft',
              trust: 'local',
              contractUrl: pathToFileURL(cf).toString(),
              tckUrl: fs.existsSync(tf) ? pathToFileURL(tf).toString() : null,
            });
          }
        }
      }
      const flat = path.join(resolved.localRootDir, 'contract.json');
      if (versions.length === 0 && fs.existsSync(flat)) {
        const c = readJsonSafe(flat, null);
        if (c?.version) {
          versions.push({ version: c.version, status: c.status || 'draft', trust: 'local', contractUrl: pathToFileURL(flat).toString() });
        }
      }
    }
    if (versions.length === 0) {
      return { ok: false, resolvedUri: resolved.resolvedVersionsUri, error: `No local contract installed for "${resolved.contractId}" under ${resolved.localRootDir}` };
    }
    versions.sort((a, b) => compareSemver(b.version, a.version));
    return {
      ok: true,
      spiVersion: SPI_VERSION,
      contract: resolved.contractId,
      latest: versions[0].version,
      latestStable: versions.find((v) => !v.version.includes('-'))?.version || null,
      versions,
      meta: { resolvedUri: resolved.resolvedVersionsUri, locationKind: resolved.locationKind, source: 'file' },
    };
  }

  if (!resolved.resolvedVersionsUri) {
    return { ok: false, error: `Cannot derive versions endpoint for URI "${refOrUri}"` };
  }
  const res = await fetchJsonFromResolvedLocation(resolved.resolvedVersionsUri, {
    integrityUri: resolved.integrityUri,
    verifyIntegrity: false,
    authTokenEnv: resolved.authTokenEnv,
    env,
  });
  if (!res.ok) return { ...res, resolution: resolved };
  return { ok: true, ...res.data, meta: { ...res.meta, locationKind: resolved.locationKind, authority: resolved.authority } };
}

export async function fetchContractFromUri(refOrUri, { version = null, range = null, fields = null, env = process.env, cwd = process.cwd() } = {}) {
  let resolved = resolveContractUri(refOrUri, { version, range, env, cwd });
  if (!resolved.ok) return resolved;

  // For remote-domain contracts without explicit file URL, optionally consult domain's /.well-known/harness-spi.json first
  if (resolved.locationKind === 'remote-domain' && resolved.wellKnownUri && !resolved.requestedVersion && !resolved.requestedRange) {
    const wk = await fetchJsonFromResolvedLocation(resolved.wellKnownUri, {
      verifyIntegrity: false,
      authTokenEnv: resolved.authTokenEnv,
      env,
    });
    if (wk.ok && wk.data?.endpoints?.contracts) {
      const origin = new URL(resolved.wellKnownUri).origin;
      const idxUri = new URL(wk.data.endpoints.contracts, origin).toString();
      const idx = await fetchJsonFromResolvedLocation(idxUri, {
        integrityUri: resolved.integrityUri,
        verifyIntegrity: resolved.verifyIntegrity,
        authTokenEnv: resolved.authTokenEnv,
        env,
      });
      if (idx.ok && Array.isArray(idx.data?.items)) {
        const match = idx.data.items.find((it) => it.id === resolved.contractId);
        if (match?.url) {
          resolved = { ...resolved, resolvedContractUri: new URL(match.url, origin).toString() };
        }
      }
    }
  }

  // If SemVer range requested (without exact version), resolve highest matching revision via resolvedVersionsUri!
  if (!resolved.requestedVersion && resolved.requestedRange) {
    const vers = await fetchVersionsFromUri(resolved.contractId || refOrUri, { env, cwd });
    if (vers.ok && Array.isArray(vers.versions)) {
      const list = vers.versions.map((v) => (typeof v === 'string' ? v : v.version)).filter(Boolean);
      const best = maxSatisfying(list, resolved.requestedRange);
      if (!best) {
        return {
          ok: false,
          resolvedUri: resolved.resolvedVersionsUri,
          error: `No published revision of "${resolved.contractId}" satisfies SemVer range "${resolved.requestedRange}" (available: ${list.join(', ') || 'none'})`,
        };
      }
      resolved = resolveContractUri(resolved.contractId || refOrUri, { version: best, env, cwd });
    }
  }

  const fetched = await fetchJsonFromResolvedLocation(resolved.resolvedContractUri, {
    integrityUri: resolved.integrityUri,
    verifyIntegrity: resolved.verifyIntegrity !== false,
    authTokenEnv: resolved.authTokenEnv,
    query: fields ? { fields } : null,
    env,
  });
  if (!fetched.ok) return { ...fetched, resolution: resolved };

  let contract = fetched.data;
  if (fields && resolved.scheme === 'file') {
    const want = String(fields).split(',').map((s) => s.trim()).filter(Boolean);
    const out = {};
    if (contract.id !== undefined) out.id = contract.id;
    if (contract.spiVersion !== undefined) out.spiVersion = contract.spiVersion;
    for (const f of want) if (Object.prototype.hasOwnProperty.call(contract, f)) out[f] = contract[f];
    contract = out;
  }

  return {
    ok: true,
    contract,
    meta: {
      ...fetched.meta,
      locationKind: resolved.locationKind,
      authority: resolved.authority,
      resolvedVersion: resolved.requestedVersion || contract?.version || null,
      wellKnownUri: resolved.wellKnownUri || null,
    },
  };
}

export async function fetchTckFromUri(refOrUri, { version = null, env = process.env, cwd = process.cwd() } = {}) {
  const resolved = resolveContractUri(refOrUri, { version, env, cwd });
  if (!resolved.ok) return resolved;

  if (resolved.resolvedTckUri) {
    const pinned = await fetchJsonFromResolvedLocation(resolved.resolvedTckUri, {
      integrityUri: resolved.integrityUri,
      verifyIntegrity: resolved.verifyIntegrity !== false,
      authTokenEnv: resolved.authTokenEnv,
      env,
    });
    if (pinned.ok) {
      return {
        ok: true,
        suite: pinned.data,
        meta: {
          ...pinned.meta,
          url: resolved.resolvedTckUri.startsWith('http') ? new URL(resolved.resolvedTckUri).pathname : resolved.resolvedTckUri,
          locationKind: resolved.locationKind,
          authority: resolved.authority,
          pinnedVersion: resolved.requestedVersion || pinned.data?.version || null,
          fallbackFloating: false,
        },
      };
    }
    if (pinned.code === 'INTEGRITY_MISMATCH' || pinned.code === 'PERMISSION_DENIED') return pinned;
  }

  // Fallback to floating channel TCK at the SAME authoritative origin/location if versioned TCK wasn't archived yet
  if (resolved.requestedVersion && resolved.contractId) {
    const floating = resolveContractUri(resolved.contractId, { env, cwd });
    if (floating.ok && floating.resolvedTckUri && floating.resolvedTckUri !== resolved.resolvedTckUri) {
      const res = await fetchJsonFromResolvedLocation(floating.resolvedTckUri, {
        integrityUri: floating.integrityUri,
        verifyIntegrity: floating.verifyIntegrity !== false,
        authTokenEnv: floating.authTokenEnv,
        env,
      });
      if (res.ok) {
        return {
          ok: true,
          suite: res.data,
          meta: {
            ...res.meta,
            url: floating.resolvedTckUri.startsWith('http') ? new URL(floating.resolvedTckUri).pathname : floating.resolvedTckUri,
            locationKind: floating.locationKind,
            authority: floating.authority,
            pinnedVersion: null,
            fallbackFloating: true,
          },
        };
      }
      return res;
    }
  }

  return {
    ok: false,
    resolvedUri: resolved.resolvedTckUri,
    error: `TCK suite not found at resolved URI: ${resolved.resolvedTckUri || refOrUri}`,
  };
}

// Install a local draft contract + companion TCK into ~/.config/harness-spi/local-contracts/<slug>/ (or workspace .harness-spi/contracts/<slug>/).
export function installLocalContract(sourceDirOrFile, { scope = 'user', workspaceRoot = process.cwd(), env = process.env } = {}) {
  const abs = path.resolve(sourceDirOrFile);
  const isDir = fs.existsSync(abs) && fs.statSync(abs).isDirectory();
  const contractFile = isDir ? path.join(abs, 'contract.json') : abs;
  const tckFile = path.join(path.dirname(contractFile), 'tck.json');
  const contract = readJsonSafe(contractFile, null);
  if (!contract || typeof contract !== 'object') {
    return { ok: false, error: `Unreadable contract JSON at ${contractFile}` };
  }
  if (!isValidContractId(contract.id)) {
    return { ok: false, error: `Invalid contract id "${contract.id}"` };
  }
  if (!isValidSemver(contract.version) || !contractVersionMatchesChannel(contract.id, contract.version)) {
    return { ok: false, error: `Contract version "${contract.version}" does not match epoch channel "${contract.id}"` };
  }

  const slug = contractSlug(contract.id);
  const baseRoot =
    scope === 'workspace'
      ? path.join(path.resolve(workspaceRoot), '.harness-spi', 'contracts', slug)
      : path.join(spiLocalContractsDir(env), slug);
  const verDir = path.join(baseRoot, contract.version);
  ensurePrivateDir(verDir);

  const contractRaw = `${JSON.stringify(contract, null, 2)}\n`;
  const installedContractPath = path.join(verDir, 'contract.json');
  const flatContractPath = path.join(baseRoot, 'contract.json');
  fs.writeFileSync(installedContractPath, contractRaw, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(flatContractPath, contractRaw, { encoding: 'utf8', mode: 0o600 });

  let installedTckPath = null;
  let tckSha = null;
  const tck = readJsonSafe(tckFile, null);
  if (tck) {
    const tckRaw = `${JSON.stringify(tck, null, 2)}\n`;
    installedTckPath = path.join(verDir, 'tck.json');
    fs.writeFileSync(installedTckPath, tckRaw, { encoding: 'utf8', mode: 0o600 });
    fs.writeFileSync(path.join(baseRoot, 'tck.json'), tckRaw, { encoding: 'utf8', mode: 0o600 });
    tckSha = sha256Hex(tckRaw);
  }

  const versionsPath = path.join(baseRoot, 'versions.json');
  const existing = readJsonSafe(versionsPath, { spiVersion: SPI_VERSION, contract: contract.id, versions: [] });
  const filtered = (existing.versions || []).filter((v) => v.version !== contract.version);
  filtered.push({
    version: contract.version,
    status: contract.status || 'draft',
    trust: 'local',
    installedAt: new Date().toISOString(),
    contractUrl: pathToFileURL(installedContractPath).toString(),
    contractSha256: sha256Hex(contractRaw),
    tckUrl: installedTckPath ? pathToFileURL(installedTckPath).toString() : null,
    tckSha256: tckSha,
  });
  filtered.sort((a, b) => compareSemver(b.version, a.version));
  writeJsonAtomic(versionsPath, {
    spiVersion: SPI_VERSION,
    contract: contract.id,
    latest: filtered[0].version,
    latestStable: filtered.find((v) => !v.version.includes('-'))?.version || null,
    versions: filtered,
  });

  return {
    ok: true,
    scope,
    contract: contract.id,
    version: contract.version,
    installDir: baseRoot,
    resolvedContractUri: pathToFileURL(installedContractPath).toString(),
    resolvedTckUri: installedTckPath ? pathToFileURL(installedTckPath).toString() : null,
    resolvedVersionsUri: pathToFileURL(versionsPath).toString(),
  };
}
