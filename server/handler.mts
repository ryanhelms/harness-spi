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
  type BaseObjectArtifact,
  type SearchIndex,
} from '../lib/search-engine.mts';

export interface CatalogStore {
  readRaw(relPath: string): string | null;
  readJson<T = unknown>(relPath: string): T | null;
}

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, HEAD, OPTIONS',
  'access-control-allow-headers': 'Accept, If-None-Match, Authorization',
};

function makeEtag(content: string): string {
  const hash = crypto.createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 24);
  return `"spi-${hash}"`;
}

export function createFsCatalogStore(catalogDir: string): CatalogStore {
  const absRoot = path.resolve(catalogDir);
  return {
    readRaw(relPath: string): string | null {
      const clean = String(relPath || '').replace(/^\/+/, '');
      if (!clean || clean.includes('..') || clean.includes('\0')) return null;
      const target = path.resolve(absRoot, clean);
      if (!target.startsWith(absRoot + path.sep) && target !== absRoot) return null;
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null;
      return fs.readFileSync(target, 'utf8');
    },
    readJson<T = unknown>(relPath: string): T | null {
      const raw = this.readRaw(relPath);
      if (raw === null) return null;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },
  };
}

function sendWithEtag(
  request: Request,
  bodyStr: string,
  contentType: string,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const etag = makeEtag(bodyStr);
  const headers: Record<string, string> = {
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

export async function handleCatalogRequest(request: Request, store: CatalogStore): Promise<Response> {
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

  if (pathname === '/v0.1/search') {
    const idx = store.readJson<SearchIndex>('/v0.1/search-index.json');
    if (!idx) {
      return sendWithEtag(
        request,
        JSON.stringify({ ok: false, error: 'Search index not built' }),
        'application/json; charset=utf-8',
        503,
      );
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

  const targetPath = pathname === '/' ? '/.well-known/harness-spi.json' : pathname;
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
  const immHeaders: Record<string, string> = immMatch
    ? { 'cache-control': 'public, max-age=31536000, immutable', 'x-contract-version': immMatch[1]! }
    : {};

  const fields = url.searchParams.get('fields');
  const lang = url.searchParams.get('lang');
  if (!fields && !lang && !wantsMarkdown) {
    return sendWithEtag(request, raw, 'application/json; charset=utf-8', 200, immHeaders);
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return sendWithEtag(request, raw, 'application/json; charset=utf-8');
  }
  if (lang && resolvedPath.startsWith('/v0.1/base-objects/')) {
    parsed = filterBaseObjectLang(parsed as BaseObjectArtifact, lang);
  }
  if (fields) {
    parsed = projectFields(parsed, fields);
  }
  if (wantsMarkdown) {
    return sendWithEtag(request, renderArtifactAsMarkdown(resolvedPath, parsed), 'text/markdown; charset=utf-8');
  }
  return sendWithEtag(request, `${JSON.stringify(parsed, null, 2)}\n`, 'application/json; charset=utf-8');
}
