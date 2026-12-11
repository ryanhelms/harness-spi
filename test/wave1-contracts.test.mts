import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCatalog } from '../catalog/build-catalog.mts';
import { CONTRACTS } from '../catalog/src/contracts.mts';
import { TCK_SUITES } from '../catalog/src/tck.mts';
import { ExecProviderBase, type SpiOperationHandlers } from '../lib/client.mts';
import { registerProvider } from '../lib/container.mts';
import { lintContract } from '../lib/contracts-lifecycle.mts';
import { runTckVerification } from '../lib/tck.mts';
import type { AgentMessagingV1, ContractOperationSpec, ExecTransportConfig } from '../lib/types.mts';
import { SpiValidator } from '../lib/validators.mts';
import { startCatalogServer } from '../server/node-server.mts';

function makeTempEnv(): { readonly dir: string; readonly env: NodeJS.ProcessEnv } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-spi-wave1-'));
  return {
    dir,
    env: { ...process.env, HOME: dir, HARNESS_SPI_HOME: path.join(dir, '.config', 'harness-spi') },
  };
}

class TypedMessagingV11Provider extends ExecProviderBase<AgentMessagingV1> {
  override readonly contract = 'agent-messaging@1' as const;
  override readonly contractVersion = '1.1.0';
  override readonly id = 'typed-messaging-v11';
  override readonly execConfig: ExecTransportConfig = { command: process.execPath };

  protected override getHandlers(): Partial<SpiOperationHandlers<AgentMessagingV1>> {
    return {
      status: () => ({ connected: true, identity: 'typed-agent', transport: 'exec' }),
      send: (params) => ({ delivered: Boolean(params.to && params.body), messageId: 'msg-1' }),
      rooms: () => ({
        rooms: [{ id: 'general', name: 'General', memberCount: 2, members: ['a', 'b'] }],
      }),
      peers: () => ({
        peers: [{ id: 'codex', name: 'Codex', harness: 'codex', status: 'online', rooms: ['general'] }],
      }),
      ack: (params) => ({
        acknowledged: true,
        messageId: params.messageId,
        acknowledgedAt: '2026-12-11T00:00:00.000Z',
      }),
      'webhook-verify': (params) => ({
        valid: params.signature.startsWith('sha256='),
        reason: null,
        verifiedAt: '2026-12-11T00:00:00.000Z',
      }),
    };
  }
}

test('Wave 1: rulebookAdapter is deprecated in favor of generic adapter + metadata on harness-discovery@1 and harness-catalog@1', () => {
  const discovery = CONTRACTS.find((c) => c.id === 'harness-discovery@1');
  assert.ok(discovery);
  const harnessesProp = (
    discovery.operations.detect?.outputSchema as {
      properties?: {
        harnesses?: {
          additionalProperties?: {
            properties?: Record<string, { type?: string | string[]; deprecated?: boolean; description?: string }>;
          };
        };
      };
    }
  )?.properties?.harnesses?.additionalProperties?.properties;

  assert.ok(harnessesProp?.adapter);
  assert.ok(harnessesProp?.metadata);
  assert.ok(harnessesProp?.rulebookAdapter);
  assert.equal(harnessesProp.rulebookAdapter.deprecated, true);
  assert.match(harnessesProp.rulebookAdapter.description ?? '', /DEPRECATED/i);
  assert.match(harnessesProp.rulebookAdapter.description ?? '', /adapter/);
  assert.match(harnessesProp.rulebookAdapter.description ?? '', /metadata/);

  const catalog = CONTRACTS.find((c) => c.id === 'harness-catalog@1');
  assert.ok(catalog);
  const defProps = (
    catalog.operations['list-definitions']?.outputSchema as {
      properties?: {
        definitions?: {
          items?: {
            properties?: Record<string, { type?: string | string[]; deprecated?: boolean; description?: string }>;
          };
        };
      };
    }
  )?.properties?.definitions?.items?.properties;

  assert.ok(defProps?.adapter);
  assert.ok(defProps?.metadata);
  assert.ok(defProps?.rulebookAdapter);
  assert.equal(defProps.rulebookAdapter.deprecated, true);
  assert.match(defProps.rulebookAdapter.description ?? '', /DEPRECATED/i);
  assert.match(defProps.rulebookAdapter.description ?? '', /adapter/);
  assert.match(defProps.rulebookAdapter.description ?? '', /metadata/);
});

test('Wave 1: agent-messaging@1 1.1.0 extends contract backward-compatibly with optional rooms, peers, ack, webhook-verify', async () => {
  const contract = CONTRACTS.find((c) => c.id === 'agent-messaging@1');
  const tck = TCK_SUITES['agent-messaging@1'];
  assert.ok(contract);
  assert.ok(tck);
  assert.equal(contract.version, '1.1.0');
  assert.deepEqual(contract.features?.required, ['status', 'send']);
  for (const feat of ['inbox', 'watch-events', 'rooms', 'peers', 'ack', 'webhook-verify']) {
    assert.ok(contract.features?.optional?.includes(feat), `Expected optional feature ${feat}`);
  }

  for (const opName of ['rooms', 'peers', 'ack', 'webhook-verify'] as const) {
    const op: ContractOperationSpec | undefined = contract.operations[opName];
    assert.ok(op, `Missing operation ${opName}`);
    assert.equal(op.required, false);
    assert.equal(op.feature, opName);
    assert.ok(op.inputSchema);
    assert.ok(op.outputSchema);
  }

  const lint = lintContract({ contract, tck });
  assert.equal(lint.ok, true, JSON.stringify(lint.errors));

  const { dir, env } = makeTempEnv();
  const catalogDir = path.join(dir, 'catalog');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const httpEnv: NodeJS.ProcessEnv = { ...env, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  try {
    const validator = new SpiValidator({ env: httpEnv, cwd: dir });
    const valRes = await validator.contract('agent-messaging@1');
    assert.equal(valRes.ok, true, JSON.stringify(valRes.errors));
    assert.equal(valRes.version, '1.1.0');

    // 1.0.0 provider remains 100% compliant (1.1.0 checks skipped via whenFeature/optional)
    const legacyScript = path.join(dir, 'legacy-msg.mjs');
    fs.writeFileSync(
      legacyScript,
      `import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
if (req.op === 'status') {
  console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: true, provider: 'legacy-v100', result: { connected: true, identity: 'legacy', transport: 'exec' } }));
} else if (req.op === 'send') {
  console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: true, provider: 'legacy-v100', result: { delivered: true, messageId: 'm1' } }));
} else {
  console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: false, provider: 'legacy-v100', error: { code: 'UNSUPPORTED_OP', message: 'Unsupported op' } }));
}
`,
    );
    registerProvider(
      {
        contract: 'agent-messaging@1',
        contractVersion: '1.0.0',
        id: 'legacy-v100',
        features: ['status', 'send'],
        transport: 'exec',
        exec: { command: process.execPath, args: [legacyScript] },
      },
      { env: httpEnv },
    );
    const legacyTck = await runTckVerification({
      contractId: 'agent-messaging@1',
      providerId: 'legacy-v100',
      env: httpEnv,
      workspaceRoot: dir,
    });
    assert.equal(legacyTck.ok, true, JSON.stringify(legacyTck.checks));
    for (const chkId of ['optional-rooms', 'optional-peers', 'optional-ack', 'optional-webhook-verify']) {
      const chk = legacyTck.checks?.find((c) => c.id === chkId);
      assert.ok(chk, `Expected check ${chkId}`);
      assert.equal(chk.passed, true);
      assert.equal(chk.skipped, true);
    }

    // 1.1.0 provider implementing all optional ops gets verified end-to-end
    const v11Script = path.join(dir, 'v11-msg.mjs');
    fs.writeFileSync(
      v11Script,
      `import fs from 'node:fs';
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const ok = (result) => console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: true, provider: 'modern-v110', result }));
switch (req.op) {
  case 'status': ok({ connected: true, identity: 'modern', transport: 'exec' }); break;
  case 'send': ok({ delivered: true, messageId: 'm2' }); break;
  case 'rooms': ok({ rooms: [{ id: 'general', name: 'General', memberCount: 2, members: ['a', 'b'] }] }); break;
  case 'peers': ok({ peers: [{ id: 'codex', name: 'Codex', harness: 'codex', status: 'online', rooms: ['general'] }] }); break;
  case 'ack': ok({ acknowledged: true, messageId: req.params.messageId, acknowledgedAt: '2026-12-11T00:00:00.000Z' }); break;
  case 'webhook-verify': ok({ valid: false, reason: 'invalid signature', verifiedAt: null }); break;
  default: console.log(JSON.stringify({ spi: '0.2', id: req.id, ok: false, provider: 'modern-v110', error: { code: 'UNSUPPORTED_OP', message: 'Unsupported op' } }));
}
`,
    );
    registerProvider(
      {
        contract: 'agent-messaging@1',
        contractVersion: '1.1.0',
        id: 'modern-v110',
        features: ['status', 'send', 'rooms', 'peers', 'ack', 'webhook-verify'],
        transport: 'exec',
        exec: { command: process.execPath, args: [v11Script] },
      },
      { env: httpEnv },
    );
    const v11Tck = await runTckVerification({
      contractId: 'agent-messaging@1',
      providerId: 'modern-v110',
      env: httpEnv,
      workspaceRoot: dir,
    });
    assert.equal(v11Tck.ok, true, JSON.stringify(v11Tck.checks));
    for (const chkId of ['optional-rooms', 'optional-peers', 'optional-ack', 'optional-webhook-verify']) {
      const chk = v11Tck.checks?.find((c) => c.id === chkId);
      assert.ok(chk, `Expected check ${chkId}`);
      assert.equal(chk.passed, true);
      assert.equal(chk.skipped, false);
    }

    // Provider advertising 'rooms' without implementing it must fail TCK
    registerProvider(
      {
        contract: 'agent-messaging@1',
        contractVersion: '1.1.0',
        id: 'broken-advertiser',
        features: ['status', 'send', 'rooms'],
        transport: 'exec',
        exec: { command: process.execPath, args: [legacyScript] },
      },
      { env: httpEnv },
    );
    const brokenTck = await runTckVerification({
      contractId: 'agent-messaging@1',
      providerId: 'broken-advertiser',
      env: httpEnv,
      workspaceRoot: dir,
    });
    assert.equal(brokenTck.ok, false);
    assert.equal(brokenTck.checks?.find((c) => c.id === 'optional-rooms')?.passed, false);

    // Typed ExecProviderBase<AgentMessagingV1> compiles and dispatches all 1.1.0 operations cleanly
    const typedProvider = new TypedMessagingV11Provider();
    const roomsOut = await typedProvider.handle('rooms', { limit: 10 });
    assert.equal(roomsOut.rooms[0]?.id, 'general');
    const verifyOut = await typedProvider.handle('webhook-verify', {
      payload: '{}',
      signature: 'sha256=abc',
    });
    assert.equal(verifyOut.valid, true);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
