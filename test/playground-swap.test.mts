import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCatalog } from '../catalog/build-catalog.mts';
import type { CompareActionResult, InvokeActionResult } from '../lib/cli-core.mts';
import { bindContract, readUserBindings, registerProvider } from '../lib/container.mts';
import { handleRpc, STUDIO_RESOURCE_URI } from '../lib/mcp.mts';
import { startCatalogServer } from '../server/node-server.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

async function callMcp<TResult = Record<string, unknown>>(
  name: string,
  args: Record<string, unknown>,
  ctx: { defaultCwd: string; env: NodeJS.ProcessEnv },
): Promise<TResult> {
  const resp = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx);
  assert.ok(resp?.result?.structuredContent, JSON.stringify(resp));
  return resp.result.structuredContent as TResult;
}

test('Studio Playground & Implementation Swapper: invoke single swaps (non-destructive), inline-mock schema check, and side-by-side compare diffs', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-pg-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };
  const ctx = { defaultCwd: tmp, env };

  try {
    // Register 3 distinct harness-discovery@1 implementations (static, bash, python)
    const staticDesc = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'examples', 'static-provider', 'harness-discovery.json'), 'utf8'),
    );
    registerProvider(staticDesc, { env });
    registerProvider(
      {
        contract: 'harness-discovery@1',
        contractVersion: '1.0.0',
        id: 'example-bash-discovery',
        priority: 120,
        features: ['detect', 'resolve-homes'],
        transport: 'exec',
        exec: { command: '/bin/bash', args: [path.join(REPO_ROOT, 'examples', 'bash-provider', 'detect.sh')] },
      },
      { env },
    );
    registerProvider(
      {
        contract: 'harness-discovery@1',
        contractVersion: '1.0.0',
        id: 'example-python-discovery',
        priority: 130,
        features: ['detect', 'resolve-homes', 'get-harness'],
        transport: 'exec',
        exec: { command: 'python3', args: [path.join(REPO_ROOT, 'examples', 'python-provider', 'detect.py')] },
      },
      { env },
    );

    // Pin user binding to example-static-inventory so we can prove explicit swaps do NOT mutate bindings!
    bindContract('harness-discovery@1', { provider: 'example-static-inventory', scope: 'user', env });

    // 1. Auto invoke resolves the pinned user binding (example-static-inventory)
    const autoOut = await callMcp<{ view: string; invocation: InvokeActionResult<{ detectedIds: string[] }> }>(
      'spi_invoke',
      { contract: 'harness-discovery@1', op: 'detect', provider: 'auto', params: { scope: 'global' } },
      ctx,
    );
    assert.equal(autoOut.view, 'playground');
    assert.equal(autoOut.invocation.ok, true);
    assert.equal(autoOut.invocation.provider, 'example-static-inventory');
    assert.equal(autoOut.invocation.validation?.output?.ok, true);
    assert.deepEqual(autoOut.invocation.output?.detectedIds, ['claude', 'codex', 'cursor']);

    // 2. Explicitly swap to Python exec provider -> different output, schema valid, bindings untouched!
    const pyOut = await callMcp<{ view: string; invocation: InvokeActionResult<{ detectedIds: string[] }> }>(
      'spi_invoke',
      { contract: 'harness-discovery@1', op: 'detect', provider: 'example-python-discovery', params: { scope: 'global' } },
      ctx,
    );
    assert.equal(pyOut.invocation.ok, true);
    assert.equal(pyOut.invocation.provider, 'example-python-discovery');
    assert.equal(pyOut.invocation.tier, 'explicit-swap');
    assert.equal(pyOut.invocation.transport, 'exec');
    assert.equal(pyOut.invocation.validation?.output?.ok, true);
    assert.deepEqual(pyOut.invocation.output?.detectedIds, ['claude', 'codex']);

    // Verify user binding was NOT mutated by explicit swap
    assert.equal(readUserBindings({ env }).contracts['harness-discovery@1']?.provider, 'example-static-inventory');

    // 3. Inline-mock swap catches outputSchema violations (missing required harnesses{})!
    const badMock = await callMcp<{ view: string; invocation: InvokeActionResult }>(
      'spi_invoke',
      {
        contract: 'harness-discovery@1',
        op: 'detect',
        provider: 'inline-mock',
        params: { scope: 'global' },
        mock_result: { detectedIds: ['mock-only'] }, // missing required "harnesses"!
      },
      ctx,
    );
    assert.equal(badMock.invocation.ok, true);
    assert.equal(badMock.invocation.provider, 'inline-mock');
    assert.equal(badMock.invocation.validation?.output?.ok, false);
    assert.ok(badMock.invocation.validation?.output?.errors.some((e: string) => e.includes('harnesses')));

    // 4. Side-by-side compare across all 3 real providers + valid inline-mock!
    const cmpOut = await callMcp<{ view: string; comparison: CompareActionResult }>(
      'spi_compare_providers',
      {
        contract: 'harness-discovery@1',
        op: 'detect',
        params: { scope: 'global' },
        providers: ['example-static-inventory', 'example-bash-discovery', 'example-python-discovery'],
        mock_result: { detectedIds: ['claude', 'codex', 'cursor'], harnesses: {} },
      },
      ctx,
    );
    assert.equal(cmpOut.view, 'playground');
    assert.equal(cmpOut.comparison.ok, true);
    assert.equal(cmpOut.comparison.runs.length, 4);
    assert.equal(cmpOut.comparison.summary.succeeded, 4);
    assert.equal(cmpOut.comparison.summary.failed, 0);
    assert.equal(cmpOut.comparison.summary.allSchemaValid, true);
    assert.equal(cmpOut.comparison.summary.identicalOutputs, false);
    assert.ok(cmpOut.comparison.summary.fastestProvider);
    const pyRun = cmpOut.comparison.runs.find((r) => r.provider === 'example-python-discovery');
    assert.equal(pyRun?.diffFromBaseline.identical, false);
    assert.ok(pyRun?.diffFromBaseline.changed.includes('detectedIds'));

    // 5. Studio HTML bundle includes the new Playground tab + spi_invoke + spi_compare_providers!
    const studioRead = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: STUDIO_RESOURCE_URI } }, ctx);
    const html = studioRead?.result?.contents?.[0]?.text || '';
    assert.match(html, /Playground/);
    assert.match(html, /spi_invoke/);
    assert.match(html, /spi_compare_providers/);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
