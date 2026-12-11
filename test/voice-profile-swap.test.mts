import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildCatalog } from '../catalog/build-catalog.mts';
import { registerAllVoiceProviders } from '../examples/voice-providers/register-all.mts';
import { runCliAction } from '../lib/cli-core.mts';
import { HarnessSpiClient } from '../lib/client.mts';
import { writeUserBindings } from '../lib/container.mts';
import { runTckVerification } from '../lib/tck.mts';
import type { VoiceAuditResult, VoiceTransformResult } from '../lib/types.mts';
import { startCatalogServer } from '../server/node-server.mts';

const SAMPLE_COMPLEX_INPUT =
  'Prior to commencing the deployment procedure, it is important to note that personnel must utilize the verification script in order to ascertain whether the configuration was validated properly — because in the event that any check fails, the rollback pipeline will be automatically triggered to facilitate rapid remediation.';

const VOICE_IDS = ['iso-24495-plain-english', 'asd-ste100', 'executive-bluf', 'w3c-coga-clear'] as const;

test('voice-profile@0.1: all 4 standards pass live HTTP-fetched TCK and produce distinct schema-valid outputs for identical input', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-voice-'));
  const catalogDir = path.join(tmp, 'catalog');
  const spiHome = path.join(tmp, 'spi-home');
  buildCatalog(catalogDir);
  const srv = await startCatalogServer({ catalogDir, host: '127.0.0.1', port: 0 });
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: tmp, HARNESS_SPI_HOME: spiHome, HARNESS_SPI_CATALOG_URL: srv.wellKnownUrl };

  try {
    // 1. Register all 4 pluggable AI voice providers
    const registered = registerAllVoiceProviders({ env });
    assert.equal(registered.length, 4);

    // 2. Verify every single voice provider passes 100% of the authoritative HTTP-fetched TCK suite
    for (const id of VOICE_IDS) {
      const report = await runTckVerification({ contractId: 'voice-profile@0.1', env, providerId: id });
      assert.equal(report.ok, true, `TCK failed for ${id}: ${JSON.stringify(report)}`);
      assert.equal(report.contract, 'voice-profile@0.1');
      assert.equal(report.provider, id);
      assert.equal(report.summary?.failed, 0);
      assert.ok((report.summary?.passed ?? 0) >= 5, `Expected >=5 TCK checks passed for ${id}`);
    }

    // 3. Compare all 4 voice providers side-by-side on the EXACT SAME input text via Playground compare engine
    const cmpTransform = await runCliAction(
      'compare',
      {
        contract: 'voice-profile@0.1',
        op: 'transform-text',
        providers: [...VOICE_IDS],
        params: { text: SAMPLE_COMPLEX_INPUT, audience: 'developers', contentType: 'procedural' },
        validateOutput: true,
      },
      { env, cwd: tmp },
    );
    assert.equal(cmpTransform.ok, true);
    assert.equal(cmpTransform.summary.total, 4);
    assert.equal(cmpTransform.summary.succeeded, 4);
    assert.equal(cmpTransform.summary.allSchemaValid, true);
    assert.equal(cmpTransform.summary.identicalOutputs, false);

    const byProvider = new Map<string, VoiceTransformResult>(
      cmpTransform.runs.map((r) => [r.provider, r.output as VoiceTransformResult]),
    );

    const iso = byProvider.get('iso-24495-plain-english')!;
    const ste = byProvider.get('asd-ste100')!;
    const bluf = byProvider.get('executive-bluf')!;
    const coga = byProvider.get('w3c-coga-clear')!;

    // Verify all 4 transformed texts are genuinely unique
    const uniqueTexts = new Set([iso.transformedText, ste.transformedText, bluf.transformedText, coga.transformedText]);
    assert.equal(uniqueTexts.size, 4, 'Expected 4 distinct voice transformations for identical input');

    // Verify standard-specific characteristics
    assert.match(iso.standard, /ISO 24495-1/);
    assert.doesNotMatch(iso.transformedText, /\butilize\b|\bcommencing\b|\bprior to\b|\bin order to\b/i);

    assert.match(ste.standard, /ASD-STE100/);
    assert.match(ste.transformedText, /^1\.\s/m);
    assert.doesNotMatch(ste.transformedText, /\butilize\b|\bcommencing\b|\bascertain\b|—/i);

    assert.match(bluf.standard, /BLUF/);
    assert.match(bluf.transformedText, /^BOTTOM LINE:/);
    assert.ok(bluf.metrics.wordCountAfter < bluf.metrics.wordCountBefore);

    assert.match(coga.standard, /W3C COGA/);
    assert.match(coga.transformedText, /^What to do:/);
    assert.match(coga.transformedText, /Plain terms:/);

    // 4. Compare render-directives across all 4 providers
    const cmpDirectives = await runCliAction(
      'compare',
      {
        contract: 'voice-profile@0.1',
        op: 'render-directives',
        providers: [...VOICE_IDS],
        params: { audience: 'engineers', channel: 'cli', task: 'explain rollback procedure' },
        validateOutput: true,
      },
      { env, cwd: tmp },
    );
    assert.equal(cmpDirectives.ok, true);
    assert.equal(cmpDirectives.summary.succeeded, 4);
    assert.equal(cmpDirectives.summary.allSchemaValid, true);
    assert.equal(cmpDirectives.summary.identicalOutputs, false);

    // 5. Compare audit-text across all 4 providers (all should flag violations in dense bureaucratic prose)
    const cmpAudit = await runCliAction(
      'compare',
      {
        contract: 'voice-profile@0.1',
        op: 'audit-text',
        providers: [...VOICE_IDS],
        params: { text: SAMPLE_COMPLEX_INPUT, contentType: 'procedural' },
        validateOutput: true,
      },
      { env, cwd: tmp },
    );
    assert.equal(cmpAudit.ok, true);
    assert.equal(cmpAudit.summary.succeeded, 4);
    assert.equal(cmpAudit.summary.allSchemaValid, true);
    for (const run of cmpAudit.runs) {
      const audit = run.output as VoiceAuditResult;
      assert.ok(audit.violations.length >= 3, `Expected audit violations from ${run.provider}`);
      assert.ok(audit.score < 75, `Expected low score on bureaucratic input from ${run.provider}`);
    }

    // 6. Prove zero-code-change consumer swap via typed HarnessSpiClient + bindings
    const client = HarnessSpiClient.builder().withEnv(env).withWorkspace(tmp).build();
    const voicePort = client.singleton('voice-profile@0.1');

    // Default auto-priority selects iso-24495-plain-english (priority 120)
    const defaultCall = await voicePort.invoke('transform-text', { text: SAMPLE_COMPLEX_INPUT, contentType: 'procedural' });
    assert.equal(defaultCall.ok, true);
    assert.equal(defaultCall.provider, 'iso-24495-plain-english');

    // Swap active binding to asd-ste100 without touching consumer code
    writeUserBindings({ spiVersion: '0.2', contracts: { 'voice-profile@0.1': { provider: 'asd-ste100' } } }, { env });
    const steCall = await voicePort.invoke('transform-text', { text: SAMPLE_COMPLEX_INPUT, contentType: 'procedural' });
    assert.equal(steCall.ok, true);
    assert.equal(steCall.provider, 'asd-ste100');
    assert.notEqual(steCall.result?.transformedText, defaultCall.result?.transformedText);

    // Swap active binding to executive-bluf
    writeUserBindings({ spiVersion: '0.2', contracts: { 'voice-profile@0.1': { provider: 'executive-bluf' } } }, { env });
    const blufCall = await voicePort.invoke('transform-text', { text: SAMPLE_COMPLEX_INPUT, contentType: 'procedural' });
    assert.equal(blufCall.ok, true);
    assert.equal(blufCall.provider, 'executive-bluf');
    assert.match(blufCall.result?.transformedText || '', /^BOTTOM LINE:/);
  } finally {
    await srv.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
