import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog } from '../catalog/build-catalog.mjs';
import { bindContract, createSpiContainer, registerProvider } from '../lib/container.mjs';
import { runTckVerification } from '../lib/tck.mjs';
import { startCatalogServer } from '../server/node-server.mjs';
import { startExampleUnixDiscoveryServer } from '../examples/unix-ipc-provider/server.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('Polyglot Provider Swap & Live HTTP TCK Conformance: static JSON, Bash, Python, and Unix IPC all pass 100%', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-poly-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  const sockPath = path.join(spiHome, 'run', 'poly-ipc.sock');
  const ipcSrv = await startExampleUnixDiscoveryServer(sockPath, { env });

  try {
    // 1. Register Static JSON provider
    const staticDesc = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'examples', 'static-provider', 'harness-discovery.json'), 'utf8'),
    );
    registerProvider(staticDesc, { env });

    // 2. Register Bash exec provider
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'example-bash-discovery',
        priority: 120,
        features: ['detect', 'resolve-homes'],
        transport: 'exec',
        exec: { command: '/bin/bash', args: [path.join(ROOT, 'examples', 'bash-provider', 'detect.sh')] },
      },
      { env },
    );

    // 3. Register Python exec provider
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'example-python-discovery',
        priority: 130,
        features: ['detect', 'resolve-homes', 'get-harness'],
        transport: 'exec',
        exec: { command: 'python3', args: [path.join(ROOT, 'examples', 'python-provider', 'detect.py')] },
      },
      { env },
    );

    // 4. Register Unix Socket IPC provider
    registerProvider(
      {
        contract: 'harness-discovery@1',
        id: 'example-unix-ipc-discovery',
        priority: 140,
        features: ['detect', 'resolve-homes'],
        transport: 'ipc',
        ipc: { protocol: 'unix', socketPath: sockPath, timeoutMs: 1500 },
      },
      { env },
    );

    // Run live HTTP-fetched TCK suite against ALL 4 providers!
    for (const id of [
      'example-static-inventory',
      'example-bash-discovery',
      'example-python-discovery',
      'example-unix-ipc-discovery',
    ]) {
      const report = await runTckVerification({ contractId: 'harness-discovery@1', providerId: id, env, workspaceRoot: tmp });
      assert.equal(report.ok, true, `TCK failed for ${id}: ${JSON.stringify(report.checks, null, 2)}`);
      assert.equal(report.summary.failed, 0);
      assert.ok(report.summary.passed >= 6);
    }

    // Prove identical consumer call swaps seamlessly across all 4 providers just by changing bindings!
    const container = createSpiContainer({ env, workspaceRoot: tmp });
    const expectedByProvider = {
      'example-static-inventory': ['claude', 'codex', 'cursor'],
      'example-bash-discovery': ['claude', 'cursor'],
      'example-python-discovery': ['claude', 'codex'],
      'example-unix-ipc-discovery': ['claude', 'windsurf'],
    };

    for (const [id, expectedIds] of Object.entries(expectedByProvider)) {
      bindContract('harness-discovery@1', { provider: id, scope: 'user', env });
      const res = await container.invokeSingleton('harness-discovery@1', 'detect', { scope: 'global' });
      assert.equal(res.ok, true);
      assert.equal(res.provider, id);
      assert.deepEqual(res.result.detectedIds, expectedIds);
    }
  } finally {
    await ipcSrv.close();
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
