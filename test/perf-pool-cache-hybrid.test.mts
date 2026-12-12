import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  bindContract,
  checkDescriptorHealth,
  clearContainerCache,
  createSpiContainer,
  listProviders,
  listRegisteredContracts,
  readUserBindings,
  readWorkspaceBindings,
  registerProvider,
  unregisterProvider,
} from '../lib/container.mts';
import {
  ExecWorkerPool,
  closeAllExecPools,
  getExecPoolStats,
} from '../lib/exec-pool.mts';
import { ExecTransport, TransportRegistry } from '../lib/transports.mts';

interface TempTestContext {
  readonly base: string;
  readonly spiHome: string;
  readonly workspace: string;
  readonly env: NodeJS.ProcessEnv;
}

function makeTempContext(): TempTestContext {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-perf-pool-'));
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

interface PidEchoResult {
  readonly pid: number;
  readonly seq: number;
  readonly version: string;
}

test('Warm ExecTransport reuses same child PID across 5 NDJSON calls, respawns on mtime change, and supports one-shot scripts + timeouts', async () => {
  const { base, workspace, env } = makeTempContext();
  const customPool = new ExecWorkerPool();
  const transports = TransportRegistry.createDefault().register(new ExecTransport(customPool));

  try {
    const loopScript = path.join(base, 'ndjson-loop-provider.mjs');
    const buildLoopSource = (ver: string): string =>
      [
        "import readline from 'node:readline';",
        'let seq = 0;',
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'rl.on("line", (line) => {',
        '  const trimmed = line.trim();',
        '  if (!trimmed) return;',
        '  const req = JSON.parse(trimmed);',
        '  seq += 1;',
        '  if (req.params && req.params.hangMs) {',
        '    setTimeout(() => {',
        `      process.stdout.write(JSON.stringify({ spi: "0.2", id: req.id, ok: true, provider: "loop-prov", result: { pid: process.pid, seq, version: "${ver}" } }) + "\\n");`,
        '    }, Number(req.params.hangMs));',
        '    return;',
        '  }',
        `  process.stdout.write(JSON.stringify({ spi: "0.2", id: req.id, ok: true, provider: "loop-prov", result: { pid: process.pid, seq, version: "${ver}" } }) + "\\n");`,
        '});',
      ].join('\n');

    fs.writeFileSync(loopScript, buildLoopSource('v1'), { mode: 0o700 });

    registerProvider(
      {
        contract: 'acme.com/pid-probe@1',
        contractVersion: '1.0.0',
        id: 'loop-prov',
        features: ['ping'],
        transport: 'exec',
        exec: {
          command: process.execPath,
          args: [loopScript],
          timeoutMs: 2000,
          keepAliveMs: 10_000,
        },
      },
      { env },
    );

    const container = createSpiContainer({ env, workspaceRoot: workspace, transports });

    // 1. 5 consecutive calls reuse the exact same child PID, with warm calls dramatically faster than cold spawn
    const pids: number[] = [];
    const durations: number[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const res = await container.invokeSingleton<PidEchoResult>('acme.com/pid-probe@1', 'ping', {});
      assert.equal(res.ok, true);
      assert.equal(res.result?.seq, i);
      assert.equal(res.result?.version, 'v1');
      pids.push(res.result?.pid ?? 0);
      durations.push(Number(res.meta?.durationMs ?? 0));
    }

    const firstPid = pids[0]!;
    assert.ok(firstPid > 0);
    assert.deepEqual(pids, [firstPid, firstPid, firstPid, firstPid, firstPid]);

    const coldMs = durations[0]!;
    const warmAvgMs = (durations[1]! + durations[2]! + durations[3]! + durations[4]!) / 4;
    assert.ok(
      warmAvgMs < Math.max(15, coldMs * 0.5),
      `Expected warm calls (${warmAvgMs.toFixed(2)}ms avg) to be dramatically faster than cold spawn (${coldMs}ms)`,
    );

    const statsAfter5 = customPool.getStats();
    assert.equal(statsAfter5.totalSpawned, 1);
    assert.equal(statsAfter5.totalReused, 4);
    assert.equal(statsAfter5.idleWorkers, 1);

    // 2. Updating script content / mtime on disk immediately evicts stale worker and spawns a new PID
    fs.writeFileSync(loopScript, buildLoopSource('v2'), { mode: 0o700 });
    const futureTime = new Date(Date.now() + 5000);
    fs.utimesSync(loopScript, futureTime, futureTime);

    const afterTouch = await container.invokeSingleton<PidEchoResult>('acme.com/pid-probe@1', 'ping', {});
    assert.equal(afterTouch.ok, true);
    assert.equal(afterTouch.result?.version, 'v2');
    assert.equal(afterTouch.result?.seq, 1);
    const secondPid = afterTouch.result?.pid ?? 0;
    assert.notEqual(secondPid, firstPid, 'Modified script mtime must spawn a fresh worker PID');

    // 3. Per-request timeout kills wedged worker, returns retryable TIMEOUT, and subsequent calls recover cleanly
    registerProvider(
      {
        contract: 'acme.com/pid-probe@1',
        contractVersion: '1.0.0',
        id: 'loop-prov',
        features: ['ping'],
        transport: 'exec',
        exec: {
          command: process.execPath,
          args: [loopScript],
          timeoutMs: 150,
          keepAliveMs: 10_000,
        },
      },
      { env },
    );

    const timedOut = await container.invokeSingleton<PidEchoResult>(
      'acme.com/pid-probe@1',
      'ping',
      { hangMs: 2000 },
      { failMode: 'fail-closed' },
    );
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error?.code, 'TIMEOUT');
    assert.equal(timedOut.error?.retryable, true);

    container.resetCircuits();
    const recovered = await container.invokeSingleton<PidEchoResult>('acme.com/pid-probe@1', 'ping', {});
    assert.equal(recovered.ok, true);
    assert.notEqual(recovered.result?.pid, secondPid);

    // 4. One-shot scripts that exit immediately after 1 JSON line work 100% seamlessly (even with pool: true)
    const oneShotScript = path.join(base, 'oneshot-exit.mjs');
    fs.writeFileSync(
      oneShotScript,
      [
        'process.stdin.once("data", (chunk) => {',
        '  const req = JSON.parse(chunk.toString("utf8").trim());',
        '  process.stdout.write(JSON.stringify({ spi: "0.2", id: req.id, ok: true, provider: "oneshot-prov", result: { pid: process.pid, seq: 1, version: "oneshot" } }) + "\\n");',
        '  process.exit(0);',
        '});',
      ].join('\n'),
      { mode: 0o700 },
    );

    registerProvider(
      {
        contract: 'acme.com/oneshot-probe@1',
        contractVersion: '1.0.0',
        id: 'oneshot-prov',
        features: ['ping'],
        transport: 'exec',
        exec: {
          command: process.execPath,
          args: [oneShotScript],
          pool: true,
        },
      },
      { env },
    );

    const os1 = await container.invokeSingleton<PidEchoResult>('acme.com/oneshot-probe@1', 'ping', {});
    const os2 = await container.invokeSingleton<PidEchoResult>('acme.com/oneshot-probe@1', 'ping', {});
    const [os3, os4] = await Promise.all([
      container.invokeSingleton<PidEchoResult>('acme.com/oneshot-probe@1', 'ping', {}),
      container.invokeSingleton<PidEchoResult>('acme.com/oneshot-probe@1', 'ping', {}),
    ]);
    assert.equal(os1.ok, true);
    assert.equal(os2.ok, true);
    assert.equal(os3.ok, true);
    assert.equal(os4.ok, true);
    assert.equal(os1.result?.version, 'oneshot');
    assert.notEqual(os1.result?.pid, os2.result?.pid);

    // 5. Explicit opt-out via pool: false and global defaultExecWorkerPool stats helper
    registerProvider(
      {
        contract: 'acme.com/unpooled-probe@1',
        contractVersion: '1.0.0',
        id: 'unpooled-prov',
        features: ['ping'],
        transport: 'exec',
        exec: {
          command: process.execPath,
          args: [loopScript],
          pool: false,
        },
      },
      { env },
    );

    const u1 = await container.invokeSingleton<PidEchoResult>('acme.com/unpooled-probe@1', 'ping', {});
    const u2 = await container.invokeSingleton<PidEchoResult>('acme.com/unpooled-probe@1', 'ping', {});
    assert.equal(u1.ok, true);
    assert.equal(u2.ok, true);
    assert.notEqual(u1.result?.pid, u2.result?.pid);

    const defaultStats = getExecPoolStats();
    assert.equal(typeof defaultStats.activeWorkers, 'number');
  } finally {
    customPool.closeAll();
    closeAllExecPools();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('SpiContainer descriptor & bindings cache avoids redundant JSON reads, invalidates on mutations, and reflects deleted targets immediately', () => {
  const { base, workspace, env } = makeTempContext();
  clearContainerCache();

  try {
    const targetScript = path.join(base, 'cached-target.mjs');
    fs.writeFileSync(targetScript, 'console.log("{}");\n', { mode: 0o700 });

    const reg = registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'cached-exec-prov',
        priority: 150,
        features: ['detect'],
        transport: 'exec',
        exec: { command: process.execPath, args: [targetScript] },
      },
      { env },
    );

    bindContract('harness-discovery@1', { provider: 'cached-exec-prov', scope: 'user', env });
    bindContract('harness-discovery@1', {
      provider: 'cached-exec-prov',
      scope: 'workspace',
      workspaceRoot: workspace,
      env,
    });

    // Prime caches
    assert.deepEqual(listRegisteredContracts({ env }), ['harness-discovery@1']);
    const initialList = listProviders('harness-discovery@1', { env });
    assert.equal(initialList.length, 1);
    assert.equal(initialList[0]?.health.ok, true);
    assert.equal(readUserBindings({ env }).contracts['harness-discovery@1']?.provider, 'cached-exec-prov');
    assert.deepEqual(readWorkspaceBindings(workspace)?.bindings['harness-discovery@1']?.preferred, [
      'cached-exec-prov',
    ]);

    // Spy on fs.readFileSync to prove cached descriptor/bindings calls perform ZERO file reads
    let descriptorReads = 0;
    const origReadFileSync = fs.readFileSync;
    fs.readFileSync = ((...callArgs: Parameters<typeof fs.readFileSync>) => {
      const target = String(callArgs[0]);
      if (target === reg.file || target.endsWith('bindings.json') || target.endsWith('.harness-spi.json')) {
        descriptorReads += 1;
      }
      return origReadFileSync(...callArgs);
    }) as typeof fs.readFileSync;

    try {
      for (let i = 0; i < 10; i += 1) {
        const cachedProviders = listProviders('harness-discovery@1', { env });
        assert.equal(cachedProviders.length, 1);
        assert.equal(cachedProviders[0]?.id, 'cached-exec-prov');
        assert.equal(readUserBindings({ env }).contracts['harness-discovery@1']?.provider, 'cached-exec-prov');
        assert.deepEqual(readWorkspaceBindings(workspace)?.bindings['harness-discovery@1']?.preferred, [
          'cached-exec-prov',
        ]);
      }
      assert.equal(descriptorReads, 0, 'Expected zero readFileSync calls when descriptor & bindings stats are unchanged');

      // Deleting the external target script MUST be reflected instantaneously in health even while descriptor JSON is cached!
      fs.unlinkSync(targetScript);
      const afterTargetDelete = listProviders('harness-discovery@1', { env });
      assert.equal(afterTargetDelete[0]?.health.ok, false);
      assert.equal(afterTargetDelete[0]?.health.status, 'stale');
      assert.equal(descriptorReads, 0, 'Health re-evaluation should not re-parse unchanged descriptor JSON');
    } finally {
      fs.readFileSync = origReadFileSync;
    }

    // Restore target script -> immediately healthy again
    fs.writeFileSync(targetScript, 'console.log("{}");\n', { mode: 0o700 });
    assert.equal(listProviders('harness-discovery@1', { env })[0]?.health.ok, true);

    // Explicit invalidation on registerProvider, bindContract, and unregisterProvider
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'second-static-prov',
        priority: 200,
        features: ['detect'],
        transport: 'static',
        static: { detect: { detectedIds: ['claude'], harnesses: {}, updatedAt: null } },
      },
      { env },
    );
    assert.deepEqual(
      listProviders('harness-discovery@1', { env }).map((p) => p.id),
      ['cached-exec-prov', 'second-static-prov'],
    );

    bindContract('harness-discovery@1', { provider: 'second-static-prov', scope: 'user', env });
    assert.equal(readUserBindings({ env }).contracts['harness-discovery@1']?.provider, 'second-static-prov');

    bindContract('harness-discovery@1', {
      provider: 'second-static-prov',
      scope: 'workspace',
      workspaceRoot: workspace,
      env,
    });
    assert.deepEqual(readWorkspaceBindings(workspace)?.bindings['harness-discovery@1']?.preferred, [
      'second-static-prov',
    ]);

    const unreg = unregisterProvider('harness-discovery@1', 'cached-exec-prov', { env });
    assert.equal(unreg.ok, true);
    assert.deepEqual(
      listProviders('harness-discovery@1', { env }).map((p) => p.id),
      ['second-static-prov'],
    );
  } finally {
    clearContainerCache();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('checkDescriptorHealth accurately evaluates hybrid multi-transport providers (healthy, degradedTransports, and all-stale)', async () => {
  const { base, env } = makeTempContext();
  const sockDir = path.join(base, 'run');
  fs.mkdirSync(sockDir, { recursive: true });
  const sockPath = path.join(sockDir, 'hybrid.sock');
  const scriptPath = path.join(base, 'hybrid-fallback.mjs');
  const statePath = path.join(base, 'hybrid-state.json');

  fs.writeFileSync(
    scriptPath,
    [
      "import readline from 'node:readline';",
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
      'rl.on("line", (line) => {',
      '  if (!line.trim()) return;',
      '  const req = JSON.parse(line);',
      '  process.stdout.write(JSON.stringify({ spi: "0.2", id: req.id, ok: true, provider: "hybrid-prov", result: { detectedIds: ["exec-fallback"], harnesses: {}, updatedAt: null } }) + "\\n");',
      '});',
    ].join('\n'),
    { mode: 0o700 },
  );

  let unixServer: net.Server | null = null;

  try {
    const reg = registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'hybrid-prov',
        priority: 250,
        features: ['detect'],
        transport: 'hybrid',
        transports: {
          ipc: { protocol: 'unix', socketPath: sockPath, timeoutMs: 500 },
          exec: { command: process.execPath, args: [scriptPath], timeoutMs: 2000 },
        },
        opRouting: {
          detect: ['ipc', 'exec'],
        },
      },
      { env },
    );

    // 1. Socket missing & exec script exists -> healthy with degradedTransports: ['ipc']
    const degradedHealth = checkDescriptorHealth(reg.descriptor, env);
    assert.deepEqual(degradedHealth, {
      ok: true,
      status: 'healthy',
      degradedTransports: ['ipc'],
    });

    // Verify container resolves the degraded-but-healthy hybrid provider and fails over cleanly to exec!
    const container = createSpiContainer({ env });
    const fallbackRes = await container.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.provider, 'hybrid-prov');
    assert.equal(fallbackRes.transport, 'exec');
    assert.deepEqual(fallbackRes.result?.detectedIds, ['exec-fallback']);

    // 2. Both Unix socket & exec script exist -> healthy with NO degradedTransports
    unixServer = net.createServer((socket) => {
      socket.on('data', (chunk) => {
        const req = JSON.parse(chunk.toString('utf8').trim()) as { readonly id: string };
        socket.write(
          `${JSON.stringify({
            spi: '0.2',
            id: req.id,
            ok: true,
            provider: 'hybrid-prov',
            result: { detectedIds: ['ipc-fast'], harnesses: {}, updatedAt: null },
          })}\n`,
        );
      });
    });
    await new Promise<void>((resolve) => unixServer!.listen(sockPath, () => resolve()));

    const fullHealth = checkDescriptorHealth(reg.descriptor, env);
    assert.deepEqual(fullHealth, { ok: true, status: 'healthy' });
    assert.equal('degradedTransports' in fullHealth, false);

    const ipcRes = await container.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
    assert.equal(ipcRes.ok, true);
    assert.equal(ipcRes.transport, 'ipc');
    assert.deepEqual(ipcRes.result?.detectedIds, ['ipc-fast']);

    // 3. Close Unix socket (removes sockPath) AND delete exec script -> stale with degradedTransports: ['ipc', 'exec']
    await new Promise<void>((resolve) => unixServer!.close(() => resolve()));
    unixServer = null;
    if (fs.existsSync(sockPath)) fs.unlinkSync(sockPath);
    fs.unlinkSync(scriptPath);

    const staleHealth = checkDescriptorHealth(reg.descriptor, env);
    assert.equal(staleHealth.ok, false);
    assert.equal(staleHealth.status, 'stale');
    assert.deepEqual(staleHealth.degradedTransports, ['ipc', 'exec']);
    assert.match(staleHealth.reason ?? '', /ipc:.*unix socket missing/);
    assert.match(staleHealth.reason ?? '', /exec:.*script missing/);

    // 4. Verify hybrid (state + exec) and explicit socket-exists top-level health mode
    fs.writeFileSync(statePath, JSON.stringify({ detectedIds: ['state'], harnesses: {} }), 'utf8');
    const stateExecHealth = checkDescriptorHealth(
      {
        contract: 'harness-discovery@1',
        id: 'hybrid-state-exec',
        transport: 'hybrid',
        transports: {
          state: { registryFile: statePath },
          exec: { command: process.execPath, args: [scriptPath] },
        },
      },
      env,
    );
    assert.deepEqual(stateExecHealth, {
      ok: true,
      status: 'healthy',
      degradedTransports: ['exec'],
    });

    const explicitSocketMissing = checkDescriptorHealth(
      {
        contract: 'harness-discovery@1',
        id: 'explicit-sock-health',
        transport: 'static',
        static: { detect: { detectedIds: [], harnesses: {} } },
        health: { mode: 'socket-exists', path: sockPath },
      },
      env,
    );
    assert.equal(explicitSocketMissing.ok, false);
    assert.equal(explicitSocketMissing.status, 'stale');
  } finally {
    closeAllExecPools();
    if (unixServer) {
      await new Promise<void>((resolve) => unixServer!.close(() => resolve()));
    }
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('Idle warm worker in defaultExecWorkerPool unrefs stdio handles so Node exits immediately without hanging', async () => {
  const { base, env } = makeTempContext();
  const loopScript = path.join(base, 'unref-check.mjs');
  fs.writeFileSync(
    loopScript,
    [
      "import readline from 'node:readline';",
      'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
      'rl.on("line", (line) => {',
      '  if (!line.trim()) return;',
      '  const req = JSON.parse(line);',
      '  process.stdout.write(JSON.stringify({ spi: "0.2", id: req.id, ok: true, provider: "unref-prov", result: { pid: process.pid } }) + "\\n");',
      '});',
    ].join('\n'),
    { mode: 0o700 },
  );

  registerProvider(
    {
      contract: 'acme.com/unref-probe@1',
      contractVersion: '1.0.0',
      id: 'unref-prov',
      features: ['ping'],
      transport: 'exec',
      exec: {
        command: process.execPath,
        args: [loopScript],
        keepAliveMs: 30_000,
      },
    },
    { env },
  );

  const container = createSpiContainer({ env });
  const r1 = await container.invokeSingleton<{ readonly pid: number }>('acme.com/unref-probe@1', 'ping', {});
  const r2 = await container.invokeSingleton<{ readonly pid: number }>('acme.com/unref-probe@1', 'ping', {});
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(r1.result?.pid, r2.result?.pid);
  assert.ok(getExecPoolStats().idleWorkers >= 1);
  process.once('exit', () => {
    fs.rmSync(base, { recursive: true, force: true });
  });
  // Intentionally do NOT call closeAllExecPools() here so process exit verifies unref() hygiene!
});
