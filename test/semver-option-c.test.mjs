import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCatalog } from '../catalog/build-catalog.mjs';
import { runCliAction } from '../lib/cli-core.mjs';
import { bindContract, createSpiContainer, registerProvider } from '../lib/container.mjs';
import { diffContracts, initContractScaffold, lintContract } from '../lib/contracts-lifecycle.mjs';
import { liteSatisfiesSemver, resolveLiteSingleton } from '../lib/lite.mjs';
import { classifyContractNamespace, contractToEnvVar, isValidContractId } from '../lib/paths.mjs';
import {
  channelToDefaultRange,
  channelToDefaultVersion,
  compareSemver,
  contractVersionMatchesChannel,
  maxSatisfying,
  parseContractRef,
  parseSemver,
  satisfiesSemver,
  semverEpoch,
} from '../lib/semver.mjs';
import { runTckVerification } from '../lib/tck.mjs';
import { startCatalogServer } from '../server/node-server.mjs';

function makeTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-spi-semver-'));
  return { dir, env: { ...process.env, HOME: dir, HARNESS_SPI_HOME: path.join(dir, '.config', 'harness-spi') } };
}

test('Option C SemVer core: parser, precedence, epoch channels, ranges, and prerelease safety', () => {
  assert.equal(semverEpoch('1.2.3'), '1');
  assert.equal(semverEpoch('2.0.0-rc.1'), '2');
  assert.equal(semverEpoch('0.2.4'), '0.2');
  assert.equal(semverEpoch('0.0.1'), '0.0');

  assert.equal(isValidContractId('harness-discovery@1'), true);
  assert.equal(isValidContractId('acme.com/memory@0.2'), true);
  assert.equal(isValidContractId('@acme/proto@0.0'), true);
  assert.equal(isValidContractId('acme.com/memory@0'), false);
  assert.equal(isValidContractId('acme.com/memory@1.2.0'), false);

  const nsPre = classifyContractNamespace('acme.com/memory@0.2');
  assert.equal(nsPre.tier, 'domain');
  assert.equal(nsPre.owner, 'acme.com');
  assert.equal(nsPre.epoch, '0.2');
  assert.equal(nsPre.major, 0);
  assert.equal(nsPre.minor, 2);
  assert.equal(nsPre.preReleaseChannel, true);
  assert.equal(contractToEnvVar('acme.com/memory@0.2'), 'HARNESS_SPI_BIND_ACME_COM_MEMORY_V0_2');
  assert.equal(channelToDefaultVersion('acme.com/memory@0.2'), '0.2.0');
  assert.equal(channelToDefaultRange('acme.com/memory@0.2'), '^0.2.0');

  assert.equal(contractVersionMatchesChannel('harness-discovery@1', '1.4.2'), true);
  assert.equal(contractVersionMatchesChannel('harness-discovery@1', '2.0.0'), false);
  assert.equal(contractVersionMatchesChannel('acme.com/memory@0.2', '0.2.9'), true);
  assert.equal(contractVersionMatchesChannel('acme.com/memory@0.2', '0.3.0'), false);

  // SemVer 2.0.0 precedence including prereleases & build metadata
  assert.ok(compareSemver('1.0.0', '1.0.0-rc.1') > 0);
  assert.ok(compareSemver('1.0.0-beta.11', '1.0.0-beta.2') > 0);
  assert.ok(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta') < 0);
  assert.equal(compareSemver('1.2.3+build.1', '1.2.3+build.2'), 0);
  assert.ok(parseSemver('1.2.3-rc.1+sha.abc'));

  // Ranges & strict prerelease safety
  assert.equal(satisfiesSemver('1.2.0', '^1.1.0'), true);
  assert.equal(satisfiesSemver('1.0.9', '^1.1.0'), false);
  assert.equal(satisfiesSemver('2.0.0', '^1.1.0'), false);
  assert.equal(satisfiesSemver('1.2.5', '~1.2.0'), true);
  assert.equal(satisfiesSemver('1.3.0', '~1.2.0'), false);
  assert.equal(satisfiesSemver('0.2.5', '^0.2.1'), true);
  assert.equal(satisfiesSemver('0.3.0', '^0.2.1'), false);
  assert.equal(satisfiesSemver('1.3.0-rc.1', '^1.0.0'), false);
  assert.equal(satisfiesSemver('1.3.0-rc.1', '^1.3.0-rc.1'), true);
  assert.equal(satisfiesSemver('1.3.0-rc.1', '^1.0.0', { includePrerelease: true }), true);
  assert.equal(satisfiesSemver('1.2.0', '1.0.0 - 1.3.0'), true);
  assert.equal(satisfiesSemver('1.4.0', '1.0.0 || >=1.4.0 <2.0.0'), true);

  assert.equal(maxSatisfying(['1.0.0', '1.2.0', '1.3.0-rc.1', '2.0.0'], '^1.0.0'), '1.2.0');
  assert.deepEqual(parseContractRef('harness-discovery@1.2.0'), {
    contract: 'harness-discovery@1',
    contractVersion: '1.2.0',
    contractRange: '1.2.0',
  });
  assert.deepEqual(parseContractRef('acme.com/memory@^0.2.1'), {
    contract: 'acme.com/memory@0.2',
    contractVersion: null,
    contractRange: '^0.2.1',
  });
});

test('Full & Lite containers filter by contractRange, isolate 0.x channels, and stay backward-compatible with v0.1 descriptors', async () => {
  const { dir, env } = makeTempEnv();

  // Register 1.0.0 (higher priority), 1.2.0 (lower priority), and 1.3.0-rc.1 (prerelease)
  registerProvider(
    {
      contract: 'harness-discovery@1',
      contractVersion: '1.0.0',
      id: 'legacy-v100',
      priority: 200,
      features: ['detect', 'resolve-homes'],
      transport: 'static',
      static: { detect: { detectedIds: ['claude'], harnesses: { claude: { configDir: '~/.claude' } } } },
    },
    { env },
  );
  registerProvider(
    {
      contract: 'harness-discovery@1',
      contractVersion: '1.2.0',
      id: 'modern-v120',
      priority: 100,
      features: ['detect', 'resolve-homes'],
      transport: 'static',
      static: { detect: { detectedIds: ['claude', 'codex'], harnesses: { claude: { configDir: '~/.claude' } } } },
    },
    { env },
  );
  registerProvider(
    {
      contract: 'harness-discovery@1',
      contractVersion: '1.3.0-rc.1',
      id: 'preview-rc',
      priority: 300,
      features: ['detect', 'resolve-homes'],
      transport: 'static',
      static: { detect: { detectedIds: ['antigravity'], harnesses: {} } },
    },
    { env },
  );

  // Rejects mismatched epoch during registration
  assert.throws(() =>
    registerProvider(
      {
        contract: 'acme.com/memory@0.1',
        contractVersion: '0.2.0',
        id: 'bad-epoch',
        transport: 'static',
        static: { query: { ok: true } },
      },
      { env },
    ),
  );

  // Pre-1.0 channel isolation: @0.1 and @0.2 coexist cleanly without collisions
  registerProvider(
    {
      contract: 'acme.com/memory@0.1',
      contractVersion: '0.1.3',
      id: 'mem-v01',
      transport: 'static',
      static: { query: { ok: true, epoch: '0.1' } },
    },
    { env },
  );
  registerProvider(
    {
      contract: 'acme.com/memory@0.2',
      contractVersion: '0.2.1',
      id: 'mem-v02',
      transport: 'static',
      static: { query: { ok: true, epoch: '0.2' } },
    },
    { env },
  );

  const container = createSpiContainer({ env, workspaceRoot: dir });

  // Consumer requiring ^1.1.0 skips legacy-v100 (version-mismatch) AND preview-rc (prerelease safety) -> selects modern-v120!
  const ex = container.explain('harness-discovery@1', { contractRange: '^1.1.0' });
  assert.equal(ex.winners[0].id, 'modern-v120');
  assert.equal(ex.winners[0].contractVersion, '1.2.0');
  assert.equal(ex.candidates.find((c) => c.id === 'legacy-v100').reason, 'version-mismatch');
  assert.equal(ex.candidates.find((c) => c.id === 'preview-rc').reason, 'version-mismatch');

  // Opting into prerelease range selects preview-rc!
  const exRc = container.explain('harness-discovery@1', { contractRange: '^1.3.0-rc.1' });
  assert.equal(exRc.winners[0].id, 'preview-rc');

  // invokeSingleton returns resolved contractVersion
  const callRes = await container.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' }, { contractRange: '^1.1.0' });
  assert.equal(callRes.ok, true);
  assert.equal(callRes.provider, 'modern-v120');
  assert.equal(callRes.contractVersion, '1.2.0');

  // Lite container enforces identical SemVer range semantics with zero external deps!
  assert.equal(liteSatisfiesSemver('1.2.0', '^1.1.0'), true);
  assert.equal(liteSatisfiesSemver('1.3.0-rc.1', '^1.0.0'), false);
  const lite = resolveLiteSingleton('harness-discovery@1', { env, contractRange: '^1.1.0', requiredFeatures: ['detect'] });
  assert.equal(lite.provider.descriptor.id, 'modern-v120');
  assert.equal(lite.provider.contractVersion, '1.2.0');

  // User binding contractRange also constrains selection
  bindContract('harness-discovery@1', { contractRange: '>=1.2.0 <2.0.0', env });
  const exBound = container.explain('harness-discovery@1');
  assert.equal(exBound.winners[0].id, 'modern-v120');

  // Pre-1.0 channel calls stay completely isolated
  const m1 = await container.invokeSingleton('acme.com/memory@0.1', 'query', {}, { contractRange: '^0.1.0' });
  const m2 = await container.invokeSingleton('acme.com/memory@0.2', 'query', {}, { contractRange: '^0.2.0' });
  assert.equal(m1.result.epoch, '0.1');
  assert.equal(m2.result.epoch, '0.2');
});

test('Exact-version TCK pinning, versions.json endpoint, and 0.x lifecycle lint/diff', async () => {
  const { dir, env } = makeTempEnv();
  const catalogDir = path.join(dir, 'catalog');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const httpEnv = { ...env, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  try {
    // 1. versions.json and immutable contract/tck endpoints work over HTTP
    const versRes = await runCliAction('contract.versions', { contract: 'harness-discovery@1' }, { env: httpEnv });
    assert.equal(versRes.ok, true);
    assert.equal(versRes.latest, '1.0.0');
    assert.equal(versRes.versions[0].tckUrl, '/v0.1/contracts/harness-discovery@1/1.0.0/tck.json');

    const immRes = await fetch(`${srv.baseUrl}/v0.1/contracts/harness-discovery@1/1.0.0/tck.json`);
    assert.equal(immRes.status, 200);
    assert.match(immRes.headers.get('cache-control') || '', /immutable/);

    // 2. Ergonomic contract get with range
    const got = await runCliAction('contract.get', { contract: 'harness-discovery@^1.0.0' }, { env: httpEnv });
    assert.equal(got.ok, true);
    assert.equal(got.contract.version, '1.0.0');

    // 3. TCK pins to provider's declared contractVersion & runs contract-version-valid check
    registerProvider(
      {
        contract: 'harness-discovery@1',
        contractVersion: '1.0.0',
        id: 'pinned-static',
        features: ['detect', 'resolve-homes'],
        transport: 'static',
        static: {
          detect: { detectedIds: ['claude'], harnesses: { claude: { configDir: '~/.claude' } } },
        },
      },
      { env: httpEnv },
    );
    const tck = await runTckVerification({ contractId: 'harness-discovery@1', providerId: 'pinned-static', env: httpEnv });
    assert.equal(tck.ok, true);
    assert.equal(tck.contractVersion, '1.0.0');
    assert.equal(tck.tckVersion, '1.0.0');
    assert.equal(tck.tckUrl, '/v0.1/contracts/harness-discovery@1/1.0.0/tck.json');
    assert.equal(tck.checks.find((c) => c.id === 'contract-version-valid').passed, true);

    // 4. Pre-1.0 contract scaffold, lint, and breaking diff (@0.1 -> @0.2)
    const draft1 = initContractScaffold({ contractId: '@acme/memory@0.1', dir: path.join(dir, 'drafts') });
    assert.equal(draft1.contract.version, '0.1.0');
    assert.equal(draft1.contract.status, 'experimental');
    assert.equal(lintContract({ contract: draft1.contract, tck: draft1.tck }).ok, true);

    // Mismatched version fails lint
    const badLint = lintContract({ contract: { ...draft1.contract, version: '0.2.0' }, tck: draft1.tck });
    assert.equal(badLint.ok, false);

    // Breaking change on 0.1.x fails on 0.1.1, succeeds when bumped to @0.2 (0.2.0)
    const brokenSameChannel = {
      ...draft1.contract,
      version: '0.1.1',
      operations: { search: draft1.contract.operations.query },
    };
    assert.equal(diffContracts(draft1.contract, brokenSameChannel).ok, false);

    const brokenNextChannel = {
      ...draft1.contract,
      id: '@acme/memory@0.2',
      version: '0.2.0',
      operations: { search: draft1.contract.operations.query },
    };
    assert.equal(diffContracts(draft1.contract, brokenNextChannel).ok, true);
  } finally {
    await srv.close();
  }
});
