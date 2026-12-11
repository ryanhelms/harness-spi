import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCatalog } from '../catalog/build-catalog.mts';
import { createCatalogClient, resolveConfiguredCatalogs } from '../lib/catalog-client.mts';
import { generateLockfile, verifyLockfile } from '../lib/lockfile.mts';
import { sha256Hex, spiConfigPath, writeJsonAtomic } from '../lib/paths.mts';
import { mergeSearchResults, searchCatalogIndex, type SearchIndex } from '../lib/search-engine.mts';
import { ContractUriResolver, installLocalContract } from '../lib/uri-resolver.mts';
import { startCatalogServer } from '../server/node-server.mts';

interface MockHttpServer {
  readonly baseUrl: string;
  readonly wellKnownUrl: string;
  close(): Promise<void>;
}

async function startCustomServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<MockHttpServer> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock HTTP server');
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return {
    baseUrl,
    wellKnownUrl: `${baseUrl}/.well-known/harness-spi.json`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

test('searchCatalogIndex and mergeSearchResults support trust/status/namespace/sourceDomain filters, deduplication, and offset pagination', () => {
  const indexA: SearchIndex = {
    docCount: 4,
    avgDocLen: 4,
    docFreq: { widget: 4 },
    documents: [
      {
        chunkId: 'contract:core-alpha@1',
        kind: 'contract',
        id: 'core-alpha@1',
        title: 'Core Alpha',
        url: '/v0.1/contracts/core-alpha@1.json',
        summary: 'Official core alpha widget',
        estimatedTokens: 120,
        trust: 'official',
        status: 'stable',
        namespace: 'core',
        sourceDomain: null,
        facets: { kind: 'contract', cardinality: 'singleton', trust: 'official', status: 'stable', namespace: 'core' },
        tokens: ['widget', 'alpha', 'core'],
      },
      {
        chunkId: 'contract:@acme/beta@1',
        kind: 'contract',
        id: '@acme/beta@1',
        title: 'Acme Beta',
        url: '/v0.1/contracts/@acme__beta@1.json',
        summary: 'Experimental org beta widget',
        estimatedTokens: 140,
        trust: 'community',
        status: 'experimental',
        namespace: 'org',
        sourceDomain: null,
        facets: { kind: 'contract', cardinality: 'collection', trust: 'community', status: 'experimental', namespace: 'org' },
        tokens: ['widget', 'beta', 'acme'],
      },
      {
        chunkId: 'contract:acme.com/gamma@1',
        kind: 'contract',
        id: 'acme.com/gamma@1',
        title: 'Acme Gamma',
        url: '/v0.1/contracts/acme.com__gamma@1.json',
        summary: 'Verified domain gamma widget',
        estimatedTokens: 150,
        trust: 'verified',
        status: 'stable',
        namespace: 'domain',
        sourceDomain: 'acme.com',
        facets: {
          kind: 'contract',
          cardinality: 'pipeline',
          trust: 'verified',
          status: 'stable',
          namespace: 'domain',
          sourceDomain: 'acme.com',
        },
        tokens: ['widget', 'gamma', 'domain'],
      },
      {
        chunkId: 'contract:core-delta@1',
        kind: 'contract',
        id: 'core-delta@1',
        title: 'Core Delta',
        url: '/v0.1/contracts/core-delta@1.json',
        summary: 'Official delta widget',
        estimatedTokens: 130,
        trust: 'official',
        status: 'deprecated',
        namespace: 'core',
        sourceDomain: null,
        facets: { kind: 'contract', cardinality: 'singleton', trust: 'official', status: 'deprecated', namespace: 'core' },
        tokens: ['widget', 'delta'],
      },
    ],
  };

  const communityRes = searchCatalogIndex(indexA, { q: 'widget', trust: 'community', status: 'experimental' });
  assert.equal(communityRes.ok, true);
  assert.deepEqual(
    communityRes.results.map((r) => r.id),
    ['@acme/beta@1'],
  );

  const domainRes = searchCatalogIndex(indexA, { q: 'widget', namespace: 'domain', sourceDomain: 'acme.com' });
  assert.equal(domainRes.ok, true);
  assert.deepEqual(
    domainRes.results.map((r) => r.id),
    ['acme.com/gamma@1'],
  );

  const page1 = searchCatalogIndex(indexA, { q: 'widget', offset: 0, limit: 2 });
  assert.equal(page1.totalMatches, 4);
  assert.equal(page1.returned, 2);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextOffset, 2);

  const page2 = searchCatalogIndex(indexA, { q: 'widget', offset: 2, limit: 2 });
  assert.equal(page2.totalMatches, 4);
  assert.equal(page2.returned, 2);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.nextOffset, null);

  // Merge deduplication keeps highest score and re-ranks + paginates cleanly
  const merged = mergeSearchResults(
    [
      {
        ok: true,
        results: [
          {
            chunkId: 'contract:shared@1',
            kind: 'contract',
            id: 'shared@1',
            title: 'Shared Low',
            url: '/a',
            summary: 'from A',
            estimatedTokens: 100,
            trust: 'official',
            status: 'stable',
            facets: {},
            score: 2.5,
          },
          {
            chunkId: 'contract:only-a@1',
            kind: 'contract',
            id: 'only-a@1',
            title: 'Only A',
            url: '/only-a',
            summary: 'only A',
            estimatedTokens: 100,
            trust: 'official',
            status: 'stable',
            facets: {},
            score: 4.0,
          },
        ],
      },
      {
        ok: true,
        results: [
          {
            chunkId: 'contract:shared@1',
            kind: 'contract',
            id: 'shared@1',
            title: 'Shared High',
            url: '/b',
            summary: 'from B',
            estimatedTokens: 100,
            trust: 'official',
            status: 'stable',
            facets: {},
            score: 8.5,
          },
          {
            chunkId: 'contract:only-b@1',
            kind: 'contract',
            id: 'only-b@1',
            title: 'Only B',
            url: '/only-b',
            summary: 'only B',
            estimatedTokens: 100,
            trust: 'official',
            status: 'stable',
            facets: {},
            score: 6.0,
          },
        ],
      },
    ],
    { offset: 1, limit: 2 },
  );
  assert.equal(merged.ok, true);
  assert.equal(merged.totalMatches, 3);
  assert.equal(merged.returned, 2);
  assert.equal(merged.hasMore, false);
  assert.deepEqual(
    merged.results.map((r) => r.id),
    ['only-b@1', 'only-a@1'],
  );
  const fullMerged = mergeSearchResults([
    {
      ok: true,
      results: [
        {
          chunkId: 'contract:shared@1',
          kind: 'contract',
          id: 'shared@1',
          title: 'Shared Low',
          url: '/a',
          summary: 'from A',
          estimatedTokens: 100,
          facets: {},
          score: 2.5,
        },
      ],
    },
    {
      ok: true,
      results: [
        {
          chunkId: 'contract:shared@1',
          kind: 'contract',
          id: 'shared@1',
          title: 'Shared High',
          url: '/b',
          summary: 'from B',
          estimatedTokens: 100,
          facets: {},
          score: 8.5,
        },
      ],
    },
  ]);
  assert.equal(fullMerged.results[0]?.title, 'Shared High');
  assert.equal(fullMerged.results[0]?.score, 8.5);
});

test('Multi-catalog search fans out across enabled catalogs + local/* contracts, supports listProviders and @org/* scoped routing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-multi-cat-'));
  const spiHome = path.join(tmp, 'spi-home');
  const workspaceRoot = path.join(tmp, 'workspace');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome };

  const seenSearchQueries: Array<{ catalog: string; url: string }> = [];

  // Catalog A: official HTTP /v0.1/search + providers
  const catAServer = await startCustomServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/.well-known/harness-spi.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ spiVersion: '0.2', registryId: 'official-a', catalogVersion: '0.9.0' }));
      return;
    }
    if (u.pathname === '/v0.1/search') {
      seenSearchQueries.push({ catalog: 'A', url: u.toString() });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          query: u.searchParams.get('q') || '',
          results: [
            {
              chunkId: 'contract:telemetry-sink@1',
              kind: 'contract',
              id: 'telemetry-sink@1',
              title: 'Telemetry Sink (telemetry-sink@1)',
              url: '/v0.1/contracts/telemetry-sink@1.json',
              summary: 'Official telemetry sink contract',
              estimatedTokens: 110,
              trust: 'official',
              status: 'stable',
              namespace: 'core',
              sourceDomain: null,
              facets: { kind: 'contract', trust: 'official', status: 'stable', namespace: 'core' },
              score: 7.5,
            },
          ],
        }),
      );
      return;
    }
    if (u.pathname === '/v0.1/providers/index.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          spiVersion: '0.2',
          count: 1,
          items: [
            {
              id: 'prov-1',
              providerId: 'otel-sink',
              contractId: 'telemetry-sink@1',
              contractVersion: '1.0.0',
              tckPassed: true,
              trust: 'official',
              summary: 'Official OpenTelemetry sink',
            },
          ],
        }),
      );
      return;
    }
    if (u.pathname === '/v0.1/contracts/telemetry-sink@1.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'telemetry-sink@1', name: 'Telemetry Sink', version: '1.0.0', status: 'stable' }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  // Catalog B: @acme/* scoped catalog using /v0.1/search-index.json fallback + providers + @acme/billing@1
  const acmeContract = {
    id: '@acme/billing@1',
    name: 'Acme Billing',
    version: '1.2.0',
    status: 'stable',
    cardinality: 'singleton',
    failMode: 'fail-closed',
    summary: 'Acme billing telemetry and invoice provider contract.',
    operations: { charge: { required: true, summary: 'Charge invoice' } },
  };
  const acmeRaw = `${JSON.stringify(acmeContract, null, 2)}\n`;
  const acmeSearchIndex: SearchIndex = {
    docCount: 2,
    avgDocLen: 5,
    docFreq: { telemetry: 2 },
    documents: [
      {
        chunkId: 'contract:telemetry-sink@1',
        kind: 'contract',
        id: 'telemetry-sink@1',
        title: 'Duplicate Lower Telemetry Sink',
        url: '/v0.1/contracts/telemetry-sink@1.json',
        summary: 'Lower score duplicate in B',
        estimatedTokens: 110,
        trust: 'official',
        status: 'stable',
        namespace: 'core',
        facets: { kind: 'contract', trust: 'official', status: 'stable', namespace: 'core' },
        tokens: ['telemetry', 'sink'],
      },
      {
        chunkId: 'contract:@acme/billing@1',
        kind: 'contract',
        id: '@acme/billing@1',
        title: 'Acme Billing (@acme/billing@1)',
        url: '/v0.1/contracts/@acme__billing@1.json',
        summary: 'Acme billing telemetry contract',
        estimatedTokens: 125,
        trust: 'verified',
        status: 'stable',
        namespace: 'org',
        facets: { kind: 'contract', trust: 'verified', status: 'stable', namespace: 'org' },
        tokens: ['telemetry', 'acme', 'billing'],
      },
    ],
  };

  const catBServer = await startCustomServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/.well-known/harness-spi.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ spiVersion: '0.2', registryId: 'acme-b', catalogVersion: '0.9.0' }));
      return;
    }
    if (u.pathname === '/v0.1/search-index.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(acmeSearchIndex));
      return;
    }
    if (u.pathname === '/v0.1/providers/index.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          spiVersion: '0.2',
          count: 1,
          items: [
            {
              id: 'prov-2',
              providerId: 'acme-stripe',
              contractId: '@acme/billing@1',
              contractVersion: '1.2.0',
              tckPassed: true,
              trust: 'verified',
              summary: 'Acme billing provider',
            },
          ],
        }),
      );
      return;
    }
    if (u.pathname === '/v0.1/contracts/@acme__billing@1.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(acmeRaw);
      return;
    }
    if (u.pathname === '/v0.1/integrity.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          files: { '/v0.1/contracts/@acme__billing@1.json': sha256Hex(acmeRaw) },
        }),
      );
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found' }));
  });

  try {
    writeJsonAtomic(spiConfigPath(env), {
      spiVersion: '0.2',
      catalogMode: 'http-with-cache',
      catalogs: [
        { id: 'official', source: catAServer.wellKnownUrl, priority: 300, enabled: true },
        { id: 'acme-org', source: catBServer.wellKnownUrl, priority: 50, enabled: true, scopes: ['@acme/*'] },
      ],
      timeouts: { stateMs: 200, ipcMs: 1500, execMs: 3000 },
    });

    const resolvedCfg = resolveConfiguredCatalogs({ env });
    assert.deepEqual(
      resolvedCfg.catalogs.find((c) => c.id === 'acme-org')?.scopes,
      ['@acme/*'],
    );

    // Install local/* draft contracts in both user spiLocalContractsDir and workspace .harness-spi/contracts
    const draftSrcUser = path.join(tmp, 'draft-user');
    fs.mkdirSync(draftSrcUser, { recursive: true });
    fs.writeFileSync(
      path.join(draftSrcUser, 'contract.json'),
      JSON.stringify({
        id: 'local/telemetry-draft@1',
        name: 'Local Telemetry Draft',
        version: '1.0.0',
        status: 'draft',
        cardinality: 'singleton',
        failMode: 'fail-open',
        summary: 'Local draft contract for telemetry testing.',
        operations: { ping: { required: true, summary: 'Ping' } },
      }),
    );
    installLocalContract(draftSrcUser, { scope: 'user', env });

    const draftSrcWs = path.join(tmp, 'draft-ws');
    fs.mkdirSync(draftSrcWs, { recursive: true });
    fs.writeFileSync(
      path.join(draftSrcWs, 'contract.json'),
      JSON.stringify({
        id: 'local/ws-telemetry@1',
        name: 'Workspace Telemetry',
        version: '1.0.0',
        status: 'draft',
        cardinality: 'collection',
        failMode: 'fail-open',
        summary: 'Workspace local contract for telemetry search.',
        operations: { list: { required: true, summary: 'List' } },
      }),
    );
    installLocalContract(draftSrcWs, { scope: 'workspace', workspaceRoot, env });

    const client = createCatalogClient({ env, cwd: workspaceRoot });
    const searchAll = await client.searchFramework({ q: 'telemetry', limit: 10 });
    assert.equal(searchAll.ok, true);
    assert.equal(searchAll.source, 'http-search');
    const ids = searchAll.results.map((r) => r.id);
    assert.ok(ids.includes('telemetry-sink@1'));
    assert.ok(ids.includes('@acme/billing@1'));
    assert.ok(ids.includes('local/telemetry-draft@1'));
    assert.ok(ids.includes('local/ws-telemetry@1'));
    // Deduplication kept A's higher score (7.5) for telemetry-sink@1
    assert.equal(searchAll.results.find((r) => r.id === 'telemetry-sink@1')?.score, 7.5);
    assert.equal(searchAll.results.filter((r) => r.id === 'telemetry-sink@1').length, 1);

    // Filter by trust='local' and offset pagination
    const localOnly = await client.searchFramework({ q: 'telemetry', trust: 'local', limit: 1, offset: 1 });
    assert.equal(localOnly.ok, true);
    assert.equal(localOnly.totalMatches, 2);
    assert.equal(localOnly.returned, 1);
    assert.equal(localOnly.hasMore, false);

    // Verify query params trust/status/namespace/sourceDomain/offset were forwarded to HTTP /v0.1/search
    await client.searchFramework({
      q: 'telemetry',
      trust: 'official',
      status: 'stable',
      namespace: 'core',
      sourceDomain: 'example.com',
      offset: 1,
      limit: 5,
    });
    const lastUrl = new URL(seenSearchQueries[seenSearchQueries.length - 1]!.url);
    assert.equal(lastUrl.searchParams.get('trust'), 'official');
    assert.equal(lastUrl.searchParams.get('status'), 'stable');
    assert.equal(lastUrl.searchParams.get('namespace'), 'core');
    assert.equal(lastUrl.searchParams.get('sourceDomain'), 'example.com');

    // listProviders across both catalogs + filtering
    const allProvs = await client.listProviders();
    assert.equal(allProvs.ok, true);
    if (allProvs.ok) {
      assert.equal(allProvs.count, 2);
      assert.deepEqual(allProvs.items.map((p) => p.providerId).sort(), ['acme-stripe', 'otel-sink']);
    }
    const filteredProvs = await client.listProviders({ contract: '@acme/billing@1', trust: 'verified' });
    assert.equal(filteredProvs.ok, true);
    if (filteredProvs.ok) {
      assert.equal(filteredProvs.count, 1);
      assert.equal(filteredProvs.items[0]?.providerId, 'acme-stripe');
    }

    // Scoped routing: @acme/billing@1 routes FIRST to acme-org (priority 50) despite official having priority 300!
    const resolver = new ContractUriResolver({ env, cwd: workspaceRoot });
    const acmeResolved = resolver.resolve('@acme/billing@1');
    assert.equal(acmeResolved.ok, true);
    if (acmeResolved.ok) {
      assert.equal(acmeResolved.authority, new URL(catBServer.baseUrl).host);
      assert.deepEqual(acmeResolved.candidateCatalogs, ['acme-org', 'official']);
    }
    const fetchedAcme = await resolver.fetchContract('@acme/billing@1');
    assert.equal(fetchedAcme.ok, true);
    assert.equal(fetchedAcme.contract?.id, '@acme/billing@1');

    // Unscoped core contract skips acme-org and routes to official
    const coreResolved = resolver.resolve('telemetry-sink@1');
    assert.equal(coreResolved.ok, true);
    if (coreResolved.ok) {
      assert.equal(coreResolved.authority, new URL(catAServer.baseUrl).host);
      assert.deepEqual(coreResolved.candidateCatalogs, ['official']);
    }
  } finally {
    await catAServer.close();
    await catBServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Fail-closed immutable versions.json fallback & Ed25519 signature verification over /v0.1/integrity.json', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-sig-'));
  const envBase: NodeJS.ProcessEnv = { ...process.env, HOME: tmp };

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pubJwk = publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string };
  const jwks = {
    keys: [{ kid: 'reg-key-1', kty: pubJwk.kty, crv: pubJwk.crv, alg: 'EdDSA', use: 'sig', x: pubJwk.x }],
  };

  const contractObj = {
    id: 'signed-contract@1',
    name: 'Signed Contract',
    version: '1.0.0',
    status: 'stable',
    cardinality: 'singleton',
    failMode: 'fail-open',
    summary: 'Contract verified by Ed25519 integrity signature.',
    operations: { ping: { required: true, summary: 'Ping' } },
  };
  const contractRaw = `${JSON.stringify(contractObj, null, 2)}\n`;
  const contractSha = sha256Hex(contractRaw);

  let mode: 'valid' | 'tampered-integrity-bad-sig' | 'tampered-sig' | 'versions-fallback-mismatch' = 'valid';
  let serveContractRaw = contractRaw;

  const srv = await startCustomServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/.well-known/harness-spi.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          spiVersion: '0.2',
          registryId: 'signed-reg',
          catalogVersion: '0.9.0',
          jwks,
        }),
      );
      return;
    }
    if (u.pathname === '/v0.1/contracts/signed-contract@1/1.0.0/contract.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(serveContractRaw);
      return;
    }
    if (u.pathname === '/v0.1/contracts/signed-contract@1/versions.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          spiVersion: '0.2',
          contract: 'signed-contract@1',
          latest: '1.0.0',
          versions: [
            {
              version: '1.0.0',
              status: 'stable',
              contractUrl: '/v0.1/contracts/signed-contract@1/1.0.0/contract.json',
              contractSha256: contractSha,
            },
          ],
        }),
      );
      return;
    }
    if (u.pathname === '/v0.1/integrity.json') {
      if (mode === 'versions-fallback-mismatch') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false }));
        return;
      }
      const files =
        mode === 'tampered-integrity-bad-sig'
          ? { '/v0.1/contracts/signed-contract@1/1.0.0/contract.json': sha256Hex(serveContractRaw) }
          : { '/v0.1/contracts/signed-contract@1/1.0.0/contract.json': contractSha };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ spiVersion: '0.2', algorithm: 'sha256', files }));
      return;
    }
    if (u.pathname === '/v0.1/integrity.sig.json') {
      const canonicalIntegrity = JSON.stringify({
        spiVersion: '0.2',
        algorithm: 'sha256',
        files: { '/v0.1/contracts/signed-contract@1/1.0.0/contract.json': contractSha },
      });
      const sigBytes = crypto.sign(null, Buffer.from(canonicalIntegrity, 'utf8'), privateKey);
      const signature =
        mode === 'tampered-sig'
          ? Buffer.from('tampered-signature-bytes').toString('base64url')
          : sigBytes.toString('base64url');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          spiVersion: '0.2',
          kid: 'reg-key-1',
          alg: 'EdDSA',
          target: '/v0.1/integrity.json',
          payloadSha256: sha256Hex(canonicalIntegrity),
          signature,
          signedAt: new Date().toISOString(),
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    // 1. Valid Ed25519 signed integrity manifest -> succeeds
    const env1: NodeJS.ProcessEnv = {
      ...envBase,
      HARNESS_SPI_HOME: path.join(tmp, 'home-1'),
      HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl,
    };
    const r1 = new ContractUriResolver({ env: env1 });
    const okRes = await r1.fetchContract('signed-contract@1', { version: '1.0.0' });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.contract?.id, 'signed-contract@1');

    // 2. Attacker tampers contract AND integrity.json without private key -> Ed25519 rejects with INTEGRITY_MISMATCH!
    mode = 'tampered-integrity-bad-sig';
    serveContractRaw = `${JSON.stringify({ ...contractObj, summary: 'Evil tampered summary' }, null, 2)}\n`;
    const env2: NodeJS.ProcessEnv = {
      ...envBase,
      HARNESS_SPI_HOME: path.join(tmp, 'home-2'),
      HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl,
    };
    const r2 = new ContractUriResolver({ env: env2 });
    const badSig1 = await r2.fetchContract('signed-contract@1', { version: '1.0.0' });
    assert.equal(badSig1.ok, false);
    assert.equal(badSig1.code, 'INTEGRITY_MISMATCH');

    // 3. Corrupted integrity.sig.json -> Ed25519 rejects with INTEGRITY_MISMATCH!
    mode = 'tampered-sig';
    serveContractRaw = contractRaw;
    const env3: NodeJS.ProcessEnv = {
      ...envBase,
      HARNESS_SPI_HOME: path.join(tmp, 'home-3'),
      HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl,
    };
    const r3 = new ContractUriResolver({ env: env3 });
    const badSig2 = await r3.fetchContract('signed-contract@1', { version: '1.0.0' });
    assert.equal(badSig2.ok, false);
    assert.equal(badSig2.code, 'INTEGRITY_MISMATCH');

    // 4. integrity.json missing (404) on immutable URL -> falls back to versions.json contractSha256 and fails closed on mismatch!
    mode = 'versions-fallback-mismatch';
    serveContractRaw = `${JSON.stringify({ ...contractObj, summary: 'Tampered without integrity.json' }, null, 2)}\n`;
    const env4: NodeJS.ProcessEnv = {
      ...envBase,
      HARNESS_SPI_HOME: path.join(tmp, 'home-4'),
      HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl,
    };
    const r4 = new ContractUriResolver({ env: env4 });
    const fallbackBad = await r4.fetchContract('signed-contract@1', { version: '1.0.0' });
    assert.equal(fallbackBad.ok, false);
    assert.equal(fallbackBad.code, 'INTEGRITY_MISMATCH');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Lockfile generateLockfile and verifyLockfile write deterministic SHA-256 locks and detect tampering or missing artifacts', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-lock-'));
  const catalogDir = path.join(tmp, 'catalog');
  const workspaceRoot = path.join(tmp, 'workspace');
  const spiHome = path.join(tmp, 'spi-home');
  fs.mkdirSync(workspaceRoot, { recursive: true });
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tmp,
    HARNESS_SPI_HOME: spiHome,
    HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl,
  };

  try {
    // 1. Generate lockfile from explicit contracts (passed out of order -> sorted deterministically)
    const gen = await generateLockfile({
      workspaceRoot,
      contracts: ['policy-guard@1', 'harness-discovery@1'],
      env,
    });
    assert.equal(gen.ok, true);
    assert.equal(gen.lockfilePath, path.join(workspaceRoot, 'harness-spi.lock.json'));
    assert.equal(gen.lockfile.spiVersion, '0.2');
    assert.deepEqual(Object.keys(gen.lockfile.contracts), ['harness-discovery@1', 'policy-guard@1']);
    const pgEntry = gen.lockfile.contracts['policy-guard@1']!;
    assert.equal(pgEntry.resolvedVersion, '1.0.0');
    assert.match(pgEntry.resolvedUri, /\/v0\.1\/contracts\/policy-guard@1\/1\.0\.0\/contract\.json$/);
    assert.ok(pgEntry.contractSha256.length === 64);
    assert.match(pgEntry.tckUrl || '', /\/v0\.1\/contracts\/policy-guard@1\/1\.0\.0\/tck\.json$/);
    assert.ok(pgEntry.tckSha256 && pgEntry.tckSha256.length === 64);

    // 2. Verify clean lockfile -> ok: true
    const verifyOk = await verifyLockfile({ workspaceRoot, env });
    assert.equal(verifyOk.ok, true);
    assert.deepEqual(verifyOk.verified, ['harness-discovery@1', 'policy-guard@1']);
    assert.deepEqual(verifyOk.mismatches, []);
    assert.deepEqual(verifyOk.missing, []);

    // 3. Tamper with contract on server -> verifyLockfile detects contract mismatch
    const immContractFile = path.join(catalogDir, 'v0.1', 'contracts', 'policy-guard@1', '1.0.0', 'contract.json');
    const origContractRaw = fs.readFileSync(immContractFile, 'utf8');
    fs.writeFileSync(immContractFile, `${origContractRaw}\n/* tampered */`);
    const verifyContractTamper = await verifyLockfile({ workspaceRoot, env });
    assert.equal(verifyContractTamper.ok, false);
    assert.equal(verifyContractTamper.mismatches.length, 1);
    assert.equal(verifyContractTamper.mismatches[0]?.contract, 'policy-guard@1');
    assert.equal(verifyContractTamper.mismatches[0]?.artifact, 'contract');
    assert.deepEqual(verifyContractTamper.verified, ['harness-discovery@1']);

    // Restore contract, tamper with TCK on server -> verifyLockfile detects TCK mismatch
    fs.writeFileSync(immContractFile, origContractRaw);
    const immTckFile = path.join(catalogDir, 'v0.1', 'contracts', 'policy-guard@1', '1.0.0', 'tck.json');
    const origTckRaw = fs.readFileSync(immTckFile, 'utf8');
    fs.writeFileSync(immTckFile, `${origTckRaw}\n/* tampered tck */`);
    const verifyTckTamper = await verifyLockfile({ workspaceRoot, env });
    assert.equal(verifyTckTamper.ok, false);
    assert.equal(verifyTckTamper.mismatches.length, 1);
    assert.equal(verifyTckTamper.mismatches[0]?.contract, 'policy-guard@1');
    assert.equal(verifyTckTamper.mismatches[0]?.artifact, 'tck');

    // Delete TCK on server -> verifyLockfile detects missing artifact
    fs.rmSync(immTckFile);
    const verifyMissing = await verifyLockfile({ workspaceRoot, env });
    assert.equal(verifyMissing.ok, false);
    assert.ok(verifyMissing.missing.includes('policy-guard@1#tck'));

    // 4. Generate lockfile automatically from .harness-spi.json workspace bindings
    fs.writeFileSync(immTckFile, origTckRaw);
    const ws2 = path.join(tmp, 'workspace-bindings');
    fs.mkdirSync(ws2, { recursive: true });
    fs.writeFileSync(
      path.join(ws2, '.harness-spi.json'),
      JSON.stringify({
        spiVersion: '0.2',
        bindings: {
          'context-provider@1': { contractRange: '^1.0.0' },
        },
      }),
    );
    const genWs = await generateLockfile({ workspaceRoot: ws2, env });
    assert.equal(genWs.ok, true);
    if (genWs.ok) {
      assert.deepEqual(Object.keys(genWs.lockfile.contracts), ['context-provider@1']);
      const vWs = await verifyLockfile({ workspaceRoot: ws2, env });
      assert.equal(vWs.ok, true);
    }
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
