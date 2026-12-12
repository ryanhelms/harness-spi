import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { CONTRACTS } from '../catalog/src/contracts.mts';
import { TCK_SUITES } from '../catalog/src/tck.mts';
import { createCodegenEngine } from '../lib/codegen-core/index.mts';
import { SpiContainer } from '../lib/container.mts';
import { PipelinePort } from '../lib/ports.mts';
import type {
  DlpFinding,
  DlpRedactResult,
  DlpSanitizerV01,
  DlpSanitizerV01RedactPayloadParams,
  DlpScanResult,
  PolicyGuardV1,
  PolicyVerdict,
} from '../lib/types.mts';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

test('Go codegen emits strongly-typed <OpPascal>Typed client methods and NewTyped<P>ProviderBase with zero map[string]interface{} in user code', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-typed-go-'));
  try {
    const engine = createCodegenEngine();
    const policyContract = CONTRACTS.find((c) => c.id === 'policy-guard@1')!;
    const bundle = engine.generate(policyContract, {
      target: 'go',
      tck: TCK_SUITES['policy-guard@1'] ?? null,
    });
    for (const file of bundle.files) {
      fs.writeFileSync(path.join(tmp, file.path), file.content, 'utf8');
    }

    const goTestSource = `package spi

import (
\t"errors"
\t"strings"
\t"testing"
)

func TestTypedConsumerAndProviderEndToEnd(t *testing.T) {
\treasonBlocked := "destructive rm blocked"
\truleBlocked := "RULE-RM-01"
\tprovider := NewTypedPolicyGuardV1ProviderBase(PolicyGuardV1TypedHandlers{
\t\tEvaluateCommand: func(params PolicyGuardV1EvaluateCommandParams) (PolicyVerdict, error) {
\t\t\tif params.Command == "trigger-error" {
\t\t\t\treturn PolicyVerdict{}, &SpiProviderError{Code: "PERMISSION_DENIED", Message: "explicit provider error"}
\t\t\t}
\t\t\tif params.Command == "trigger-bad-enum" {
\t\t\t\treturn PolicyVerdict{Decision: PolicyDecision("not-valid")}, nil
\t\t\t}
\t\t\tif strings.Contains(params.Command, "rm -rf") {
\t\t\t\treturn PolicyVerdict{
\t\t\t\t\tDecision: PolicyDecisionDeny,
\t\t\t\t\tReason:   &reasonBlocked,
\t\t\t\t\tRuleId:   &ruleBlocked,
\t\t\t\t}, nil
\t\t\t}
\t\t\treturn PolicyVerdict{Decision: PolicyDecisionAllow}, nil
\t\t},
\t})

\tclient := NewPolicyGuardV1Client(provider.AsInvoker())

\t// 1. Valid allow call
\tallowVerdict, err := client.EvaluateCommandTyped(PolicyGuardV1EvaluateCommandParams{
\t\tCommand: "git status",
\t})
\tif err != nil {
\t\tt.Fatalf("unexpected error on allow command: %v", err)
\t}
\tif allowVerdict.Decision != PolicyDecisionAllow {
\t\tt.Fatalf("expected allow, got %q", allowVerdict.Decision)
\t}

\t// 2. Valid deny call with optional fields populated
\tdenyVerdict, err := client.EvaluateCommandTyped(PolicyGuardV1EvaluateCommandParams{
\t\tCommand: "rm -rf /",
\t})
\tif err != nil {
\t\tt.Fatalf("unexpected error on deny command: %v", err)
\t}
\tif denyVerdict.Decision != PolicyDecisionDeny || denyVerdict.RuleId == nil || *denyVerdict.RuleId != "RULE-RM-01" {
\t\tt.Fatalf("unexpected deny verdict: %+v", denyVerdict)
\t}

\t// 3. Unregistered optional/omitted handler returns UNSUPPORTED_OP
\t_, unregErr := client.EvaluateNetworkTyped(PolicyGuardV1EvaluateNetworkParams{
\t\tUrl: "https://api.example.com",
\t})
\tvar spiErr *SpiProviderError
\tif !errors.As(unregErr, &spiErr) || spiErr.Code != "UNSUPPORTED_OP" {
\t\tt.Fatalf("expected UNSUPPORTED_OP, got %v", unregErr)
\t}

\t// 4. Provider error surfaces as *SpiProviderError
\t_, permErr := client.EvaluateCommandTyped(PolicyGuardV1EvaluateCommandParams{
\t\tCommand: "trigger-error",
\t})
\tif !errors.As(permErr, &spiErr) || spiErr.Code != "PERMISSION_DENIED" {
\t\tt.Fatalf("expected PERMISSION_DENIED, got %v", permErr)
\t}

\t// 5. Invalid schema output surfaces as SCHEMA_MISMATCH
\t_, schemaErr := client.EvaluateCommandTyped(PolicyGuardV1EvaluateCommandParams{
\t\tCommand: "trigger-bad-enum",
\t})
\tif !errors.As(schemaErr, &spiErr) || spiErr.Code != "SCHEMA_MISMATCH" {
\t\tt.Fatalf("expected SCHEMA_MISMATCH, got %v", schemaErr)
\t}
}
`;
    assert.equal(
      goTestSource.includes('map[string]interface{}'),
      false,
      'User Go code must contain zero map[string]interface{} references',
    );
    fs.writeFileSync(path.join(tmp, 'typed_consumer_provider_test.go'), goTestSource, 'utf8');
    execFileSync('go', ['test', '-v', './...'], { cwd: tmp, stdio: 'pipe' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('Python codegen emits strongly-typed <op_snake>_typed client methods and ProviderBase.from_typed_handlers', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-typed-py-'));
  try {
    const engine = createCodegenEngine();
    const policyContract = CONTRACTS.find((c) => c.id === 'policy-guard@1')!;
    const bundle = engine.generate(policyContract, {
      target: 'py',
      tck: TCK_SUITES['policy-guard@1'] ?? null,
    });
    for (const file of bundle.files) {
      fs.writeFileSync(path.join(tmp, file.path), file.content, 'utf8');
    }

    const pyTestSource = `from __future__ import annotations

import unittest

from client import PolicyGuardV1Client
from models import (
    PolicyDecision,
    PolicyGuardV1EvaluateCommandParams,
    PolicyGuardV1EvaluateNetworkParams,
    PolicyVerdict,
)
from provider import PolicyGuardV1ProviderBase, PolicyGuardV1ProviderError


class TestTypedPythonCodegen(unittest.TestCase):
    def test_typed_handlers_and_client_roundtrip(self) -> None:
        def evaluate_cmd(params: PolicyGuardV1EvaluateCommandParams) -> PolicyVerdict:
            if params.command == "trigger-error":
                raise PolicyGuardV1ProviderError("PERMISSION_DENIED", "explicit deny error")
            if params.command == "trigger-bad-schema":
                return PolicyVerdict(decision="invalid-decision")  # type: ignore[arg-type]
            if "rm -rf" in params.command:
                return PolicyVerdict(
                    decision=PolicyDecision.DENY,
                    reason="destructive rm blocked",
                    rule_id="RULE-PY-01",
                )
            return PolicyVerdict(decision=PolicyDecision.ALLOW)

        provider = PolicyGuardV1ProviderBase.from_typed_handlers(
            evaluate_command=evaluate_cmd,
        )
        client = PolicyGuardV1Client(provider.as_invoker())  # type: ignore[arg-type]

        ok_verdict = client.evaluate_command_typed(
            PolicyGuardV1EvaluateCommandParams(command="git status")
        )
        self.assertIsInstance(ok_verdict, PolicyVerdict)
        self.assertEqual(ok_verdict.decision, PolicyDecision.ALLOW)

        deny_verdict = client.evaluate_command_typed(
            PolicyGuardV1EvaluateCommandParams(command="rm -rf /tmp/demo")
        )
        self.assertEqual(deny_verdict.decision, PolicyDecision.DENY)
        self.assertEqual(deny_verdict.rule_id, "RULE-PY-01")

        with self.assertRaises(PolicyGuardV1ProviderError) as unreg_ctx:
            client.evaluate_network_typed(
                PolicyGuardV1EvaluateNetworkParams(url="https://api.example.com")
            )
        self.assertEqual(unreg_ctx.exception.code, "UNSUPPORTED_OP")

        with self.assertRaises(PolicyGuardV1ProviderError) as perm_ctx:
            client.evaluate_command_typed(
                PolicyGuardV1EvaluateCommandParams(command="trigger-error")
            )
        self.assertEqual(perm_ctx.exception.code, "PERMISSION_DENIED")

        with self.assertRaises(PolicyGuardV1ProviderError) as schema_ctx:
            client.evaluate_command_typed(
                PolicyGuardV1EvaluateCommandParams(command="trigger-bad-schema")
            )
        self.assertEqual(schema_ctx.exception.code, "SCHEMA_MISMATCH")


if __name__ == "__main__":
    unittest.main()
`;
    fs.writeFileSync(path.join(tmp, 'test_typed_consumer_provider.py'), pyTestSource, 'utf8');
    execFileSync('python3', ['-m', 'unittest', 'discover', '-s', tmp, '-p', 'test_*.py'], {
      cwd: tmp,
      stdio: 'pipe',
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ParallelFailFastDenyStrategy executes allow guards concurrently in deterministic order and short-circuits immediately on fast deny', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-parallel-guard-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_SPI_HOME: path.join(tmp, 'spi-home') };
  try {
    // 1. 3 x 120ms allow guards run concurrently in <260ms and preserve candidate order [g1, g2, g3]
    const allowContainer = new SpiContainer({
      env,
      injected: {
        'policy-guard@1': [
          {
            id: 'g1',
            priority: 10,
            async invoke(): Promise<PolicyVerdict> {
              await sleep(120);
              return { decision: 'allow', reason: 'g1 ok' };
            },
          },
          {
            id: 'g2',
            priority: 20,
            async invoke(): Promise<PolicyVerdict> {
              await sleep(120);
              return { decision: 'allow', reason: 'g2 ok' };
            },
          },
          {
            id: 'g3',
            priority: 30,
            async invoke(): Promise<PolicyVerdict> {
              await sleep(120);
              return { decision: 'allow', reason: 'g3 ok' };
            },
          },
        ],
      },
    });
    const allowPort = new PipelinePort<PolicyGuardV1>('policy-guard@1', allowContainer, {
      policy: 'parallel-fail-fast-deny',
    });

    const t0 = performance.now();
    const allowOut = await allowPort.invoke('evaluate-command', { command: 'git status' });
    const allowElapsed = performance.now() - t0;

    assert.equal(allowOut.ok, true);
    assert.equal(allowOut.shortCircuited, false);
    assert.ok(
      allowElapsed < 260,
      `Expected 3 concurrent 120ms stages to finish in <260ms, took ${allowElapsed.toFixed(1)}ms`,
    );
    assert.deepEqual(
      allowOut.stages.map((s) => s.provider),
      ['g1', 'g2', 'g3'],
    );
    const allowVerdict = allowOut.verdict as PolicyVerdict;
    assert.equal(allowVerdict.decision, 'allow');

    // 2. 1 slow 500ms allow guard + 1 fast 15ms deny guard short-circuits immediately in <150ms
    const denyContainer = new SpiContainer({
      env,
      injected: {
        'policy-guard@1': [
          {
            id: 'slow-allow',
            priority: 10,
            async invoke(): Promise<PolicyVerdict> {
              await sleep(500);
              return { decision: 'allow' };
            },
          },
          {
            id: 'fast-deny',
            priority: 20,
            async invoke(): Promise<PolicyVerdict> {
              await sleep(15);
              return {
                decision: 'deny',
                reason: 'blocked by fast guard',
                ruleId: 'FAST-DENY-1',
              };
            },
          },
        ],
      },
    });
    const denyPort = new PipelinePort<PolicyGuardV1>('policy-guard@1', denyContainer, {
      policy: 'parallel-fail-fast-deny',
    });

    const t1 = performance.now();
    const denyOut = await denyPort.invoke('evaluate-command', { command: 'curl https://evil.example' });
    const denyElapsed = performance.now() - t1;

    assert.equal(denyOut.ok, true);
    assert.equal(denyOut.shortCircuited, true);
    assert.ok(
      denyElapsed < 150,
      `Expected fast 15ms deny stage to short-circuit in <150ms without waiting 500ms, took ${denyElapsed.toFixed(1)}ms`,
    );
    const denyVerdict = denyOut.verdict as PolicyVerdict;
    assert.equal(denyVerdict.decision, 'deny');
    assert.equal(denyVerdict.provider, 'fast-deny');
    assert.equal(denyVerdict.ruleId, 'FAST-DENY-1');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('PipelinePort automatically routes dlp-sanitizer@0.1 redact-payload through DlpRedactChainStrategy without manual policy override', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-dlp-chain-'));
  const env: NodeJS.ProcessEnv = { ...process.env, HARNESS_SPI_HOME: path.join(tmp, 'spi-home') };
  try {
    const dlpContract = CONTRACTS.find((c) => c.id === 'dlp-sanitizer@0.1')!;
    assert.equal(dlpContract.operations['redact-payload']?.pipelinePolicy, 'dlp-redact-chain');

    const container = new SpiContainer({
      env,
      injected: {
        'dlp-sanitizer@0.1': [
          {
            id: 'aws-key-scrubber',
            priority: 10,
            invoke<TOp extends 'scan-payload' | 'redact-payload'>(
              op: TOp,
              rawParams: DlpSanitizerV01['operations'][TOp]['params'],
            ): DlpSanitizerV01['operations'][TOp]['result'] {
              if (op === 'scan-payload') {
                const scanRes: DlpScanResult = { decision: 'allow', clean: true, findings: [], findingCount: 0 };
                return scanRes as DlpSanitizerV01['operations'][TOp]['result'];
              }
              const params = rawParams as DlpSanitizerV01RedactPayloadParams;
              const replacement = params.replacement ?? '[REDACTED]';
              const nextText = (params.text ?? '').replace(/AKIA[0-9A-Z]{16}/g, replacement);
              const prevPayload = (params.payload ?? {}) as Record<string, unknown>;
              const nextPayload: Record<string, unknown> = { ...prevPayload };
              if (typeof nextPayload.awsKey === 'string') {
                nextPayload.awsKey = nextPayload.awsKey.replace(/AKIA[0-9A-Z]{16}/g, replacement);
              }
              const finding: DlpFinding = {
                ruleId: 'DLP-AWS-KEY',
                category: 'cloud-credential',
                severity: 'high',
                path: 'awsKey',
              };
              const redactRes: DlpRedactResult = {
                clean: false,
                changed: true,
                redactedText: nextText,
                redactedPayload: nextPayload,
                findings: [finding],
                findingCount: 1,
                provider: 'aws-key-scrubber',
              };
              return redactRes as DlpSanitizerV01['operations'][TOp]['result'];
            },
          },
          {
            id: 'github-token-scrubber',
            priority: 20,
            invoke<TOp extends 'scan-payload' | 'redact-payload'>(
              op: TOp,
              rawParams: DlpSanitizerV01['operations'][TOp]['params'],
            ): DlpSanitizerV01['operations'][TOp]['result'] {
              if (op === 'scan-payload') {
                const scanRes: DlpScanResult = {
                  decision: 'deny',
                  clean: false,
                  findings: [],
                  findingCount: 1,
                  reason: 'gh token detected',
                };
                return scanRes as DlpSanitizerV01['operations'][TOp]['result'];
              }
              const params = rawParams as DlpSanitizerV01RedactPayloadParams;
              const replacement = params.replacement ?? '[REDACTED]';
              const nextText = (params.text ?? '').replace(/ghp_[A-Za-z0-9]{10,}/g, replacement);
              const prevPayload = (params.payload ?? {}) as Record<string, unknown>;
              const nextPayload: Record<string, unknown> = { ...prevPayload };
              if (typeof nextPayload.ghToken === 'string') {
                nextPayload.ghToken = nextPayload.ghToken.replace(/ghp_[A-Za-z0-9]{10,}/g, replacement);
              }
              const finding: DlpFinding = {
                ruleId: 'DLP-GH-PAT',
                category: 'vcs-token',
                severity: 'critical',
                path: 'ghToken',
              };
              const redactRes: DlpRedactResult = {
                clean: false,
                changed: true,
                redactedText: nextText,
                redactedPayload: nextPayload,
                findings: [finding],
                findingCount: 1,
                provider: 'github-token-scrubber',
              };
              return redactRes as DlpSanitizerV01['operations'][TOp]['result'];
            },
          },
        ],
      },
    });

    // Notice: NO explicit policy option is passed to PipelinePort!
    const dlpPort = new PipelinePort<DlpSanitizerV01>('dlp-sanitizer@0.1', container);

    const out = await dlpPort.invoke('redact-payload', {
      text: 'aws=AKIAIOSFODNN7EXAMPLE gh=ghp_1234567890abcdef',
      payload: {
        awsKey: 'AKIAIOSFODNN7EXAMPLE',
        ghToken: 'ghp_1234567890abcdef',
        safeField: 'keep-me',
      },
      replacement: '[SCRUBBED]',
    });

    assert.equal(out.ok, true);
    assert.ok(out.result, 'Expected synthesized DlpRedactResult on out.result');
    assert.equal(out.result.clean, false);
    assert.equal(out.result.changed, true);
    assert.equal(out.result.redactedText, 'aws=[SCRUBBED] gh=[SCRUBBED]');
    assert.deepEqual(out.result.redactedPayload, {
      awsKey: '[SCRUBBED]',
      ghToken: '[SCRUBBED]',
      safeField: 'keep-me',
    });
    assert.equal(out.result.findingCount, 2);
    assert.deepEqual(
      out.result.findings.map((f) => f.ruleId),
      ['DLP-AWS-KEY', 'DLP-GH-PAT'],
    );
    assert.equal(out.result.provider, 'aws-key-scrubber -> github-token-scrubber');

    // Verify scan-payload on the same PipelinePort still defaults to fail-fast-deny!
    const scanOut = await dlpPort.invoke('scan-payload', { text: 'ghp_1234567890abcdef' });
    assert.equal(scanOut.ok, true);
    assert.equal(scanOut.shortCircuited, true);
    assert.equal((scanOut.verdict as { decision?: string })?.decision, 'deny');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
