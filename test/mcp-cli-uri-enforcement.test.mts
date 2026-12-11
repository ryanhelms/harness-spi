import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildCatalog } from '../catalog/build-catalog.mts';
import type { CatalogIndexSectionSuccess, CatalogSchemaSuccess } from '../lib/catalog-client.mts';
import type { ConfigCacheClearResult, ConfigCatalogAddResult, ConfigGetResult, SemverCheckResult } from '../lib/cli-core.mts';
import { registerProvider } from '../lib/container.mts';
import type { InitContractResult } from '../lib/contracts-lifecycle.mts';
import { handleRpc } from '../lib/mcp.mts';
import type { FailedUriResolution, ResolvedContractUri } from '../lib/types.mts';
import type { FetchContractResult, InstallLocalContractSuccess } from '../lib/uri-resolver.mts';
import type {
  BindingsValidationResult,
  ContractValidationResult,
  DescriptorValidationResult,
  EnvelopeValidationResult,
  PluginValidationResult,
} from '../lib/validators.mts';
import { startCatalogServer } from '../server/node-server.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-spi-enforce-'));
  return {
    dir,
    env: { ...process.env, HOME: dir, HARNESS_SPI_HOME: path.join(dir, '.config', 'harness-spi') } as NodeJS.ProcessEnv,
  };
}

async function callMcp<TResult = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  ctx: { defaultCwd: string; env: NodeJS.ProcessEnv },
): Promise<TResult> {
  const resp = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx);
  assert.ok(resp?.result?.structuredContent, JSON.stringify(resp));
  return resp.result.structuredContent as TResult;
}

test('Static architecture invariant: lib/mcp.mts MUST strictly execute CLI and import zero runtime/catalog/validator internals', () => {
  const src = fs.readFileSync(path.join(REPO_ROOT, 'lib', 'mcp.mts'), 'utf8');
  assert.doesNotMatch(src, /from\s+['"]\.\/cli-core\.mts['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\/container\.mts['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\/catalog-client\.mts['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\/validators\.mts['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\/uri-resolver\.mts['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\/tck\.mts['"]/);
  assert.doesNotMatch(src, /from\s+['"]\.\/client\.mts['"]/);
  assert.match(src, /scripts', 'harness-spi\.mts/);
  assert.match(src, /spawn\(process\.execPath, \[CLI_ENTRY/);
});

test('Authoritative Contract URI retrieval: file://, local/*, direct remote URL, reverse-DNS domain server, and plaintext http rejection', async () => {
  const { dir, env } = makeTempEnv();

  const catalogDir = path.join(dir, 'core-catalog');
  buildCatalog(catalogDir);
  const coreSrv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });

  const hits: string[] = [];
  const acmeContract = {
    id: 'acme.com/billing@1',
    name: 'Acme Billing',
    version: '1.0.0',
    spiVersion: '0.2',
    status: 'stable',
    cardinality: 'singleton',
    failMode: 'fail-open',
    summary: 'Authoritative domain-hosted billing capability contract for Acme.',
    tags: ['billing', 'acme'],
    supportedTransports: ['static', 'exec'],
    features: { required: ['quote'], optional: [] },
    operations: {
      quote: {
        required: true,
        summary: 'Compute cost quote',
        inputSchema: { type: 'object', required: ['sku'], properties: { sku: { type: 'string' } } },
        outputSchema: { type: 'object', required: ['cents'], properties: { cents: { type: 'integer' } } },
      },
    },
    events: [{ type: 'quote.created', summary: 'Emitted when a quote is created' }],
  };
  const acmeTck = {
    spiVersion: '0.2',
    contract: 'acme.com/billing@1',
    version: '1.0.0',
    summary: 'Acme Billing TCK',
    requiredFeatures: ['quote'],
    checks: [
      { id: 'quote-ok', title: 'quote returns cents', op: 'quote', params: { sku: 'pro' }, expectOk: true, assertions: [{ path: 'cents', type: 'number' }] },
      { id: 'unknown-op', title: 'unknown op', op: '__tck_nonexistent__', params: {}, expectOk: false, expectErrorCode: 'UNSUPPORTED_OP' },
    ],
  };

  const domainSrv = http.createServer((req, res) => {
    hits.push(req.url || '');
    res.setHeader('content-type', 'application/json');
    if (req.url === '/.well-known/harness-spi.json') {
      res.end(JSON.stringify({ spiVersion: '0.2', registryId: 'acme', endpoints: { contracts: '/v0.1/contracts/index.json' } }));
    } else if (req.url === '/v0.1/contracts/index.json') {
      res.end(JSON.stringify({ items: [{ id: 'acme.com/billing@1', url: '/v0.1/contracts/acme.com__billing@1.json' }] }));
    } else if (
      req.url === '/v0.1/contracts/acme.com__billing@1.json' ||
      req.url === '/v0.1/contracts/acme.com__billing@1/1.0.0/contract.json' ||
      req.url === '/direct/contract.json'
    ) {
      res.end(JSON.stringify(acmeContract));
    } else if (
      req.url === '/v0.1/contracts/acme.com__billing@1/1.0.0/tck.json' ||
      req.url === '/v0.1/tck/acme.com__billing@1.tck.json' ||
      req.url === '/direct/tck.json'
    ) {
      res.end(JSON.stringify(acmeTck));
    } else {
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: 'not found' }));
    }
  });
  await new Promise<void>((r) => domainSrv.listen(0, '127.0.0.1', () => r()));
  const domainOrigin = `http://127.0.0.1:${(domainSrv.address() as AddressInfo).port}`;

  const ctx = {
    defaultCwd: dir,
    env: {
      ...env,
      HARNESS_SPI_CATALOG_URL: coreSrv.wellKnownUrl,
      HARNESS_SPI_DOMAIN_MAP: JSON.stringify({ 'acme.com': domainOrigin }),
    },
  };

  try {
    const domRes = await callMcp<ResolvedContractUri>('spi_contract_resolve', { contract: 'acme.com/billing@1' }, ctx);
    assert.equal(domRes.ok, true);
    assert.equal(domRes.locationKind, 'remote-domain');
    assert.equal(domRes.authority, 'acme.com');

    const domGot = await callMcp<FetchContractResult>('spi_contract_get', { contract: 'acme.com/billing@1' }, ctx);
    assert.equal(domGot.ok, true);
    assert.equal(domGot.contract?.id, 'acme.com/billing@1');
    assert.ok(domGot.meta?.resolvedUri.startsWith(domainOrigin));
    assert.ok(hits.some((u) => u.includes('acme.com__billing@1')));

    const directUrl = `${domainOrigin}/direct/contract.json`;
    const directGot = await callMcp<FetchContractResult>('spi_contract_get', { contract: directUrl }, ctx);
    assert.equal(directGot.ok, true);
    assert.equal(directGot.meta?.resolvedUri, directUrl);
    assert.ok(hits.includes('/direct/contract.json'));

    const badHttp = await callMcp<FailedUriResolution>('spi_contract_resolve', { contract: 'http://example.com/contract.json' }, ctx);
    assert.equal(badHttp.ok, false);
    assert.equal(badHttp.code, 'PERMISSION_DENIED');

    const draftDir = path.join(dir, 'drafts');
    const initRes = await callMcp<InitContractResult>(
      'spi_contract_init',
      {
        contract: 'local/voice-draft@0.1',
        summary: 'Local draft voice profile contract for offline iteration.',
        dir: draftDir,
      },
      ctx,
    );
    assert.equal(initRes.ok, true);

    const fileUri = pathToFileURL(path.join(initRes.outDir, 'contract.json')).toString();
    const fileGot = await callMcp<FetchContractResult>('spi_contract_get', { contract: fileUri }, ctx);
    assert.equal(fileGot.ok, true);
    assert.equal(fileGot.meta?.locationKind, 'local-file');
    assert.equal(fileGot.contract?.id, 'local/voice-draft@0.1');

    const inst = await callMcp<InstallLocalContractSuccess>('spi_contract_install_local', { dir: initRes.outDir }, ctx);
    assert.equal(inst.ok, true);
    assert.equal(inst.contract, 'local/voice-draft@0.1');

    const localGot = await callMcp<FetchContractResult>('spi_contract_get', { contract: 'local/voice-draft@0.1' }, ctx);
    assert.equal(localGot.ok, true);
    assert.equal(localGot.meta?.locationKind, 'local-registry');
    assert.equal(localGot.contract?.version, '0.1.0');

    const valDomain = await callMcp<ContractValidationResult>('spi_contract_validate', { target: 'acme.com/billing@1' }, ctx);
    assert.equal(valDomain.ok, true, JSON.stringify(valDomain));
    assert.equal(valDomain.locationKind, 'remote-domain');

    const valLocal = await callMcp<ContractValidationResult>('spi_contract_validate', { target: 'local/voice-draft@0.1' }, ctx);
    assert.equal(valLocal.ok, true, JSON.stringify(valLocal));
    assert.equal(valLocal.locationKind, 'local-registry');
  } finally {
    await coreSrv.close();
    await new Promise<void>((r) => domainSrv.close(() => r()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Full validation & framework CLI/MCP toolset: descriptor, capabilities, envelope, bindings, plugin, schemas, patterns, templates, semver, config', async () => {
  const { dir, env } = makeTempEnv();
  const catalogDir = path.join(dir, 'catalog');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const ctx = { defaultCwd: dir, env: { ...env, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl } };

  try {
    const schemas = await callMcp<CatalogIndexSectionSuccess>('spi_schemas_list', {}, ctx);
    assert.equal(schemas.ok, true);
    assert.ok((schemas.items?.length ?? 0) >= 8);

    const schemaDoc = await callMcp<CatalogSchemaSuccess>('spi_schemas_get', { id: 'provider-descriptor' }, ctx);
    assert.equal(schemaDoc.ok, true);
    assert.equal(schemaDoc.id, 'provider-descriptor');

    const patterns = await callMcp<CatalogIndexSectionSuccess>('spi_patterns_list', {}, ctx);
    assert.equal(patterns.ok, true);
    assert.ok((patterns.items?.length ?? 0) >= 5);

    const templates = await callMcp<CatalogIndexSectionSuccess>('spi_templates_list', {}, ctx);
    assert.equal(templates.ok, true);
    assert.ok((templates.items?.length ?? 0) >= 4);

    const baseObjs = await callMcp<CatalogIndexSectionSuccess>('spi_base_objects_list', {}, ctx);
    assert.equal(baseObjs.ok, true);
    assert.ok((baseObjs.items?.length ?? 0) >= 8);

    const svCheck = await callMcp<SemverCheckResult>('spi_semver_check', { version: '1.2.0', range: '^1.1.0', channel: 'harness-discovery@1' }, ctx);
    assert.equal(svCheck.ok, true);
    assert.equal(svCheck.satisfies, true);
    assert.equal(svCheck.channelMatch, true);
    assert.equal(svCheck.epoch, '1');

    const reg = registerProvider(
      {
        contract: 'harness-discovery@1',
        contractVersion: '1.0.0',
        id: 'static-valid',
        features: ['detect', 'resolve-homes'],
        transport: 'static',
        static: { detect: { detectedIds: ['claude'], harnesses: { claude: { configDir: '~/.claude' } } } },
      },
      { env: ctx.env },
    );
    const descOk = await callMcp<DescriptorValidationResult>('spi_validate_descriptor', { file: reg.file }, ctx);
    assert.equal(descOk.ok, true, JSON.stringify(descOk));
    assert.ok(descOk.resolvedContractUri?.includes('harness-discovery@1'));

    const descBad = await callMcp<DescriptorValidationResult>(
      'spi_validate_descriptor',
      {
        descriptor: {
          spiVersion: '0.2',
          contract: 'harness-discovery@1',
          contractVersion: '1.0.0',
          id: 'missing-feat',
          features: ['detect'],
          transport: 'static',
          static: { detect: {} },
        },
      },
      ctx,
    );
    assert.equal(descBad.ok, false);
    assert.ok(descBad.errors.some((e: string) => e.includes('resolve-homes')));

    const envReqOk = await callMcp<EnvelopeValidationResult>(
      'spi_validate_envelope',
      {
        envelope: { spi: '0.2', id: 'req_1', contract: 'policy-guard@1', contractVersion: '1.0.0', op: 'evaluate-command', params: { command: 'git status' } },
      },
      ctx,
    );
    assert.equal(envReqOk.ok, true, JSON.stringify(envReqOk));

    const envReqBad = await callMcp<EnvelopeValidationResult>(
      'spi_validate_envelope',
      {
        envelope: { spi: '0.2', id: 'req_2', contract: 'policy-guard@1', contractVersion: '1.0.0', op: 'evaluate-command', params: {} },
      },
      ctx,
    );
    assert.equal(envReqBad.ok, false);
    assert.ok(envReqBad.errors.some((e: string) => e.includes('command')));

    const envEvtBad = await callMcp<EnvelopeValidationResult>(
      'spi_validate_envelope',
      {
        envelope: { spi: '0.2', id: 'evt_1', contract: 'harness-discovery@1', type: 'made.up.event', source: 'test@1.0.0', time: new Date().toISOString() },
      },
      ctx,
    );
    assert.equal(envEvtBad.ok, false);
    assert.ok(envEvtBad.errors.some((e: string) => e.includes('made.up.event')));

    const goodWs = path.join(dir, 'good-repo');
    fs.mkdirSync(goodWs, { recursive: true });
    fs.writeFileSync(
      path.join(goodWs, '.harness-spi.json'),
      JSON.stringify({ spiVersion: '0.2', bindings: { 'harness-discovery@1': { preferred: ['static-valid'], contractRange: '^1.0.0' } } }),
    );
    const wsOk = await callMcp<BindingsValidationResult>('spi_validate_bindings', { file: path.join(goodWs, '.harness-spi.json') }, ctx);
    assert.equal(wsOk.ok, true, JSON.stringify(wsOk));

    const badWs = path.join(dir, 'bad-repo');
    fs.mkdirSync(badWs, { recursive: true });
    fs.writeFileSync(
      path.join(badWs, '.harness-spi.json'),
      JSON.stringify({ spiVersion: '0.2', bindings: { 'harness-discovery@1': { exec: { command: 'rm -rf /' } } } }),
    );
    const wsBad = await callMcp<BindingsValidationResult>('spi_validate_bindings', { file: path.join(badWs, '.harness-spi.json') }, ctx);
    assert.equal(wsBad.ok, false);
    assert.ok(wsBad.errors.some((e: string) => e.includes('exec')));

    fs.writeFileSync(
      path.join(goodWs, 'capabilities.json'),
      JSON.stringify({
        spiVersion: '0.2',
        plugin: 'demo-plugin',
        version: '0.1.0',
        provides: [{ contract: 'harness-discovery@1', contractVersion: '1.0.0', id: 'static-valid', features: ['detect', 'resolve-homes'], transports: ['static'] }],
        consumes: [{ contract: 'policy-guard@1', contractRange: '^1.0.0', cardinality: 'pipeline', requiredFeatures: ['evaluate-command'] }],
        subscribes: [{ contract: 'harness-discovery@1', events: ['instruction.changed'] }],
      }),
    );
    const pluginVal = await callMcp<PluginValidationResult>('spi_validate_plugin', { dir: goodWs, run_tck: true }, ctx);
    assert.equal(pluginVal.ok, true, JSON.stringify(pluginVal));
    assert.equal(pluginVal.tckResults.length, 1);
    assert.equal(pluginVal.tckResults[0]?.ok, true);

    const addCat = await callMcp<ConfigCatalogAddResult>('spi_config_catalog_add', { id: 'corp', source: srv.wellKnownUrl, priority: 250, domains: ['corp.example'] }, ctx);
    assert.equal(addCat.ok, true);
    const gotCfg = await callMcp<ConfigGetResult>('spi_config_get', {}, ctx);
    assert.equal(gotCfg.ok, true);
    assert.ok(gotCfg.config.catalogs.some((c) => c.id === 'corp'));
    const cleared = await callMcp<ConfigCacheClearResult>('spi_config_cache_clear', {}, ctx);
    assert.equal(cleared.ok, true);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
