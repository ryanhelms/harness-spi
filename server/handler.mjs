// Portable Web-Standard Fetch Handler for the Harness SPI HTTP Base Access Model.
// Runs identically in Node HTTP (`harness-spi serve`), Cloudflare Workers, Deno, Bun, or any Fetch edge runtime.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildConstructionBundle,
  filterBaseObjectLang,
  projectFields,
  renderArtifactAsMarkdown,
  searchCatalogIndex,
} from '../lib/search-engine.mjs';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Accept, If-None-Match, Authorization',
};

function makeEtag(content) {
  const hash = crypto.createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 24);
  return `"spi-${hash}"`;
}

export function createFsCatalogStore(catalogDir) {
  const absRoot = path.resolve(catalogDir);
  return {
    readRaw(relPath) {
      const clean = String(relPath || '').replace(/^\/+/, '');
      if (!clean || clean.includes('..') || clean.includes('\0')) return null;
      const target = path.resolve(absRoot, clean);
      if (!target.startsWith(absRoot + path.sep) && target !== absRoot) return null;
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
      return fs.readFileSync(target, 'utf8');
    },
    readJson(relPath) {
      const raw = this.readRaw(relPath);
      if (raw === null) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    },
  };
}

function sendWithEtag(request, bodyStr, contentType, status = 200, extraHeaders = {}) {
  const etag = makeEtag(bodyStr);
  const headers = {
    ...CORS_HEADERS,
    'content-type': contentType,
    etag,
    'cache-control': 'public, max-age=60, must-revalidate',
    vary: 'Accept',
    ...extraHeaders,
  };
  const inm = request.headers?.get?.('if-none-match');
  if (inm && inm.trim() === etag && status === 200) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === 'HEAD' ? null : bodyStr, { status, headers });
}

export async function handleCatalogRequest(request, store) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return sendWithEtag(
      request,
      JSON.stringify({ ok: false, error: 'Method Not Allowed' }),
      'application/json; charset=utf-8',
      405,
    );
  }

  const url = new URL(request.url);
  const pathname = decodeURIComponent(url.pathname);
  const accept = (request.headers?.get?.('accept') || '').toLowerCase();
  const wantsMarkdown = accept.includes('text/markdown') && !accept.includes('application/json');

  // Dynamic AI-optimized search endpoint
  if (pathname === '/v0.1/search') {
    const idx = store.readJson('/v0.1/search-index.json');
    if (!idx) {
      return sendWithEtag(request, JSON.stringify({ ok: false, error: 'Search index not built' }), 'application/json; charset=utf-8', 503);
    }
    const res = searchCatalogIndex(idx, {
      q: url.searchParams.get('q') || '',
      kind: url.searchParams.get('kind') || null,
      cardinality: url.searchParams.get('cardinality') || null,
      transport: url.searchParams.get('transport') || null,
      lang: url.searchParams.get('lang') || null,
      feature: url.searchParams.get('feature') || null,
      tag: url.searchParams.get('tag') || null,
      maxTokens: url.searchParams.get('maxTokens') ? Number(url.searchParams.get('maxTokens')) : null,
      limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 10,
    });
    if (wantsMarkdown) {
      return sendWithEtag(request, renderArtifactAsMarkdown(pathname, res), 'text/markdown; charset=utf-8');
    }
    return sendWithEtag(request, `${JSON.stringify(res, null, 2)}\n`, 'application/json; charset=utf-8');
  }

  // Dynamic single-shot construction bundle endpoint
  if (pathname === '/v0.1/bundle') {
    const contractId = url.searchParams.get('contract');
    if (!contractId) {
      return sendWithEtag(
        request,
        JSON.stringify({ ok: false, error: 'Missing required query param "contract"' }),
        'application/json; charset=utf-8',
        400,
      );
    }
    const version = url.searchParams.get('version');
    const slug = contractId.replace(/\//g, '__');
    const bundle = buildConstructionBundle(
      (p) => {
        if (version && p === `/v0.1/contracts/${contractId}.json`) {
          return store.readJson(`/v0.1/contracts/${slug}/${version}/contract.json`) || store.readJson(p);
        }
        if (version && p === `/v0.1/tck/${contractId}.tck.json`) {
          return store.readJson(`/v0.1/contracts/${slug}/${version}/tck.json`) || store.readJson(p);
        }
        return store.readJson(p);
      },
      {
        contractId,
        role: url.searchParams.get('role') || 'provider',
        lang: url.searchParams.get('lang') || 'esm',
        transport: url.searchParams.get('transport') || 'exec',
      },
    );
    if (!bundle.ok) {
      return sendWithEtag(request, `${JSON.stringify(bundle, null, 2)}\n`, 'application/json; charset=utf-8', 404);
    }
    if (wantsMarkdown) {
      return sendWithEtag(request, renderArtifactAsMarkdown(pathname, bundle), 'text/markdown; charset=utf-8');
    }
    return sendWithEtag(request, `${JSON.stringify(bundle, null, 2)}\n`, 'application/json; charset=utf-8');
  }

  // Root redirect/info
  const targetPath = pathname === '/' ? '/.well-known/harness-spi.json' : pathname;
  // Convenience extensionless resolution for /v0.1/contracts/<id> or /v0.1/base-objects/<id>
  let raw = store.readRaw(targetPath);
  let resolvedPath = targetPath;
  if (raw === null && !targetPath.endsWith('.json') && !targetPath.endsWith('.txt') && !targetPath.endsWith('.md')) {
    const candidate = `${targetPath}.json`;
    raw = store.readRaw(candidate);
    if (raw !== null) resolvedPath = candidate;
  }

  if (raw === null) {
    return sendWithEtag(
      request,
      JSON.stringify({ ok: false, error: `Not found: ${pathname}` }),
      'application/json; charset=utf-8',
      404,
    );
  }

  if (resolvedPath.endsWith('.txt') || resolvedPath.endsWith('.md')) {
    const ct = resolvedPath.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8';
    return sendWithEtag(request, raw, ct);
  }

  const immMatch = resolvedPath.match(/^\/v0\.1\/contracts\/[^/]+\/([^/]+)\/(?:contract|tck)\.json$/);
  const immHeaders = immMatch
    ? { 'cache-control': 'public, max-age=31536000, immutable', 'x-contract-version': immMatch[1] }
    : {};

  // JSON artifact — support ?lang= & ?fields= selective projection AND Accept: text/markdown!
  const fields = url.searchParams.get('fields');
  const lang = url.searchParams.get('lang');
  if (!fields && !lang && !wantsMarkdown) {
    return sendWithEtag(request, raw, 'application/json; charset=utf-8', 200, immHeaders);
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return sendWithEtag(request, raw, 'application/json; charset=utf-8');
  }
  if (lang && resolvedPath.startsWith('/v0.1/base-objects/')) {
    parsed = filterBaseObjectLang(parsed, lang);
  }
  if (fields) {
    parsed = projectFields(parsed, fields);
  }
  if (wantsMarkdown) {
    return sendWithEtag(request, renderArtifactAsMarkdown(resolvedPath, parsed), 'text/markdown; charset=utf-8');
  }
  return sendWithEtag(request, `${JSON.stringify(parsed, null, 2)}\n`, 'application/json; charset=utf-8');
}
