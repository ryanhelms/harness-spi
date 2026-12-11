import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  diffContracts,
  initContractScaffold,
  lintContract,
} from '../lib/contracts-lifecycle.mjs';
import { classifyContractNamespace, isValidContractId } from '../lib/paths.mjs';

test('contract namespace classification supports bare core, @org, reverse-DNS domain, local drafts, and 0.x channels', () => {
  assert.deepEqual(classifyContractNamespace('harness-discovery@1'), {
    id: 'harness-discovery@1',
    tier: 'core',
    owner: null,
    name: 'harness-discovery',
    epoch: '1',
    major: 1,
    minor: null,
    preReleaseChannel: false,
  });
  assert.deepEqual(classifyContractNamespace('@acme/ticket-context@2'), {
    id: '@acme/ticket-context@2',
    tier: 'org',
    owner: '@acme',
    name: 'ticket-context',
    epoch: '2',
    major: 2,
    minor: null,
    preReleaseChannel: false,
  });
  assert.deepEqual(classifyContractNamespace('acme.com/deploy-gate@1'), {
    id: 'acme.com/deploy-gate@1',
    tier: 'domain',
    owner: 'acme.com',
    name: 'deploy-gate',
    epoch: '1',
    major: 1,
    minor: null,
    preReleaseChannel: false,
  });
  assert.deepEqual(classifyContractNamespace('local/my-experiment@0.2'), {
    id: 'local/my-experiment@0.2',
    tier: 'local',
    owner: 'local',
    name: 'my-experiment',
    epoch: '0.2',
    major: 0,
    minor: 2,
    preReleaseChannel: true,
  });
  assert.equal(isValidContractId('../escape@1'), false);
  assert.equal(isValidContractId('BadUpper@1'), false);
  assert.equal(isValidContractId('local/bad@0'), false);
});

test('contract init, lint, and SemVer breaking-change diff enforce compatibility rules cleanly', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-life-'));
  try {
    const init = initContractScaffold({
      contractId: '@acme/ticket-context@1',
      cardinality: 'collection',
      summary: 'Fetch issue tracker tickets from Jira, Linear, or GitHub Issues.',
      dir: tmp,
    });
    assert.equal(init.ok, true);
    assert.ok(fs.existsSync(path.join(init.outDir, 'contract.json')));
    assert.ok(fs.existsSync(path.join(init.outDir, 'tck.json')));

    const lintOk = lintContract({ contract: init.contract, tck: init.tck });
    assert.equal(lintOk.ok, true, JSON.stringify(lintOk.errors));

    // Additive minor change (new optional feature + optional operation + event) with bumped 1.1.0 -> OK!
    const minorUpdate = structuredClone(init.contract);
    minorUpdate.version = '1.1.0';
    minorUpdate.features.optional.push('search-tickets');
    minorUpdate.operations.search = {
      required: false,
      feature: 'search-tickets',
      summary: 'Search tickets by keyword.',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
      outputSchema: { type: 'object', required: ['items'], properties: { items: { type: 'array' } } },
    };
    const dMinor = diffContracts(init.contract, minorUpdate);
    assert.equal(dMinor.ok, true);
    assert.equal(dMinor.requiredBump, 'minor');
    assert.equal(dMinor.breaking.length, 0);

    // Breaking change (removing required operation OR adding required input on same 1.x) -> BLOCKED!
    const badBreaking = structuredClone(init.contract);
    badBreaking.version = '1.2.0';
    badBreaking.operations.list.inputSchema.required = ['projectKey'];
    const dBreak = diffContracts(init.contract, badBreaking);
    assert.equal(dBreak.ok, false);
    assert.equal(dBreak.requiredBump, 'major');
    assert.ok(dBreak.breaking.some((b) => b.includes('projectKey')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
