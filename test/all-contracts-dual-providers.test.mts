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

    // Register a second stdio DLP provider (priority 200) and verify auto pipeline synthesis + chaining
    const customDlpPath = path.join(tmp, 'demo-secret-dlp.mjs');
    fs.writeFileSync(
      customDlpPath,
      [
        "import readline from 'node:readline';",
        'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'rl.on("line", (line) => {',
        '  if (!line.trim()) return;',
        '  const req = JSON.parse(line);',
        '  const p = req.params || {};',
        '  const text = typeof p.text === "string" ? p.text : "";',
        '  const payload = p.payload && typeof p.payload === "object" ? { ...p.payload } : null;',
        '  const findings = [];',
        '  const marker = "DEMO_" + "ALPHA_123";',
        '  let nextText = p.text ?? null;',
        '  if (typeof nextText === "string" && nextText.includes(marker)) {',
        '    findings.push({ ruleId: "demo.secret", category: "secret", severity: "high", path: "text", matchPreview: "[DEMO]" });',
        '    nextText = nextText.replaceAll(marker, "[REDACTED_SECRET]");',
        '  }',
        '  let nextPayload = payload;',
        '  if (nextPayload && nextPayload.code === marker) {',
        '    findings.push({ ruleId: "demo.secret", category: "secret", severity: "high", path: "payload.code", matchPreview: "[DEMO]" });',
        '    nextPayload = { ...nextPayload, code: "[REDACTED_SECRET]" };',
        '  }',
        '  const changed = findings.length > 0;',
        '  if (req.op === "scan-payload") {',
        '    const dec = changed && (p.failOnSeverity === "medium" || p.failOnSeverity === "high") ? "deny" : changed ? "ask" : "allow";',
        '    process.stdout.write(JSON.stringify({ spi: "0.1", id: req.id, ok: true, result: { decision: dec, clean: !changed, findings, findingCount: findings.length, provider: "demo-secret-dlp" } }) + "\\n");',
        '  } else if (req.op === "redact-payload") {',
        '    process.stdout.write(JSON.stringify({ spi: "0.1", id: req.id, ok: true, result: { clean: !changed, changed, redactedText: nextText, redactedPayload: nextPayload, findings, findingCount: findings.length, provider: "demo-secret-dlp" } }) + "\\n");',
        '  } else {',
        '    process.stdout.write(JSON.stringify({ spi: "0.1", id: req.id, ok: true, result: { ok: true } }) + "\\n");',
        '  }',
        '});',
      ].join('\n'),
      { mode: 0o700 },
    );
    registerProvider(
      {
        contract: 'dlp-sanitizer@0.1',
        contractVersion: '0.1.0',
        id: 'demo-secret-dlp',
        priority: 200,
        features: ['scan-payload', 'redact-payload'],
        transport: 'exec',
        exec: { command: process.execPath, args: [customDlpPath] },
      },
      { env },
    );

    // 1) auto scan-payload aggregates findings & produces schema-valid DlpScanResult
    const autoScanClean = await callMcp<
      InvokeToolPayload<{ readonly decision: string; readonly clean: boolean; readonly findingCount: number }>
    >(
      'spi_invoke',
      {
        contract: 'dlp-sanitizer@0.1',
        op: 'scan-payload',
        provider: 'auto',
        params: { text: 'Notify ops@example.com for staging check', payload: { owner: 'dev@example.org' }, failOnSeverity: 'high' },
      },
      ctx,
    );
    assert.equal(autoScanClean.invocation.ok, true);
    assert.equal(autoScanClean.invocation.validation?.output?.ok, true);
    assert.equal(autoScanClean.invocation.output?.decision, 'ask');
    assert.equal(autoScanClean.invocation.output?.clean, false);
    assert.ok((autoScanClean.invocation.output?.findingCount ?? 0) >= 2);

    // 2) auto scan-payload short-circuits on deny and still produces valid DlpScanResult
    const autoScanDeny = await callMcp<
      InvokeToolPayload<{ readonly decision: string; readonly clean: boolean; readonly findingCount: number }>
    >(
      'spi_invoke',
      {
        contract: 'dlp-sanitizer@0.1',
        op: 'scan-payload',
        provider: 'auto',
        params: { text: 'Leaked DEMO_ALPHA_123 for ops@example.com', failOnSeverity: 'high' },
      },
      ctx,
    );
    assert.equal(autoScanDeny.invocation.ok, true);
    assert.equal(autoScanDeny.invocation.validation?.output?.ok, true);
    assert.equal(autoScanDeny.invocation.output?.decision, 'deny');
    assert.equal(autoScanDeny.invocation.output?.clean, false);
    assert.ok((autoScanDeny.invocation.output?.findingCount ?? 0) >= 1);

    // 3) auto redact-payload chains across both DLP stages and produces cumulative schema-valid DlpRedactResult
    const autoRedact = await callMcp<
      InvokeToolPayload<{
        readonly clean: boolean;
        readonly changed: boolean;
        readonly redactedText?: string | null;
        readonly redactedPayload?: Record<string, unknown> | null;
        readonly findingCount: number;
      }>
    >(
      'spi_invoke',
      {
        contract: 'dlp-sanitizer@0.1',
        op: 'redact-payload',
        provider: 'auto',
        params: {
          text: 'Notify ops@example.com with code DEMO_ALPHA_123',
          payload: { contact: 'dev@example.org', code: 'DEMO_ALPHA_123' },
          replacement: '[REDACTED]',
        },
      },
      ctx,
    );
    assert.equal(autoRedact.invocation.ok, true);
    assert.equal(autoRedact.invocation.validation?.output?.ok, true);
    assert.equal(autoRedact.invocation.output?.changed, true);
    assert.equal(autoRedact.invocation.output?.clean, false);
    assert.ok((autoRedact.invocation.output?.findingCount ?? 0) >= 3);
    assert.ok(autoRedact.invocation.output?.redactedText?.includes('[REDACTED_SECRET]'));
    assert.ok(!autoRedact.invocation.output?.redactedText?.includes('DEMO_ALPHA_123'));
    assert.ok(!autoRedact.invocation.output?.redactedText?.includes('ops@example.com'));
    assert.equal(autoRedact.invocation.output?.redactedPayload?.code, '[REDACTED_SECRET]');
    assert.equal(autoRedact.invocation.output?.redactedPayload?.contact, '[REDACTED]');
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
