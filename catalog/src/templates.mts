// Construction scaffold blueprints served at /v0.1/templates/* for spi_construct_plan.
export interface TemplateSpec {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly files: ReadonlyArray<{ readonly path: string; readonly purpose: string }>;
}

export const TEMPLATES: Record<string, TemplateSpec> = {
  provider: {
    id: 'provider',
    name: 'Harness SPI Contract Provider Plugin',
    summary:
      'Scaffold a decoupled provider implementing any Harness SPI contract with capabilities.json, atomic descriptor registration, wire handler, and TCK verification.',
    files: [
      { path: 'capabilities.json', purpose: 'Declares provides[] contract, features, and transports' },
      { path: 'scripts/spi-provider.<ext>', purpose: 'Contract-bound wire handler implementing required contract operations + UNSUPPORTED_OP' },
      { path: 'scripts/register-spi.<ext>', purpose: 'Writes atomic 0600 provider descriptor to ~/.config/harness-spi/contracts/<slug>/providers/<id>.json' },
      { path: 'test/spi-tck.test.<ext>', purpose: 'Executes harness-spi verify <contract> <id> to assert 100% conformance' },
    ],
  },
  consumer: {
    id: 'consumer',
    name: 'Harness SPI Contract Consumer Plugin',
    summary:
      'Scaffold a zero-coupling consumer depending only on a contract interface with Constructor DI, 6-tier resolution, and built-in fallback adapter.',
    files: [
      { path: 'capabilities.json', purpose: 'Declares consumes[] contract, optional/required flag, requiredFeatures, and fallback name' },
      { path: 'lib/ports/<contract-slug>.<ext>', purpose: 'Port abstraction + built-in fallback adapter using spi-container-lite or spi-container-full' },
      { path: 'test/spi-swap.test.<ext>', purpose: 'Proves identical behavior across injected mock, static JSON, custom exec provider, and built-in fallback' },
    ],
  },
  'extension-contributor': {
    id: 'extension-contributor',
    name: 'Collection Extension Point Contributor',
    summary: 'Zero-code static JSON or script contributor for collection contracts such as harness-catalog@1 or context-provider@1.',
    files: [
      { path: 'capabilities.json', purpose: 'Declares provides[] contribution for the target collection contract' },
      { path: 'descriptors/<id>.json', purpose: 'Static JSON (or exec) descriptor installed into ~/.config/harness-spi/contracts/<slug>/providers/<id>.json' },
    ],
  },
  'pipeline-guard': {
    id: 'pipeline-guard',
    name: 'Ordered Security Pipeline Guard Stage',
    summary: 'Fail-closed PreToolUse middleware stage implementing policy-guard@1.',
    files: [
      { path: 'capabilities.json', purpose: 'Declares provides[] for policy-guard@1 with stage and features[]' },
      { path: 'scripts/guard-stage.<ext>', purpose: 'Deterministic allow|ask|deny evaluator for evaluate-command / evaluate-network / evaluate-file-write' },
      { path: 'test/guard-tck.test.<ext>', purpose: 'Verifies fail-closed behavior, compound commands, and TCK compliance' },
    ],
  },
};
