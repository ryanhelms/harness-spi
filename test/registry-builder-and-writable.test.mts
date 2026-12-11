import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCatalogClient } from '../lib/catalog-client.mts';
import {
  buildStaticRegistry,
  exportWorkerTemplate,
  initRegistryScaffold,
  validateStaticRegistry,
  type RegistryVersionsManifest,
} from '../lib/registry-builder.mts';
import {
  exportPublicJwks,
  generateRegistryKeypair,
  signPayload,
  verifyPayloadSignature,
} from '../lib/signing.mts';
import type { ContractSpecification, TckSuite } from '../lib/types.mts';
import { startCatalogServer } from '../server/node-server.mts';
import { WritableFsCatalogStore } from '../server/writable-store.mts';

function makeSampleContract(
  id: string,
  version: string,
  opts: {
    readonly status?: string;
    readonly extraOptionalOp?: boolean;
    readonly breakRemoveOp?: boolean;
  } = {},
): { readonly contract: ContractSpecification; readonly tck: TckSuite } {
  const operations: ContractSpecification['operations'] = opts.breakRemoveOp
    ? {
        ping: {
          required: true,
          summary: 'Ping replacement operation.',
          inputSchema: { type: 'object', properties: {} },
          outputSchema: { type: 'object', required: ['pong'], properties: { pong: { type: 'boolean' } } },
        },
      }
    : {
        query: {
          required: true,
          summary: `Query operation for ${id}.`,
          inputSchema: { type: 'object', properties: { subject: { type: 'string' } } },
          outputSchema: {
            type: 'object',
            required: ['ok'],
            properties: { ok: { type: 'boolean' }, items: { type: 'array', items: { type: 'string' } } },
          },
        },
        ...(opts.extraOptionalOp
          ? {
              inspect: {
                required: false,
                summary: 'Optional inspection endpoint.',
                inputSchema: { type: 'object', properties: {} },
                outputSchema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },
              },
            }
          : {}),
      };

  const contract: ContractSpecification = {
    id,
    name: `Widget Capability ${id}`,
    version,
    spiVersion: '0.2',
    status: opts.status ?? (version.includes('-') ? 'experimental' : 'stable'),
    cardinality: 'singleton',
    failMode: 'fail-open',
    summary: `Contract specification for ${id} at version ${version}.`,
    tags: ['widget', 'test'],
    supportedTransports: ['static', 'exec', 'injected'],
    features: { required: opts.breakRemoveOp ? ['ping'] : ['query'], optional: opts.extraOptionalOp ? ['inspect'] : [] },
    operations,
    events: [],
  };

  const tck: TckSuite = {
    spiVersion: '0.2',
    contract: id,
    version,
    summary: `TCK suite for ${id} v${version}.`,
    requiredFeatures: opts.breakRemoveOp ? ['ping'] : ['query'],
    checks: [
      {
        id: 'primary-check',
        title: 'Primary operation returns ok',
        op: opts.breakRemoveOp ? 'ping' : 'query',
        params: {},
        expectOk: true,
        assertions: [{ path: opts.breakRemoveOp ? 'pong' : 'ok', type: 'boolean' }],
      },
      {
        id: 'unknown-op',
        title: 'Unknown op returns UNSUPPORTED_OP',
        op: '__unknown__',
        params: {},
        expectOk: false,
        expectErrorCode: 'UNSUPPORTED_OP',
      },
    ],
  };

  return { contract, tck };
}

test('Ed25519 signing: generateRegistryKeypair, exportPublicJwks, signPayload, verifyPayloadSignature', () => {
  const kp1 = generateRegistryKeypair('key-primary');
  const kp2 = generateRegistryKeypair();
  assert.equal(kp1.kid, 'key-primary');
  assert.equal(kp1.algorithm, 'Ed25519');
  assert.equal(kp1.publicJwk.kty, 'OKP');
  assert.equal(kp1.publicJwk.crv, 'Ed25519');
  assert.equal(kp1.publicJwk.alg, 'EdDSA');
  assert.match(kp2.kid, /^ed25519-[0-9a-f]{12}$/);

  const jwks = exportPublicJwks([
    { kid: kp1.kid, publicKeyPem: kp1.publicKeyPem },
    { kid: kp2.kid, publicKeyPem: kp2.publicKeyPem },
  ]);
  assert.equal(jwks.keys.length, 2);

  const payload = JSON.stringify({ spiVersion: '0.2', files: { '/a.json': 'abc' } }, null, 2);
  const sig = signPayload(payload, kp1.privateKeyPem, kp1.kid);
  assert.equal(sig.alg, 'EdDSA');
  assert.equal(sig.kid, 'key-primary');
  assert.equal(sig.target, '/v0.1/integrity.json');

  const okRes = verifyPayloadSignature(payload, sig, jwks);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.kid, 'key-primary');

  const tamperedPayload = verifyPayloadSignature(`${payload} `, sig, jwks);
  assert.equal(tamperedPayload.ok, false);

  const wrongKid = verifyPayloadSignature(payload, { ...sig, kid: kp2.kid }, jwks);
  assert.equal(wrongKid.ok, false);

  const missingKid = verifyPayloadSignature(payload, { ...sig, kid: 'unknown-kid' }, jwks);
  assert.equal(missingKid.ok, false);
});

test('Registry builder: initRegistryScaffold, multi-version buildStaticRegistry, validateStaticRegistry, exportWorkerTemplate', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-reg-builder-'));
  try {
    const srcDir = path.join(tmp, 'src-reg');
    const outDir = path.join(tmp, 'out-reg');

    const initRes = initRegistryScaffold({
      dir: srcDir,
      domain: 'acme.com',
      registryId: 'acme-registry',
      name: 'Acme SPI Registry',
      baseUrl: 'https://spi.acme.com',
    });
    assert.equal(initRes.ok, true);
    assert.equal(initRes.sampleContractId, 'acme.com/example@1');
    assert.ok(fs.existsSync(path.join(srcDir, 'registry.json')));
    assert.ok(fs.existsSync(path.join(srcDir, 'contracts', 'acme.com', 'example@1', '1.0.0', 'contract.json')));
    assert.ok(fs.existsSync(path.join(srcDir, 'contracts', 'acme.com', 'example@1', '1.0.0', 'tck.json')));
    assert.ok(fs.existsSync(path.join(srcDir, 'providers')));
    assert.ok(fs.existsSync(path.join(srcDir, 'README.md')));

    // Add second stable version 1.2.0 and higher prerelease 1.3.0-rc.1 for acme.com/example@1
    const v120 = makeSampleContract('acme.com/example@1', '1.2.0', { extraOptionalOp: true });
    const v120Dir = path.join(srcDir, 'contracts', 'acme.com', 'example@1', '1.2.0');
    fs.mkdirSync(v120Dir, { recursive: true });
    fs.writeFileSync(path.join(v120Dir, 'contract.json'), JSON.stringify(v120.contract, null, 2));
    fs.writeFileSync(path.join(v120Dir, 'tck.json'), JSON.stringify(v120.tck, null, 2));

    const v130Rc = makeSampleContract('acme.com/example@1', '1.3.0-rc.1', { extraOptionalOp: true });
    const v130Dir = path.join(srcDir, 'contracts', 'acme.com', 'example@1', '1.3.0-rc.1');
    fs.mkdirSync(v130Dir, { recursive: true });
    fs.writeFileSync(path.join(v130Dir, 'contract.json'), JSON.stringify(v130Rc.contract, null, 2));
    fs.writeFileSync(path.join(v130Dir, 'tck.json'), JSON.stringify(v130Rc.tck, null, 2));

    // Add a prerelease-only channel acme.com/beta-tool@0.1 (0.1.0-alpha.1)
    const beta = makeSampleContract('acme.com/beta-tool@0.1', '0.1.0-alpha.1');
    const betaDir = path.join(srcDir, 'contracts', 'acme.com', 'beta-tool@0.1', '0.1.0-alpha.1');
    fs.mkdirSync(betaDir, { recursive: true });
    fs.writeFileSync(path.join(betaDir, 'contract.json'), JSON.stringify(beta.contract, null, 2));
    fs.writeFileSync(path.join(betaDir, 'tck.json'), JSON.stringify(beta.tck, null, 2));

    // Add provider attestation JSON
    fs.writeFileSync(
      path.join(srcDir, 'providers', 'acme-provider.json'),
      JSON.stringify(
        {
          providerId: 'acme-example-provider',
          contractId: 'acme.com/example@1',
          contractVersion: '1.2.0',
          pluginName: 'acme-plugin',
          pluginVersion: '2.0.0',
          tckPassed: true,
          tckChecksPassed: 2,
          tckChecksTotal: 2,
          summary: 'Official Acme provider implementation.',
        },
        null,
        2,
      ),
    );

    const kp = generateRegistryKeypair('acme-2026');
    const buildRes = buildStaticRegistry({
      dir: srcDir,
      outDir,
      signingKey: { kid: kp.kid, privateKeyPem: kp.privateKeyPem, publicKeyPem: kp.publicKeyPem },
    });
    assert.equal(buildRes.ok, true, buildRes.errors.join('; '));
    assert.equal(buildRes.contracts, 2);
    assert.equal(buildRes.versions, 4);
    assert.equal(buildRes.providers, 1);
    assert.equal(buildRes.signed, true);

    // Floating alias for acme.com/example@1 must select highest stable 1.2.0 (NOT 1.3.0-rc.1)
    const floatingEx = JSON.parse(
      fs.readFileSync(path.join(outDir, 'v0.1', 'contracts', 'acme.com__example@1.json'), 'utf8'),
    ) as ContractSpecification;
    assert.equal(floatingEx.version, '1.2.0');

    const versionsEx = JSON.parse(
      fs.readFileSync(path.join(outDir, 'v0.1', 'contracts', 'acme.com__example@1', 'versions.json'), 'utf8'),
    ) as RegistryVersionsManifest;
    assert.equal(versionsEx.latest, '1.2.0');
    assert.equal(versionsEx.latestStable, '1.2.0');
    assert.deepEqual(
      versionsEx.versions.map((v) => v.version),
      ['1.3.0-rc.1', '1.2.0', '1.0.0'],
    );

    // Prerelease-only channel falls back to 0.1.0-alpha.1
    const floatingBeta = JSON.parse(
      fs.readFileSync(path.join(outDir, 'v0.1', 'contracts', 'acme.com__beta-tool@0.1.json'), 'utf8'),
    ) as ContractSpecification;
    assert.equal(floatingBeta.version, '0.1.0-alpha.1');

    // Integrity covers both floating & immutable paths
    const integrity = JSON.parse(fs.readFileSync(path.join(outDir, 'v0.1', 'integrity.json'), 'utf8')) as {
      files: Record<string, string>;
    };
    assert.ok(integrity.files['/v0.1/contracts/acme.com__example@1.json']);
    assert.ok(integrity.files['/v0.1/contracts/acme.com__example@1/1.0.0/contract.json']);
    assert.ok(integrity.files['/v0.1/contracts/acme.com__example@1/1.2.0/tck.json']);
    assert.ok(integrity.files['/v0.1/providers/index.json']);

    // Search index includes trust, status, namespace, sourceDomain facets
    const searchIdx = JSON.parse(fs.readFileSync(path.join(outDir, 'v0.1', 'search-index.json'), 'utf8')) as {
      documents: Array<{ id: string; kind: string; facets: Record<string, unknown> }>;
    };
    const exDoc = searchIdx.documents.find((d) => d.kind === 'contract' && d.id === 'acme.com/example@1');
    assert.ok(exDoc);
    assert.equal(exDoc.facets.trust, 'verified');
    assert.equal(exDoc.facets.status, 'stable');
    assert.equal(exDoc.facets.namespace, 'domain');
    assert.equal(exDoc.facets.sourceDomain, 'acme.com');

    // Well-known includes jwks + counts + signedIntegrity
    const wellKnown = JSON.parse(fs.readFileSync(path.join(outDir, '.well-known', 'harness-spi.json'), 'utf8')) as {
      jwks?: { keys: Array<{ kid: string }> };
      counts: { contract: number; tck: number; provider: number };
      capabilities: { signedIntegrity: boolean };
    };
    assert.equal(wellKnown.jwks?.keys[0]?.kid, 'acme-2026');
    assert.equal(wellKnown.counts.contract, 2);
    assert.equal(wellKnown.counts.provider, 1);
    assert.equal(wellKnown.capabilities.signedIntegrity, true);

    // Validate passes cleanly
    const valOk = validateStaticRegistry(outDir);
    assert.equal(valOk.ok, true, valOk.errors.join('; '));
    assert.equal(valOk.contractsChecked, 2);
    assert.equal(valOk.versionsChecked, 4);
    assert.equal(valOk.signatureVerified, true);

    // Tampering a contract breaks validateStaticRegistry
    const immFile = path.join(outDir, 'v0.1', 'contracts', 'acme.com__example@1', '1.0.0', 'contract.json');
    const origImm = fs.readFileSync(immFile, 'utf8');
    fs.writeFileSync(immFile, `${origImm}\n`, 'utf8');
    const valTampered = validateStaticRegistry(outDir);
    assert.equal(valTampered.ok, false);
    assert.ok(valTampered.errors.some((e) => e.includes('SHA-256 mismatch')));
    fs.writeFileSync(immFile, origImm, 'utf8');

    // Tampering signature breaks validateStaticRegistry
    const sigFile = path.join(outDir, 'v0.1', 'integrity.sig.json');
    const origSig = fs.readFileSync(sigFile, 'utf8');
    fs.writeFileSync(sigFile, JSON.stringify({ ...JSON.parse(origSig), signature: 'AAAA' }, null, 2));
    const valBadSig = validateStaticRegistry(outDir);
    assert.equal(valBadSig.ok, false);
    assert.equal(valBadSig.signatureVerified, false);

    // Worker template export
    const workerOut = path.join(tmp, 'worker-template');
    const workerRes = exportWorkerTemplate({
      outDir: workerOut,
      domain: 'acme.com',
      registryId: 'acme-edge',
      name: 'Acme Edge Registry',
      baseUrl: 'https://spi.acme.com',
    });
    assert.equal(workerRes.ok, true);
    assert.ok(fs.existsSync(path.join(workerOut, 'wrangler.jsonc')));
    assert.ok(fs.existsSync(path.join(workerOut, 'package.json')));
    assert.ok(fs.existsSync(path.join(workerOut, 'migrations', '0001_init.sql')));
    assert.ok(fs.existsSync(path.join(workerOut, 'worker', 'index.ts')));
    assert.ok(fs.existsSync(path.join(workerOut, 'README.md')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('WritableFsCatalogStore + server/handler.mts + startCatalogServer writable lifecycle', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-writable-srv-'));
  const dataDir = path.join(tmp, 'registry-data');
  const spiHome = path.join(tmp, 'spi-home');
  const adminToken = 'super-secret-admin-token';

  const srv = await startCatalogServer({
    writable: true,
    dataDir,
    adminToken,
    host: '127.0.0.1',
    port: 0,
  });

  try {
    assert.equal(srv.writable, true);
    const store = srv.store as WritableFsCatalogStore;
    const acmeToken = 'pub-acme-token-123';
    store.addPublisher({
      handle: 'acme-bot',
      token: acmeToken,
      allowedPrefixes: ['@acme/'],
      trust: 'community',
    });

    // Ensure publishers.json is never exposed over HTTP
    const pubLeak = await fetch(`${srv.baseUrl}/publishers.json`);
    assert.equal(pubLeak.status, 404);

    // 1. Unauthenticated publish -> 401
    const v100 = makeSampleContract('@acme/widget@1', '1.0.0');
    const unauthResp = await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(v100),
    });
    assert.equal(unauthResp.status, 401);

    // 2. Unauthorized prefix -> 403
    const otherContract = makeSampleContract('@other/tool@1', '1.0.0');
    const forbiddenResp = await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
      body: JSON.stringify(otherContract),
    });
    assert.equal(forbiddenResp.status, 403);

    // 3. Valid publish 1.0.0 -> 201
    const pub100 = await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
      body: JSON.stringify(v100),
    });
    assert.equal(pub100.status, 201);
    const pub100Json = (await pub100.json()) as { ok: boolean; version: string; immutableUrl: string };
    assert.equal(pub100Json.ok, true);
    assert.equal(pub100Json.version, '1.0.0');

    // 4. Duplicate publish 1.0.0 -> 409 immutable
    const dupResp = await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
      body: JSON.stringify(v100),
    });
    assert.equal(dupResp.status, 409);

    // 5. Breaking change on same epoch 1.1.0 -> 422
    const breaking110 = makeSampleContract('@acme/widget@1', '1.1.0', { breakRemoveOp: true });
    const breakResp = await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
      body: JSON.stringify(breaking110),
    });
    assert.equal(breakResp.status, 422);

    // 6. Non-breaking 1.1.0 -> 201, prerelease 1.2.0-rc.1 -> 201, backport 1.0.1 -> 201
    const v110 = makeSampleContract('@acme/widget@1', '1.1.0', { extraOptionalOp: true });
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
          body: JSON.stringify(v110),
        })
      ).status,
      201,
    );
    const v120Rc = makeSampleContract('@acme/widget@1', '1.2.0-rc.1', { extraOptionalOp: true });
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
          body: JSON.stringify(v120Rc),
        })
      ).status,
      201,
    );
    const v101 = makeSampleContract('@acme/widget@1', '1.0.1');
    assert.equal(
      (
        await fetch(`${srv.baseUrl}/api/v0.1/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
          body: JSON.stringify(v101),
        })
      ).status,
      201,
    );

    // Floating latest must stay 1.1.0 (highest stable, ignoring 1.2.0-rc.1 and backport 1.0.1)
    const floatingAfter = (await (
      await fetch(`${srv.baseUrl}/v0.1/contracts/@acme__widget@1.json`)
    ).json()) as ContractSpecification;
    assert.equal(floatingAfter.version, '1.1.0');

    // 7. Yank 1.1.0 -> floating latest falls back to 1.0.1!
    const yankResp = await fetch(`${srv.baseUrl}/api/v0.1/contracts/@acme__widget@1/1.1.0/yank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
      body: JSON.stringify({ reason: 'Regression in 1.1.0' }),
    });
    assert.equal(yankResp.status, 200);
    const yankJson = (await yankResp.json()) as { ok: boolean; latest: string; latestStable: string };
    assert.equal(yankJson.ok, true);
    assert.equal(yankJson.latest, '1.0.1');
    assert.equal(yankJson.latestStable, '1.0.1');

    const floatingAfterYank = (await (
      await fetch(`${srv.baseUrl}/v0.1/contracts/@acme__widget@1.json`)
    ).json()) as ContractSpecification;
    assert.equal(floatingAfterYank.version, '1.0.1');

    // 8. Deprecate contract channel
    const depResp = await fetch(`${srv.baseUrl}/api/v0.1/contracts/@acme__widget@1/deprecate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ reason: 'Superseded by v2', replacementId: '@acme/widget@2' }),
    });
    assert.equal(depResp.status, 200);
    const depFloating = (await (
      await fetch(`${srv.baseUrl}/v0.1/contracts/@acme__widget@1.json`)
    ).json()) as ContractSpecification & { deprecated?: boolean; replacementId?: string };
    assert.equal(depFloating.status, 'deprecated');
    assert.equal(depFloating.deprecated, true);
    assert.equal(depFloating.replacementId, '@acme/widget@2');

    // 9. Register & list provider attestations
    const provResp = await fetch(`${srv.baseUrl}/api/v0.1/providers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${acmeToken}` },
      body: JSON.stringify({
        providerId: 'acme-widget-exec',
        contractId: '@acme/widget@1',
        contractVersion: '1.0.1',
        pluginName: 'acme-widget',
        pluginVersion: '0.4.0',
        tckPassed: true,
        tckChecksPassed: 2,
        tckChecksTotal: 2,
        summary: 'Acme widget exec provider.',
      }),
    });
    assert.equal(provResp.status, 201);

    const provList = (await (
      await fetch(`${srv.baseUrl}/api/v0.1/providers?contract=@acme/widget@1&tckPassed=true`)
    ).json()) as { ok: boolean; count: number; items: Array<{ providerId: string; tckPassed: boolean }> };
    assert.equal(provList.ok, true);
    assert.equal(provList.count, 1);
    assert.equal(provList.items[0]?.providerId, 'acme-widget-exec');

    const provIdx = (await (await fetch(`${srv.baseUrl}/v0.1/providers/index.json`)).json()) as {
      count: number;
      items: Array<{ providerId: string }>;
    };
    assert.equal(provIdx.count, 1);

    // 10. Live feed contains publish/yank/deprecate/provider events
    const feed = (await (await fetch(`${srv.baseUrl}/v0.1/feed.json`)).json()) as {
      ok: boolean;
      items: Array<{ event_type: string }>;
    };
    assert.equal(feed.ok, true);
    const eventTypes = new Set(feed.items.map((e) => e.event_type));
    assert.ok(eventTypes.has('contract.published'));
    assert.ok(eventTypes.has('contract.yanked'));
    assert.ok(eventTypes.has('contract.deprecated'));
    assert.ok(eventTypes.has('provider.attested'));

    // 11. SpiCatalogClient works end-to-end with SHA-256 integrity verification against writable server
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: tmp,
      HARNESS_SPI_HOME: spiHome,
      HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl,
    };
    const client = createCatalogClient({ env });
    const disc = await client.discoverCatalogs();
    assert.equal(disc.ok, true);
    assert.equal(disc.contracts.length, 1);

    const fetched = await client.getContract('@acme/widget@1');
    assert.equal(fetched.ok, true);
    assert.equal(fetched.contract?.version, '1.0.1');

    const vers = await client.getContractVersions('@acme/widget@1');
    assert.equal(vers.ok, true);
    assert.equal(vers.latest, '1.0.1');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
