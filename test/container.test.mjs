import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  bindContract,
  createSpiContainer,
  registerProvider,
} from '../lib/container.mjs';
import { readLiteHarnessDiscovery } from '../lib/lite.mjs';
import { startExampleUnixDiscoveryServer } from '../examples/unix-ipc-provider/server.mjs';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-cont-'));
  const spiHome = path.join(base, 'spi-home');
  const workspace = path.join(base, 'workspace');
  fs.mkdirSync(workspace, { recursive: true });
  return {
    base,
    spiHome,
    workspace,
    env: { ...process.env, HOME: base, HARNESS_SPI_HOME: spiHome },
  };
}

test('6-tier DI resolution precedence: injected > env > workspace > user > auto-priority > fallback', async () => {
  const { base, workspace, env } = makeTempEnv();
  try {
    // 6. No providers -> built-in fallback
    const c0 = createSpiContainer({ env, workspaceRoot: workspace });
    const rFallback = await c0.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' }, {
      fallback: () => ({ detectedIds: ['builtin-claude'], harnesses: {} }),
    });
    assert.equal(rFallback.ok, true);
    assert.equal(rFallback.provider, 'builtin-fallback');
    assert.equal(rFallback.tier, 'fallback');
    assert.deepEqual(rFallback.result.detectedIds, ['builtin-claude']);

    // Register two static providers (low priority 50, high priority 200)
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'prov-low',
        priority: 50,
        features: ['detect', 'resolve-homes'],
        transport: 'static',
        static: { detect: { detectedIds: ['low'], harnesses: {} } },
      },
      { env },
    );
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'prov-high',
        priority: 200,
        features: ['detect', 'resolve-homes'],
        transport: 'static',
        static: { detect: { detectedIds: ['high'], harnesses: {} } },
      },
      { env },
    );

    // 5. Auto-priority picks prov-high
    const rAuto = await c0.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
    assert.equal(rAuto.provider, 'prov-high');
    assert.equal(rAuto.tier, 'auto-priority');

    // 4. User binding pins prov-low
    bindContract('harness-discovery@1', { provider: 'prov-low', scope: 'user', env });
    const rUser = await c0.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
    assert.equal(rUser.provider, 'prov-low');
    assert.equal(rUser.tier, 'user-binding');

    // 3. Workspace ID-only binding prefers prov-high
    bindContract('harness-discovery@1', { provider: 'prov-high', scope: 'workspace', workspaceRoot: workspace, env });
    const rWs = await c0.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
    assert.equal(rWs.provider, 'prov-high');
    assert.equal(rWs.tier, 'workspace');

    // 2. Env override pins prov-low (or builtin!)
    const cEnv = createSpiContainer({
      env: { ...env, HARNESS_SPI_BIND_HARNESS_DISCOVERY_V1: 'prov-low' },
      workspaceRoot: workspace,
    });
    const rEnv = await cEnv.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
    assert.equal(rEnv.provider, 'prov-low');
    assert.equal(rEnv.tier, 'env');

    const cEnvBuiltin = createSpiContainer({
      env: { ...env, HARNESS_SPI_BIND_HARNESS_DISCOVERY_V1: 'builtin' },
      workspaceRoot: workspace,
    });
    const rEnvBi = await cEnvBuiltin.invokeSingleton('harness-discovery@1', 'detect', {}, {
      fallback: () => ({ detectedIds: ['forced-builtin'], harnesses: {} }),
    });
    assert.equal(rEnvBi.provider, 'builtin-fallback');
    assert.equal(rEnvBi.tier, 'env');

    // 1. Programmatic constructor DI wins over everything
    const cInj = createSpiContainer({
      env: { ...env, HARNESS_SPI_BIND_HARNESS_DISCOVERY_V1: 'prov-low' },
      workspaceRoot: workspace,
      injected: {
        'harness-discovery@1': {
          id: 'mock-di',
          features: ['detect', 'resolve-homes'],
          invoke: () => ({ detectedIds: ['mocked'], harnesses: {} }),
        },
      },
    });
    const rInj = await cInj.invokeSingleton('harness-discovery@1', 'detect', {});
    assert.equal(rInj.provider, 'mock-di');
    assert.equal(rInj.tier, 'injected');
    assert.deepEqual(rInj.result.detectedIds, ['mocked']);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Level 0-1 lite resolver reads state & static providers zero-spawn without exec/ipc', () => {
  const { base, env } = makeTempEnv();
  try {
    const regFile = path.join(base, 'custom-state-reg.json');
    fs.writeFileSync(
      regFile,
      JSON.stringify({
        detectedIds: ['claude', 'codex'],
        harnesses: {
          claude: { configDir: '~/.claude', adapter: 'claude' },
          codex: { configDir: '~/.codex', adapter: 'codex' },
        },
        updatedAt: '2026-12-11T09:00:00Z',
      }),
    );
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'state-prov',
        priority: 120,
        features: ['detect', 'resolve-homes'],
        transport: 'state',
        state: { registryFile: regFile },
      },
      { env },
    );

    const out = readLiteHarnessDiscovery({ scope: 'global', env });
    assert.equal(out.ok, true);
    assert.equal(out.provider, 'state-prov');
    assert.equal(out.transport, 'state');
    assert.deepEqual(out.result.detectedIds, ['claude', 'codex']);
    assert.equal(out.result.harnesses.claude.configDir, path.join(base, '.claude'));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('collection extension points merge 0..N contributors and isolate faulty providers', async () => {
  const { base, env } = makeTempEnv();
  try {
    registerProvider(
      {
        contract: 'harness-catalog@1',
        id: 'contrib-a',
        priority: 200,
        features: ['list-definitions'],
        transport: 'static',
        static: { 'list-definitions': { definitions: [{ id: 'ide-a', name: 'IDE A' }] } },
      },
      { env },
    );
    registerProvider(
      {
        contract: 'harness-catalog@1',
        id: 'contrib-b',
        priority: 100,
        features: ['list-definitions'],
        transport: 'static',
        static: { 'list-definitions': { definitions: [{ id: 'ide-b', name: 'IDE B' }] } },
      },
      { env },
    );
    // Faulty contributor with missing op
    registerProvider(
      {
        contract: 'harness-catalog@1',
        id: 'contrib-bad',
        priority: 150,
        features: ['list-definitions'],
        transport: 'static',
        static: {},
      },
      { env },
    );

    const container = createSpiContainer({ env });
    const out = await container.invokeCollection('harness-catalog@1', 'list-definitions');
    assert.equal(out.ok, true);
    assert.equal(out.results.length, 2);
    assert.equal(out.errors.length, 1);
    assert.equal(out.errors[0].provider, 'contrib-bad');
    assert.deepEqual(
      out.results.map((r) => r.result.definitions[0].id),
      ['ide-a', 'ide-b'],
    );
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('pipeline middleware supports fail-fast-deny, fail-closed, transform-chain, and first-match', async () => {
  const { base, env } = makeTempEnv();
  try {
    let stage3Called = false;
    const container = createSpiContainer({
      env,
      injected: {
        'policy-guard@1': [
          { id: 'stage-allow', invoke: () => ({ decision: 'allow' }) },
          { id: 'stage-deny', invoke: () => ({ decision: 'deny', reason: 'blocked rm -rf' }) },
          {
            id: 'stage-never',
            invoke: () => {
              stage3Called = true;
              return { decision: 'allow' };
            },
          },
        ],
        'acme.com/transform@1': [
          { id: 't1', invoke: (_, p) => ({ payload: `${p.payload}:A`, annotations: ['a'] }) },
          { id: 't2', invoke: (_, p) => ({ payload: `${p.payload}:B`, annotations: ['b'], halt: true }) },
          { id: 't3', invoke: (_, p) => ({ payload: `${p.payload}:C` }) },
        ],
        'acme.com/router@1': [
          { id: 'r1', invoke: () => ({ handled: false }) },
          { id: 'r2', invoke: () => ({ handled: true, result: { route: 'fast' } }) },
        ],
      },
    });

    const guard = await container.invokePipeline('policy-guard@1', 'evaluate-command', { command: 'rm -rf /' });
    assert.equal(guard.shortCircuited, true);
    assert.equal(guard.verdict.decision, 'deny');
    assert.equal(guard.verdict.provider, 'stage-deny');
    assert.equal(stage3Called, false);

    // Fail-closed on crashing guard
    const crashing = createSpiContainer({
      env,
      injected: {
        'policy-guard@1': [{ id: 'boom', invoke: () => { throw new Error('segfault'); } }],
      },
    });
    const closed = await crashing.invokePipeline('policy-guard@1', 'evaluate-command', { command: 'ls' }, { failMode: 'fail-closed' });
    assert.equal(closed.verdict.decision, 'deny');
    assert.equal(closed.verdict.failClosed, true);

    const tx = await container.invokePipeline('acme.com/transform@1', 'run', { payload: 'init' }, { policy: 'transform-chain' });
    assert.equal(tx.payload, 'init:A:B');
    assert.equal(tx.haltedBy, 't2');
    assert.deepEqual(tx.annotations, ['a', 'b']);

    const routed = await container.invokePipeline('acme.com/router@1', 'route', {}, { policy: 'first-match' });
    assert.equal(routed.handled, true);
    assert.equal(routed.provider, 'r2');
    assert.deepEqual(routed.result, { route: 'fast' });
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('IPC transports (Unix socket + authenticated loopback HTTP + non-loopback rejection) and security permission guard', async () => {
  const { base, spiHome, env } = makeTempEnv();
  const sockPath = path.join(spiHome, 'run', 'test-disc.sock');
  const unixSrv = await startExampleUnixDiscoveryServer(sockPath, { env });

  // Authenticated loopback HTTP IPC server
  const token = 'spi_secret_test_token_123';
  const tokenFile = path.join(spiHome, 'run', 'http-ipc.token');
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
  const httpSrv = http.createServer((req, res) => {
    if (req.headers.origin) {
      res.writeHead(403);
      res.end(JSON.stringify({ ok: false, error: { code: 'PERMISSION_DENIED', message: 'Origin rejected' } }));
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401);
      res.end(JSON.stringify({ ok: false, error: { code: 'PERMISSION_DENIED', message: 'Bad token' } }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ spi: '0.1', id: parsed.id, ok: true, provider: 'http-ipc', result: { connected: true, transport: 'http-ipc' } }));
    });
  });
  await new Promise((r) => httpSrv.listen(0, '127.0.0.1', r));
  const httpPort = httpSrv.address().port;

  try {
    // 1. Unix socket IPC
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'unix-prov',
        priority: 300,
        features: ['detect', 'resolve-homes'],
        transport: 'ipc',
        ipc: { protocol: 'unix', socketPath: sockPath, timeoutMs: 1500 },
      },
      { env },
    );
    const container = createSpiContainer({ env });
    const uRes = await container.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
    assert.equal(uRes.ok, true);
    assert.equal(uRes.transport, 'ipc');
    assert.deepEqual(uRes.result.detectedIds, ['claude', 'windsurf']);

    // 2. Loopback HTTP IPC with bearer token
    registerProvider(
      {
        contract: 'agent-messaging@1',
        id: 'http-ipc',
        priority: 100,
        features: ['status', 'send'],
        transport: 'ipc',
        ipc: { protocol: 'http', endpoint: `http://127.0.0.1:${httpPort}/spi/v0.1/invoke`, tokenFile },
      },
      { env },
    );
    const hRes = await container.invokeSingleton('agent-messaging@1', 'status', {});
    assert.equal(hRes.ok, true);
    assert.equal(hRes.result.connected, true);

    // 3. Plaintext non-loopback HTTP IPC MUST be rejected
    registerProvider(
      {
        contract: 'agent-messaging@1',
        id: 'unsafe-http',
        priority: 500,
        features: ['status'],
        transport: 'ipc',
        ipc: { protocol: 'http', endpoint: 'http://example.com/spi/v0.1/invoke' },
      },
      { env },
    );
    const unsafe = await container.invokeSingleton('agent-messaging@1', 'status', {}, { failMode: 'fail-closed' });
    assert.equal(unsafe.ok, false);
    assert.equal(unsafe.error.code, 'PERMISSION_DENIED');

    // 4. World-writable exec descriptor MUST be skipped by POSIX permission guard
    if (process.platform !== 'win32') {
      const reg = registerProvider(
        {
          contract: 'policy-guard@1',
          id: 'world-writable-bad',
          priority: 999,
          features: ['evaluate-command'],
          transport: 'exec',
          exec: { command: process.execPath, args: ['-e', 'console.log("{}")'] },
        },
        { env },
      );
      fs.chmodSync(reg.file, 0o666);
      const ex = container.explain('policy-guard@1', { cardinality: 'pipeline' });
      assert.equal(ex.winners.length, 0);
      assert.match(ex.candidates[0].reason, /invalid-permissions/);
    }

    // 5. mcp-bridge IPC transport bridging an MCP stdio server op deterministically
    const mcpBridgeServer = path.join(base, 'mini-mcp.mjs');
    fs.writeFileSync(
      mcpBridgeServer,
      `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (l) => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'mini', version: '0.1' } } }) + '\\n');
  else if (m.method === 'tools/call') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { structuredContent: { connected: true, bridgedArg: m.params.arguments.ping || 'ok' } } }) + '\\n');
});
`,
    );
    registerProvider(
      {
        contract: 'agent-messaging@1',
        id: 'mcp-bridged-bus',
        priority: 800,
        features: ['status'],
        transport: 'ipc',
        ipc: {
          protocol: 'mcp-bridge',
          command: process.execPath,
          args: [mcpBridgeServer],
          opToolMap: { status: 'bus_status' },
          timeoutMs: 3000,
        },
      },
      { env },
    );
    const mRes = await container.invokeSingleton('agent-messaging@1', 'status', { ping: 'hello' });
    assert.equal(mRes.ok, true);
    assert.equal(mRes.provider, 'mcp-bridged-bus');
    assert.equal(mRes.transport, 'ipc');
    assert.equal(mRes.result.bridgedArg, 'hello');
  } finally {
    await unixSrv.close();
    await new Promise((r) => httpSrv.close(() => r()));
    fs.rmSync(base, { recursive: true, force: true });
  }
});
