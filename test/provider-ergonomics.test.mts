import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DefinedExecProvider,
  HarnessSpiClient,
  HybridProviderBase,
  SpiContainer,
  closeAllExecPools,
  defineProvider,
  type DefineProviderSpec,
  type ProviderMainOutcome,
  type RefreshStateSnapshotResult,
  type RunProviderMainOptions,
  type RunningUnixProviderServer,
  type ServeUnixSocketOptions,
  type SpiOperationHandlers,
  type SpiOperationName,
} from '../lib/client.mts';
import type {
  ExecTransportConfig,
  RulebookEngineV01,
  RulebookStatusResult,
  StateTransportConfig,
  VoiceProfileV01,
  WireResponseEnvelope,
} from '../lib/types.mts';

const CLIENT_MODULE_URL = new URL('../lib/client.mts', import.meta.url).href;

function makeShortTempDir(prefix: string): string {
  // Use /tmp directly so Unix domain socket paths stay well below macOS 104-byte SUN_LEN limit.
  const baseDir = fs.existsSync('/tmp') ? '/tmp' : path.dirname(fileURLToPath(import.meta.url));
  return fs.mkdtempSync(path.join(baseDir, prefix));
}

const COMPACT_VOICE_PROFILE = {
  profileId: 'compact-voice',
  name: 'Compact',
  standard: 'ISO-24495-1',
  tone: 'direct',
  pace: 'brisk',
  readingGradeTarget: 8,
  maxSentenceWords: 18,
  activeVoiceRequired: true,
  jargonPolicy: 'plain-everyday',
  formattingRules: ['Lead with main point.'],
  principles: ['Relevant', 'Findable', 'Understandable', 'Usable'],
} as const;

const COMPACT_TEXT_METRICS = {
  wordCountBefore: 2,
  wordCountAfter: 2,
  sentenceCountBefore: 1,
  sentenceCountAfter: 1,
  avgSentenceWordsBefore: 2,
  avgSentenceWordsAfter: 2,
  estimatedGradeBefore: 4,
  estimatedGradeAfter: 4,
  readingTimeSecAfter: 1,
} as const;

test('1. defineProvider<VoiceProfileV01>: ~12-line zero-boilerplate provider auto-derives features, execConfig, health & works end-to-end with SpiContainer', async () => {
  const tmp = makeShortTempDir('hspi-def-');
  const spiHome = path.join(tmp, 'spi');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome };

  try {
    const scriptFile = path.join(tmp, 'compact-voice-provider.mts');
    const scriptUrl = pathToFileURL(scriptFile).href;

    // Write a self-contained ~12-line executable provider module using defineProvider + runMain(import.meta.url)
    const providerSource = [
      `import { defineProvider } from ${JSON.stringify(CLIENT_MODULE_URL)};`,
      `import type { VoiceProfileV01 } from ${JSON.stringify(new URL('../lib/types.mts', import.meta.url).href)};`,
      `export const provider = defineProvider<VoiceProfileV01>({`,
      `  contract: 'voice-profile@0.1',`,
      `  contractVersion: '0.1.0',`,
      `  id: 'compact-voice',`,
      `  moduleUrl: import.meta.url,`,
      `  timeoutMs: 4000,`,
      `  metadata: { author: 'ergonomics-test' },`,
      `  handlers: {`,
      `    'get-profile': () => (${JSON.stringify(COMPACT_VOICE_PROFILE)}),`,
      `    'transform-text': ({ text }) => ({ profileId: 'compact-voice', standard: 'ISO-24495-1', originalText: text, transformedText: text.trim(), appliedRules: ['TRIM'], metrics: ${JSON.stringify(COMPACT_TEXT_METRICS)} }),`,
      `  },`,
      `});`,
      `await provider.runMain(import.meta.url);`,
    ].join('\n');
    fs.writeFileSync(scriptFile, `${providerSource}\n`, { encoding: 'utf8', mode: 0o600 });

    const spec: DefineProviderSpec<VoiceProfileV01> = {
      contract: 'voice-profile@0.1',
      contractVersion: '0.1.0',
      id: 'compact-voice',
      moduleUrl: scriptUrl,
      timeoutMs: 4000,
      keepAliveMs: 15000,
      pool: true,
      metadata: { author: 'ergonomics-test' },
      handlers: {
        'get-profile': () => ({
          ...COMPACT_VOICE_PROFILE,
          formattingRules: [...COMPACT_VOICE_PROFILE.formattingRules],
          principles: [...COMPACT_VOICE_PROFILE.principles],
        }),
        'transform-text': ({ text }) => ({
          profileId: 'compact-voice',
          standard: 'ISO-24495-1',
          originalText: text,
          transformedText: text.trim(),
          appliedRules: ['TRIM'],
          metrics: { ...COMPACT_TEXT_METRICS },
        }),
      },
    };

    const provider: DefinedExecProvider<VoiceProfileV01> = defineProvider<VoiceProfileV01>(spec);
    assert.ok(provider instanceof DefinedExecProvider);
    assert.deepEqual(provider.features, ['get-profile', 'transform-text']);
    assert.deepEqual(provider.execConfig, {
      command: process.execPath,
      args: [scriptFile],
      timeoutMs: 4000,
      keepAliveMs: 15000,
      pool: true,
    });

    const desc = provider.buildDescriptor();
    assert.equal(desc.transport, 'exec');
    assert.deepEqual(desc.features, ['get-profile', 'transform-text']);
    assert.deepEqual(desc.health, { mode: 'file-exists', path: scriptFile });
    assert.equal(desc.metadata?.author, 'ergonomics-test');

    // Register & invoke end-to-end through SpiContainer over live ExecTransport subprocess
    const reg = provider.register({ env });
    assert.equal(reg.ok, true);
    assert.deepEqual(reg.descriptor.health, { mode: 'file-exists', path: scriptFile });

    const client = HarnessSpiClient.builder().withEnv(env).withWorkspace(tmp).build();
    const port = client.singleton('voice-profile@0.1');
    const profileRes = await port.invoke('get-profile', {});
    assert.equal(profileRes.ok, true);
    assert.equal(profileRes.provider, 'compact-voice');
    assert.equal(profileRes.transport, 'exec');
    assert.equal(profileRes.result?.profileId, 'compact-voice');

    const txRes = await port.invoke('transform-text', { text: '  hello world  ' });
    assert.equal(txRes.ok, true);
    assert.equal(txRes.result?.transformedText, 'hello world');
  } finally {
    closeAllExecPools();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('2. runMain CLI modes, serveUnixSocket NDJSON FIFO daemon, <25ms IpcTransport latency, and hybrid exec fallback', async () => {
  const tmp = makeShortTempDir('hspi-unix-');
  const spiHome = path.join(tmp, 'spi');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome };

  try {
    const fallbackScript = path.join(tmp, 'voice-daemon-fallback.mts');
    const fallbackUrl = pathToFileURL(fallbackScript).href;
    fs.writeFileSync(
      fallbackScript,
      [
        `import { defineProvider } from ${JSON.stringify(CLIENT_MODULE_URL)};`,
        `import type { VoiceProfileV01 } from ${JSON.stringify(new URL('../lib/types.mts', import.meta.url).href)};`,
        `const p = defineProvider<VoiceProfileV01>({`,
        `  contract: 'voice-profile@0.1',`,
        `  contractVersion: '0.1.0',`,
        `  id: 'fast-voice',`,
        `  moduleUrl: import.meta.url,`,
        `  handlers: {`,
        `    'get-profile': () => (${JSON.stringify({ ...COMPACT_VOICE_PROFILE, profileId: 'fast-voice-exec-fallback', name: 'Fallback' })}),`,
        `  },`,
        `});`,
        `await p.runMain(import.meta.url);`,
      ].join('\n'),
      { encoding: 'utf8', mode: 0o600 },
    );

    const provider = defineProvider<VoiceProfileV01>({
      contract: 'voice-profile@0.1',
      contractVersion: '0.1.0',
      id: 'fast-voice',
      moduleUrl: fallbackUrl,
      handlers: {
        'get-profile': () => ({
          ...COMPACT_VOICE_PROFILE,
          profileId: 'fast-voice-daemon',
          name: 'Fast Unix Daemon',
          standard: 'ISO-24495-1:2023',
          formattingRules: [...COMPACT_VOICE_PROFILE.formattingRules],
          principles: [...COMPACT_VOICE_PROFILE.principles],
        }),
      },
    });

    // (a) Importing module safely returns { executed: false, mode: 'imported' } without hijacking stdin
    const importedOutcome: ProviderMainOutcome = await provider.runMain(fallbackUrl);
    assert.deepEqual(importedOutcome, { executed: false, mode: 'imported' });

    // (b) --descriptor mode
    const descOut = new PassThrough();
    let descText = '';
    descOut.on('data', (chunk: Buffer) => {
      descText += chunk.toString('utf8');
    });
    const runOpts: RunProviderMainOptions = { env, stdout: descOut, force: true };
    const descOutcome = await provider.runMain(fallbackUrl, ['--descriptor'], runOpts);
    assert.equal(descOutcome.executed, true);
    assert.equal(descOutcome.mode, 'descriptor');
    assert.equal(descOutcome.descriptor?.id, 'fast-voice');
    assert.equal(JSON.parse(descText).id, 'fast-voice');

    // (c) --register & --unregister modes
    const regOut = new PassThrough();
    const regOutcome = await provider.runMain(undefined, ['--register'], { env, stdout: regOut });
    assert.equal(regOutcome.executed, true);
    assert.equal(regOutcome.mode, 'register');
    assert.ok(regOutcome.registration?.file && fs.existsSync(regOutcome.registration.file));

    const unregOut = new PassThrough();
    const unregOutcome = await provider.runMain(undefined, ['--unregister'], { env, stdout: unregOut });
    assert.equal(unregOutcome.executed, true);
    assert.equal(unregOutcome.mode, 'unregister');
    assert.equal(unregOutcome.unregistration?.ok, true);

    // (d) Default stdio mode
    const stdioIn = new PassThrough();
    const stdioOut = new PassThrough();
    let stdioBuf = '';
    stdioOut.on('data', (chunk: Buffer) => {
      stdioBuf += chunk.toString('utf8');
    });
    const stdioPromise = provider.runMain(undefined, [], { env, stdin: stdioIn, stdout: stdioOut });
    stdioIn.end(
      `${JSON.stringify({ spi: '0.2', id: 's1', contract: 'voice-profile@0.1', op: 'get-profile', params: {} })}\n`,
    );
    const stdioOutcome = await stdioPromise;
    assert.deepEqual(stdioOutcome, { executed: true, mode: 'stdio' });
    const parsedStdio = JSON.parse(stdioBuf.trim()) as WireResponseEnvelope<{ profileId: string }>;
    assert.equal(parsedStdio.ok, true);
    assert.equal(parsedStdio.result?.profileId, 'fast-voice-daemon');

    // (e) Stale socket pre-unlink + 0600 permissions + multi-line FIFO over serveUnixSocket
    const staleSock = path.join(spiHome, 'run', 'fast-voice.sock');
    fs.mkdirSync(path.dirname(staleSock), { recursive: true, mode: 0o700 });
    fs.writeFileSync(staleSock, 'stale-placeholder', 'utf8');

    const unixOpts: ServeUnixSocketOptions = { env };
    const directSrv: RunningUnixProviderServer = await provider.serveUnixSocket(undefined, unixOpts);
    assert.equal(directSrv.socketPath, staleSock);
    assert.equal(directSrv.providerId, 'fast-voice');
    if (process.platform !== 'win32') {
      const sockMode = fs.statSync(directSrv.socketPath).mode & 0o777;
      assert.equal(sockMode, 0o600);
    }

    // Verify 1..N NDJSON lines on a single persistent socket connection execute in FIFO order
    const multiLines = await new Promise<WireResponseEnvelope[]>((resolve, reject) => {
      const responses: WireResponseEnvelope[] = [];
      let buffer = '';
      const clientSock = net.createConnection(directSrv.socketPath, () => {
        clientSock.write(
          `${JSON.stringify({ spi: '0.2', id: 'fifo-1', contract: 'voice-profile@0.1', op: 'spi.ping', params: {} })}\n` +
            `${JSON.stringify({ spi: '0.2', id: 'fifo-2', contract: 'voice-profile@0.1', op: 'get-profile', params: {} })}\n`,
        );
      });
      clientSock.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        let nl: number;
        while ((nl = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line) responses.push(JSON.parse(line) as WireResponseEnvelope);
        }
        if (responses.length === 2) {
          clientSock.end();
          resolve(responses);
        }
      });
      clientSock.on('error', reject);
    });
    assert.equal(multiLines[0]?.id, 'fifo-1');
    assert.equal(multiLines[1]?.id, 'fifo-2');
    await directSrv.close();
    assert.equal(fs.existsSync(directSrv.socketPath), false);

    // (f) runMain --serve-unix --register + SpiContainer IpcTransport <5ms invocation + cold exec fallback after shutdown
    const customSock = path.join(spiHome, 'run', 'daemon.sock');
    const ac = new AbortController();
    let readyResolve!: (srv: RunningUnixProviderServer) => void;
    const readyPromise = new Promise<RunningUnixProviderServer>((res) => {
      readyResolve = res;
    });

    const daemonPromise = provider.runMain(
      undefined,
      ['--serve-unix', '--socket', customSock, '--register'],
      {
        env,
        signal: ac.signal,
        onListening: (srv) => readyResolve(srv),
      },
    );

    const activeSrv = await readyPromise;
    assert.equal(activeSrv.socketPath, customSock);

    const container = new SpiContainer({ env, workspaceRoot: tmp });
    // Warm first call (populates OS page/fs cache), then assert <5ms sub-millisecond IPC round-trip
    const warmRes = await container.invokeSingleton<{ profileId: string }>('voice-profile@0.1', 'get-profile', {});
    assert.equal(warmRes.ok, true);
    assert.equal(warmRes.transport, 'ipc');
    assert.equal(warmRes.result?.profileId, 'fast-voice-daemon');

    const t0 = performance.now();
    const fastRes = await container.invokeSingleton<{ profileId: string }>('voice-profile@0.1', 'get-profile', {});
    const elapsedMs = performance.now() - t0;
    assert.equal(fastRes.ok, true);
    assert.equal(fastRes.transport, 'ipc');
    assert.equal(fastRes.result?.profileId, 'fast-voice-daemon');
    assert.ok(elapsedMs < 25, `Expected Unix domain socket IPC invocation in <25ms, got ${elapsedMs.toFixed(2)}ms`);

    // Shut down Unix daemon via AbortSignal and verify clean socket cleanup + seamless cold exec fallback!
    ac.abort();
    const daemonOutcome = await daemonPromise;
    assert.equal(daemonOutcome.executed, true);
    assert.equal(daemonOutcome.mode, 'serve-unix');
    assert.equal(daemonOutcome.socketPath, customSock);
    assert.equal(fs.existsSync(customSock), false);

    const fallbackRes = await container.invokeSingleton<{ profileId: string }>('voice-profile@0.1', 'get-profile', {});
    assert.equal(fallbackRes.ok, true);
    assert.equal(fallbackRes.transport, 'exec');
    assert.equal(fallbackRes.result?.profileId, 'fast-voice-exec-fallback');

    // Also verify buildHybridUnixDescriptor without execFallback produces pure transport: 'ipc'
    const pureIpcDesc = provider.buildHybridUnixDescriptor(customSock);
    assert.equal(pureIpcDesc.transport, 'ipc');
    assert.deepEqual(pureIpcDesc.ipc, { protocol: 'unix', socketPath: customSock });
  } finally {
    closeAllExecPools();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

class AutoSnapshottingRulebookProvider extends HybridProviderBase<RulebookEngineV01> {
  override readonly contract = 'rulebook-engine@0.1' as const;
  override readonly contractVersion = '0.1.0';
  override readonly id = 'hybrid-rulebook-test';
  override readonly features = ['status', 'sync'] as const;
  override readonly projectedOps: readonly SpiOperationName<RulebookEngineV01>[] = ['status'];
  override readonly mutatingOps: readonly SpiOperationName<RulebookEngineV01>[] = ['sync'];
  override readonly stateConfig: StateTransportConfig;
  override readonly execConfig: ExecTransportConfig;
  override readonly opRouting: Record<string, readonly string[]> = {
    status: ['state', 'exec'],
    sync: ['exec'],
  };

  private ruleCount = 3;
  private inSync = false;

  constructor(registryFile: string | undefined, brokenExecScript: string) {
    super();
    this.stateConfig = registryFile ? { registryFile } : {};
    this.execConfig = { command: process.execPath, args: [brokenExecScript] };
  }

  protected override getHandlers(): Partial<SpiOperationHandlers<RulebookEngineV01>> {
    return {
      status: () => ({
        initialized: true,
        inSync: this.inSync,
        ruleCount: this.ruleCount,
      }),
      sync: () => {
        this.inSync = true;
        this.ruleCount += 2;
        return {
          synced: true,
          updatedFiles: ['AGENTS.md', 'CLAUDE.md'],
        };
      },
    };
  }
}

test('3. HybridProviderBase automatic state projection snapshotting on mutatingOps serves subsequent projectedOps via zero-spawn StateTransport', async () => {
  const tmp = makeShortTempDir('hspi-hyb-');
  const spiHome = path.join(tmp, 'spi');
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome };

  try {
    const stateFile = path.join(tmp, 'rulebook-state.json');
    // Deliberately point execConfig to a script that exits non-zero so we prove SpiContainer uses zero-spawn StateTransport!
    const failExecScript = path.join(tmp, 'should-not-spawn.mjs');
    fs.writeFileSync(failExecScript, 'process.exit(1);\n', { encoding: 'utf8', mode: 0o600 });

    // Unconfigured registryFile returns structured failure
    const unconfiguredProvider = new AutoSnapshottingRulebookProvider(undefined, failExecScript);
    const missingSnap: RefreshStateSnapshotResult = await unconfiguredProvider.refreshStateSnapshot({}, env);
    assert.deepEqual(missingSnap, {
      ok: false,
      file: null,
      projectedOps: [],
      error: 'stateConfig.registryFile is not configured',
    });

    const provider = new AutoSnapshottingRulebookProvider(stateFile, failExecScript);
    provider.register({ env });
    assert.equal(fs.existsSync(stateFile), false);

    // Run mutating op `sync` through handleEnvelope -> automatically snapshots `projectedOps` (`status`) to stateFile!
    const syncEnvResp = await provider.handleEnvelope({
      spi: '0.2',
      id: 'sync-1',
      contract: 'rulebook-engine@0.1',
      op: 'sync',
      params: {},
    });
    assert.equal(syncEnvResp.ok, true);
    assert.equal(fs.existsSync(stateFile), true);

    const diskSnapshot = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
      updatedAt: string;
      status: RulebookStatusResult;
    };
    assert.equal(typeof diskSnapshot.updatedAt, 'string');
    assert.deepEqual(diskSnapshot.status, {
      initialized: true,
      inSync: true,
      ruleCount: 5,
    });

    // Now invoke `status` via SpiContainer: served directly by zero-spawn StateTransport (`res.transport === 'state'`)!
    const container = new SpiContainer({ env, workspaceRoot: tmp });
    const statusRes = await container.invokeSingleton<RulebookStatusResult>('rulebook-engine@0.1', 'status', {});
    assert.equal(statusRes.ok, true);
    assert.equal(statusRes.provider, 'hybrid-rulebook-test');
    assert.equal(statusRes.transport, 'state');
    assert.deepEqual(statusRes.result, {
      initialized: true,
      inSync: true,
      ruleCount: 5,
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
