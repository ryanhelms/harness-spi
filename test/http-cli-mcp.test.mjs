import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog } from '../catalog/build-catalog.mjs';
import { createCatalogClient } from '../lib/catalog-client.mjs';
import { MCP_APP_MIME, STUDIO_RESOURCE_URI } from '../lib/mcp.mjs';
import { startCatalogServer } from '../server/node-server.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const CLI = path.join(ROOT, 'scripts', 'harness-spi.mjs');

function runMcpSession(env, cwd, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, 'mcp'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const responses = [];
    let stderr = '';
    let buf = '';
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) responses.push(JSON.parse(line));
      }
    });
    child.stderr.on('data', (c) => (stderr += c.toString('utf8')));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, responses, stderr }));
    for (const r of requests) child.stdin.write(`${JSON.stringify(r)}\n`);
    child.stdin.end();
  });
}

test('HTTP Base Access Model: discovery, AI search, ?fields/?lang, /bundle, Accept markdown, ETag 304, integrity & offline cache', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-http-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  try {
    // 1. /.well-known/harness-spi.json + /llms.txt + /openapi.json
    const wk = await fetch(srv.wellKnownUrl);
    assert.equal(wk.status, 200);
    const etag = wk.headers.get('etag');
    assert.ok(etag);
    const wk304 = await fetch(srv.wellKnownUrl, { headers: { 'if-none-match': etag } });
    assert.equal(wk304.status, 304);

    const llms = await fetch(`${srv.baseUrl}/llms.txt`);
    assert.equal(llms.status, 200);
    assert.match(await llms.text(), /harness-discovery@1/);

    const oapi = await fetch(`${srv.baseUrl}/openapi.json`);
    assert.equal(oapi.status, 200);
    assert.equal((await oapi.json()).openapi, '3.1.0');

    // 2. AI-optimized /v0.1/search + selective ?fields= + ?lang= + Accept: text/markdown + /v0.1/bundle
    const searchRes = await (await fetch(`${srv.baseUrl}/v0.1/search?q=policy+guard+pipeline&kind=contract`)).json();
    assert.equal(searchRes.ok, true);
    assert.equal(searchRes.results[0].id, 'policy-guard@1');

    const projRes = await (await fetch(`${srv.baseUrl}/v0.1/contracts/harness-discovery@1.json?fields=cardinality,features`)).json();
    assert.equal(projRes.cardinality, 'singleton');
    assert.ok(projRes.features);
    assert.equal(projRes.operations, undefined);

    const mdRes = await fetch(`${srv.baseUrl}/v0.1/contracts/harness-discovery@1.json`, { headers: { accept: 'text/markdown' } });
    assert.match(mdRes.headers.get('content-type'), /text\/markdown/);
    assert.match(await mdRes.text(), /# Contract: `harness-discovery@1`/);

    const basePy = await (await fetch(`${srv.baseUrl}/v0.1/base-objects/singleton-provider.json?lang=python`)).json();
    assert.deepEqual(basePy.languages, ['python']);

    const bundle = await (await fetch(`${srv.baseUrl}/v0.1/bundle?contract=harness-discovery@1&role=provider&lang=python`)).json();
    assert.equal(bundle.ok, true);
    assert.equal(bundle.contract.id, 'harness-discovery@1');
    assert.ok(bundle.baseObjects['singleton-provider'].implementations.python);

    // 3. Client fetches over HTTP, warms ETag + SHA-256 cache, then works OFFLINE after server shuts down!
    const client = createCatalogClient({ env });
    const disc1 = await client.discoverCatalogs();
    assert.equal(disc1.ok, true);
    assert.equal(disc1.contracts.length, 5);
    const c1 = await client.getContract('harness-discovery@1');
    assert.equal(c1.ok, true);
    // Warm search-index.json in cache too
    await client.fetchJsonAcrossCatalogs('/v0.1/search-index.json');
    // Revalidate should hit ETag 304
    const c2 = await client.getContract('harness-discovery@1');
    assert.equal(c2.meta.revalidated304, true);

    // Stop HTTP server -> verify offline cache fallback + client-side BM25 search still work!
    await srv.close();
    const offlineContract = await client.getContract('harness-discovery@1');
    assert.equal(offlineContract.ok, true);
    assert.equal(offlineContract.meta.fromCache, true);
    assert.equal(offlineContract.meta.offlineFallback, true);

    const offlineSearch = await client.searchFramework({ q: 'harness discovery', kind: 'contract' });
    assert.equal(offlineSearch.ok, true);
    assert.equal(offlineSearch.source, 'cache-bm25');
    assert.equal(offlineSearch.results[0].id, 'harness-discovery@1');

    // 4. SHA-256 tamper rejection test
    const srv2 = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
    try {
      const tamperedFile = path.join(catalogDir, 'v0.1', 'contracts', 'policy-guard@1.json');
      fs.writeFileSync(tamperedFile, `${fs.readFileSync(tamperedFile, 'utf8')}\n/* tampered */`);
      const freshEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: path.join(tmp, 'spi-home-tamper'), HARNESS_SPI_CATALOG_URL: srv2.wellKnownUrl };
      const tamperClient = createCatalogClient({ env: freshEnv });
      const tampered = await tamperClient.getContract('policy-guard@1');
      assert.equal(tampered.ok, false);
      assert.equal(tampered.code, 'INTEGRITY_MISMATCH');
    } finally {
      await srv2.close();
    }
  } finally {
    await srv.close().catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('End-to-end MCP -> CLI -> HTTP stack & SEP-1865 MCP Apps Studio resources/entrypoints', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-mcp-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  try {
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'resources/list' },
      { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: STUDIO_RESOURCE_URI } },
      { jsonrpc: '2.0', id: 4, method: 'tools/list' },
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'spi_open_studio', arguments: {} } },
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'spi_search', arguments: { q: 'python provider', lang: 'python' } } },
      { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'spi_construct_plan', arguments: { contract: 'harness-discovery@1', role: 'provider', lang: 'python', transport: 'exec' } } },
    ];

    const { code, responses, stderr } = await runMcpSession(env, tmp, requests);
    assert.equal(code, 0, stderr);
    const byId = new Map(responses.map((r) => [r.id, r]));

    assert.equal(byId.get(1).result.serverInfo.name, 'harness-spi');
    const studioRes = byId.get(2).result.resources.find((r) => r.uri === STUDIO_RESOURCE_URI);
    assert.equal(studioRes.mimeType, MCP_APP_MIME);

    const htmlRead = byId.get(3).result.contents[0];
    assert.equal(htmlRead.mimeType, MCP_APP_MIME);
    assert.match(htmlRead.text, /Harness SPI Studio/);
    assert.ok(htmlRead.text.length > 5000);

    const tools = byId.get(4).result.tools;
    const studioTool = tools.find((t) => t.name === 'spi_open_studio');
    assert.equal(studioTool._meta.ui.resourceUri, STUDIO_RESOURCE_URI);
    assert.equal(studioTool._meta['com.google.antigravity/ui'].entrypoints.length, 2);
    const appOnly = tools.find((t) => t.name === 'spi_app_save_binding');
    assert.deepEqual(appOnly._meta.ui.visibility, ['app']);

    // Empty {} launch for aux_pane / global sidebar works cleanly
    const studioOut = byId.get(5).result.structuredContent;
    assert.equal(studioOut.catalog.ok, true);
    assert.equal(studioOut.catalog.contracts.length, 5);

    const searchOut = byId.get(6).result.structuredContent;
    assert.equal(searchOut.search.ok, true);
    assert.equal(searchOut.search.source, 'http-search');

    const planOut = byId.get(7).result.structuredContent;
    assert.equal(planOut.ok, true);
    assert.equal(planOut.source, 'http-bundle');
    assert.equal(planOut.plan.contract, 'harness-discovery@1');
    assert.ok(planOut.plan.baseObjects.some((b) => b.implementations?.python));
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
