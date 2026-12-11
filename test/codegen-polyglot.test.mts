import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { buildCatalog } from '../catalog/build-catalog.mts';
import { CONTRACTS } from '../catalog/src/contracts.mts';
import { KERNEL_TCK, type KernelTckDocument } from '../catalog/src/kernel-tck.mts';
import { TCK_SUITES } from '../catalog/src/tck.mts';
import { runCliAction } from '../lib/cli-core.mts';
import { createCodegenEngine, goModulePath } from '../lib/codegen-core/index.mts';
import { registerProvider } from '../lib/container.mts';
import { handleRpc } from '../lib/mcp.mts';
import {
  runGoKernelTck,
  runPythonKernelTck,
  runTypeScriptKernelTckAsync,
  verifyLanguageTarget,
} from '../lib/spi-codegen/index.mts';
import { SpiTckRunner } from '../lib/tck.mts';
import { startCatalogServer } from '../server/node-server.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('Portable kernel-tck.json builds into catalog, serves over HTTP, and passes in TS + Python + Go', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-ktck-'));
  const catalogDir = path.join(tmp, 'catalog');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });

  try {
    const builtPath = path.join(catalogDir, 'v0.1', 'tck', 'kernel-tck.json');
    assert.ok(fs.existsSync(builtPath), 'kernel-tck.json missing from built catalog');

    const resp = await fetch(`${srv.baseUrl}/v0.1/tck/kernel-tck.json`);
    assert.equal(resp.status, 200);
    const servedTck = (await resp.json()) as KernelTckDocument;
    assert.equal(servedTck.kernelTckVersion, KERNEL_TCK.kernelTckVersion);

    // 1. TypeScript kernel parity
    await runTypeScriptKernelTckAsync(servedTck);

    // 2. Python 3.11+ Tier-B stdlib kernel parity
    const engine = createCodegenEngine();
    const policy = CONTRACTS.find((c) => c.id === 'policy-guard@1')!;
    const pyBundle = engine.generate(policy, { tck: TCK_SUITES['policy-guard@1'] ?? null, target: 'py' });
    const pyDir = path.join(tmp, 'py-kernel');
    fs.mkdirSync(pyDir, { recursive: true });
    for (const f of pyBundle.files) fs.writeFileSync(path.join(pyDir, f.path), f.content, 'utf8');
    runPythonKernelTck(pyDir, builtPath);

    // 3. Go 1.22+ Tier-B stdlib kernel parity
    const goBundle = engine.generate(policy, { tck: TCK_SUITES['policy-guard@1'] ?? null, target: 'go' });
    const goDir = path.join(tmp, 'go-kernel');
    fs.mkdirSync(goDir, { recursive: true });
    for (const f of goBundle.files) fs.writeFileSync(path.join(goDir, f.path), f.content, 'utf8');
    runGoKernelTck(goDir, builtPath);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Polyglot Python 3.11+ & Go 1.22+ codegen for policy-guard@1, voice-profile@0.1, dlp-sanitizer@0.1, agent-invocation@0.1: native unittest + go test + SpiTckRunner verify', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-poly-gen-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  try {
    const engine = createCodegenEngine();
    const targetContracts = ['policy-guard@1', 'voice-profile@0.1', 'dlp-sanitizer@0.1', 'agent-invocation@0.1'];

    for (const cid of targetContracts) {
      const contract = CONTRACTS.find((c) => c.id === cid)!;
      const tck = TCK_SUITES[cid] ?? null;

      // Python generate + unittest
      const pyBundle = engine.generate(contract, { tck, target: 'py' });
      const pyDir = path.join(tmp, 'py', contract.id.replace(/\//g, '__'));
      fs.mkdirSync(pyDir, { recursive: true });
      for (const f of pyBundle.files) fs.writeFileSync(path.join(pyDir, f.path), f.content, 'utf8');
      execFileSync('python3', ['-m', 'unittest', 'discover', '-s', pyDir, '-p', 'test_*.py'], { cwd: pyDir, stdio: 'pipe' });

      // Go generate + go test
      const goBundle = engine.generate(contract, { tck, target: 'go' });
      const goDir = path.join(tmp, 'go', contract.id.replace(/\//g, '__'));
      fs.mkdirSync(goDir, { recursive: true });
      for (const f of goBundle.files) fs.writeFileSync(path.join(goDir, f.path), f.content, 'utf8');
      execFileSync('go', ['test', './...'], { cwd: goDir, stdio: 'pipe' });
    }

    // Cross-language TCK check via SpiTckRunner for generated Python & Go voice-profile@0.1 providers
    const pyVoiceDir = path.join(tmp, 'py', 'voice-profile@0.1');
    const pyEntry = path.join(pyVoiceDir, 'run_voice_provider.py');
    fs.writeFileSync(
      pyEntry,
      `from mock import MockVoiceProfileV01Provider\nMockVoiceProfileV01Provider().run_stdio("py-gen-voice")\n`,
      'utf8',
    );
    registerProvider(
      {
        contract: 'voice-profile@0.1',
        contractVersion: '0.1.0',
        id: 'py-gen-voice',
        features: ['get-profile', 'render-directives', 'transform-text', 'audit-text'],
        transport: 'exec',
        exec: { command: 'python3', args: [pyEntry], timeoutMs: 5000 },
      },
      { env },
    );

    const goVoiceDir = path.join(tmp, 'go', 'voice-profile@0.1');
    const goMainDir = path.join(goVoiceDir, 'cmd');
    const goBin = path.join(goVoiceDir, 'voice-provider-bin');
    fs.mkdirSync(goMainDir, { recursive: true });
    fs.writeFileSync(
      path.join(goMainDir, 'main.go'),
      `package main\nimport spi "${goModulePath('voice-profile@0.1')}"\nfunc main() { spi.RunExecProvider("go-gen-voice", spi.NewMockVoiceProfileV01Provider().Handlers()) }\n`,
      'utf8',
    );
    execFileSync('go', ['build', '-o', goBin, './cmd'], { cwd: goVoiceDir, stdio: 'pipe' });
    registerProvider(
      {
        contract: 'voice-profile@0.1',
        contractVersion: '0.1.0',
        id: 'go-gen-voice',
        features: ['get-profile', 'render-directives', 'transform-text', 'audit-text'],
        transport: 'exec',
        exec: { command: goBin, args: [], timeoutMs: 5000 },
      },
      { env },
    );

    const runner = new SpiTckRunner({ env, workspaceRoot: tmp });
    for (const pid of ['py-gen-voice', 'go-gen-voice']) {
      const report = await runner.verify({ contractId: 'voice-profile@0.1', providerId: pid, env, workspaceRoot: tmp });
      assert.equal(report.ok, true, `SpiTckRunner failed for ${pid}: ${JSON.stringify(report.checks, null, 2)}`);
      assert.equal(report.summary?.failed, 0);
      assert.ok((report.summary?.passed ?? 0) >= 8);
    }
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 3 & 4 CLI/MCP: harness-spi codegen, spi_codegen MCP, Tier-A bridge, add-target, and verify-target', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-cli-codegen-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  try {
    // 1. CLI `harness-spi codegen` for Tier-A bridge
    const bridgeOutDir = path.join(tmp, 'bridge-out');
    const { stdout: bridgeCliRaw } = await execFileAsync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'harness-spi.mts'), 'codegen', 'policy-guard@1', '--lang', 'bridge', '--out', bridgeOutDir],
      { cwd: tmp, env, encoding: 'utf8' },
    );
    const bridgeCli = JSON.parse(bridgeCliRaw) as { ok: boolean; lang: string; files: string[] };
    assert.equal(bridgeCli.ok, true);
    assert.equal(bridgeCli.lang, 'bridge');
    assert.ok(fs.existsSync(path.join(bridgeOutDir, 'spi-bridge.sh')));
    assert.ok(fs.existsSync(path.join(bridgeOutDir, 'spi_bridge.rb')));
    assert.ok(fs.existsSync(path.join(bridgeOutDir, 'spi_bridge.rs')));
    assert.ok(fs.existsSync(path.join(bridgeOutDir, 'spi_bridge.swift')));
    execFileSync('bash', [path.join(bridgeOutDir, 'bridge_test.sh')], { cwd: bridgeOutDir, stdio: 'pipe' });

    // 2. MCP `spi_codegen` subprocess-delegated tool
    const mcpOutDir = path.join(tmp, 'mcp-py-out');
    const mcpResp = await handleRpc(
      {
        jsonrpc: '2.0',
        id: 42,
        method: 'tools/call',
        params: {
          name: 'spi_codegen',
          arguments: {
            contract: 'rulebook-engine@0.1',
            lang: 'py',
            out: mcpOutDir,
            provider_id: 'rulebook-py',
          },
        },
      },
      { defaultCwd: tmp, env },
    );
    const sc = mcpResp?.result?.structuredContent as { ok?: boolean; contract?: string; lang?: string; files?: string[] } | undefined;
    assert.equal(sc?.ok, true, JSON.stringify(mcpResp));
    assert.equal(sc?.contract, 'rulebook-engine@0.1');
    assert.equal(sc?.lang, 'py');
    assert.ok(fs.existsSync(path.join(mcpOutDir, 'spi_kernel.py')));
    assert.ok(fs.existsSync(path.join(mcpOutDir, 'provider-descriptor.rulebook-engine@0.1.json')));
    execFileSync('python3', ['-m', 'unittest', 'discover', '-s', mcpOutDir, '-p', 'test_*.py'], { cwd: mcpOutDir, stdio: 'pipe' });

    // 3. Phase 4 `codegen add-target` scaffold
    const rustTargetDir = path.join(tmp, 'new-target');
    const addRes = await runCliAction('codegen.addTarget', { lang: 'rust', out: rustTargetDir }, { env, cwd: tmp });
    assert.equal(addRes.ok, true);
    assert.equal(addRes.lang, 'rust');
    assert.ok(fs.existsSync(path.join(rustTargetDir, 'rust.mts')));
    assert.ok(fs.existsSync(path.join(rustTargetDir, 'target-checklist.json')));

    // 4. Phase 4 `codegen verify-target` zero-trust runner (py & go)
    const verifyPy = await verifyLanguageTarget({ lang: 'py', env, workspaceRoot: tmp });
    assert.equal(verifyPy.ok, true, JSON.stringify(verifyPy));
    assert.equal(verifyPy.stages.generate.ok, true);
    assert.equal(verifyPy.stages.nativeTests.ok, true);
    assert.equal(verifyPy.stages.kernelTck.ok, true);
    assert.equal(verifyPy.stages.crossLanguageTck.ok, true);

    const verifyGo = await verifyLanguageTarget({ lang: 'go', env, workspaceRoot: tmp });
    assert.equal(verifyGo.ok, true, JSON.stringify(verifyGo));
    assert.equal(verifyGo.stages.generate.ok, true);
    assert.equal(verifyGo.stages.nativeTests.ok, true);
    assert.equal(verifyGo.stages.kernelTck.ok, true);
    assert.equal(verifyGo.stages.crossLanguageTck.ok, true);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
