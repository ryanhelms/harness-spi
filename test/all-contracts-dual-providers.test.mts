import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildCatalog } from '../catalog/build-catalog.mts';
import { registerAllReferenceProviders } from '../examples/register-all.mts';
import type { InvokeActionResult } from '../lib/cli-core.mts';
import { handleRpc } from '../lib/mcp.mts';
import { registerProvider } from '../lib/container.mts';
import { startCatalogServer } from '../server/node-server.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

interface TckToolPayload {
  readonly view: string;
  readonly tck: {
    readonly ok: boolean;
    readonly provider?: string;
    readonly summary?: {
      readonly total: number;
      readonly executed: number;
      readonly passed: number;
      readonly skipped: number;
      readonly failed: number;
    };
    readonly checks?: readonly { readonly id: string; readonly passed: boolean; readonly detail: string }[];
  };
}

interface InvokeToolPayload<TOut = Record<string, unknown>> {
  readonly view: string;
  readonly invocation: InvokeActionResult<TOut>;
}

async function callMcp<TResult>(
  name: string,
  args: Record<string, unknown>,
  ctx: { readonly defaultCwd: string; readonly env: NodeJS.ProcessEnv },
): Promise<TResult> {
  const resp = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ctx);
  assert.ok(resp?.result?.structuredContent, JSON.stringify(resp));
  return resp.result.structuredContent as TResult;
}

test('All 8 new reference contract providers pass spi_tck_verify and spi_invoke with output schema validation (including single-provider collection swaps)', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-dual-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  const maildirRoot = path.join(tmp, 'maildir');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: tmp,
    XDG_CONFIG_HOME: path.join(tmp, 'xdg-config'),
    XDG_DATA_HOME: path.join(tmp, 'xdg-data'),
    XDG_STATE_HOME: path.join(tmp, 'xdg-state'),
    HARNESS_SPI_HOME: spiHome,
    HARNESS_SPI_MAILDIR_ROOT: maildirRoot,
    HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl,
  };
  const ctx = { defaultCwd: REPO_ROOT, env };

  try {
    const reg = registerAllReferenceProviders({ env, includeVoice: false });
    assert.equal(reg.length, 8);

    const tckTargets: readonly { readonly contract: string; readonly provider: string }[] = [
      { contract: 'dlp-sanitizer@0.1', provider: 'structured-pii-dlp' },
      { contract: 'agent-invocation@0.1', provider: 'local-cli-invoker' },
      { contract: 'agent-messaging@1', provider: 'xdg-maildir-spool' },
      { contract: 'harness-catalog@1', provider: 'community-ide-catalog' },
      { contract: 'harness-discovery@1', provider: 'live-path-probe' },
      { contract: 'plugin-lifecycle@0.1', provider: 'local-plugin-auditor' },
      { contract: 'rulebook-engine@0.1', provider: 'markdown-rules-inspector' },
      { contract: 'secret-provider@0.1', provider: 'local-keychain-vault' },
    ];

    for (const target of tckTargets) {
      const res = await callMcp<TckToolPayload>(
        'spi_tck_verify',
        { contract: target.contract, provider: target.provider },
        ctx,
      );
      assert.equal(res.tck.ok, true, `${target.contract}/${target.provider}: ${JSON.stringify(res.tck)}`);
      assert.equal(res.tck.provider, target.provider);
      assert.equal(res.tck.summary?.failed, 0, `${target.contract}/${target.provider} failed checks`);
      assert.ok((res.tck.summary?.passed ?? 0) >= 2);
    }

    // Verify single-provider explicit swap on `collection` contracts now validates outputSchema!
    const catOut = await callMcp<InvokeToolPayload<{ readonly definitions: readonly { readonly id: string }[] }>>(
      'spi_invoke',
      { contract: 'harness-catalog@1', op: 'list-definitions', provider: 'community-ide-catalog', params: {} },
      ctx,
    );
    assert.equal(catOut.invocation.ok, true);
    assert.equal(catOut.invocation.validation?.output?.ok, true);
    assert.ok((catOut.invocation.output?.definitions.length ?? 0) >= 4);

    // Also register a static context-provider@1 contributor and verify collection single-provider validation
    registerProvider(
      {
        contract: 'context-provider@1',
        contractVersion: '1.0.0',
        id: 'sample-context-static',
        priority: 75,
        features: ['collect'],
        transport: 'static',
        static: {
          collect: {
            items: [{ id: 'test-item', priority: 90, tokens: 8, markdown: '## Test Context\n- Verified' }],
          },
        },
      },
      { env },
    );
    const ctxOut = await callMcp<InvokeToolPayload<{ readonly items: readonly { readonly id: string }[] }>>(
      'spi_invoke',
      { contract: 'context-provider@1', op: 'collect', provider: 'sample-context-static', params: { repoRoot: '.', maxTokens: 500 } },
      ctx,
    );
    assert.equal(ctxOut.invocation.ok, true);
    assert.equal(ctxOut.invocation.validation?.output?.ok, true);

    // Verify PII scanning detects & redacts email PII without secret-literal triggers
    const scanOut = await callMcp<InvokeToolPayload<{ readonly decision: string; readonly clean: boolean; readonly findingCount: number }>>(
      'spi_invoke',
      {
        contract: 'dlp-sanitizer@0.1',
        op: 'scan-payload',
        provider: 'structured-pii-dlp',
        params: {
          text: 'Send alert to ops@example.com for staging check',
          payload: { owner: 'dev@example.org' },
          failOnSeverity: 'high',
        },
      },
      ctx,
    );
    assert.equal(scanOut.invocation.ok, true);
    assert.equal(scanOut.invocation.validation?.output?.ok, true);
    assert.equal(scanOut.invocation.output?.decision, 'ask');
    assert.equal(scanOut.invocation.output?.clean, false);
    assert.ok((scanOut.invocation.output?.findingCount ?? 0) >= 2);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
