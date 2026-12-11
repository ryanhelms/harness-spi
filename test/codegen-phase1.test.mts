import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CONTRACTS } from '../catalog/src/contracts.mts';
import { TCK_SUITES } from '../catalog/src/tck.mts';
import { createCodegenEngine, TypeScriptTarget } from '../lib/codegen-core/index.mts';
import { lintContract } from '../lib/contracts-lifecycle.mts';
import { emitBuiltInContractsRegistryFile, SpiCodegenProfile } from '../lib/spi-codegen/index.mts';
import { validateOutputSchema } from '../lib/tck.mts';
import type { ContractSpecification } from '../lib/types.mts';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

test('Self-hosting dogfood gate: lib/generated-contracts.mts matches catalog/src/contracts.mts with zero drift', () => {
  const generatedPath = path.join(REPO_ROOT, 'lib', 'generated-contracts.mts');
  const onDisk = fs.readFileSync(generatedPath, 'utf8');
  const fresh = emitBuiltInContractsRegistryFile(CONTRACTS, { typesImportPath: './types.mts' });
  assert.equal(onDisk, fresh, 'lib/generated-contracts.mts is out of sync with catalog/src/contracts.mts; run npm run build:contracts');
});

test('Static seam invariant: lib/codegen-core imports zero SPI-specific modules', () => {
  const coreDir = path.join(REPO_ROOT, 'lib', 'codegen-core');
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith('.mts')) files.push(full);
    }
  };
  walk(coreDir);
  assert.ok(files.length >= 5);
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /from\s+['"]\.\.\/(types|container|ports|provider-base|transports|paths|client|lite)\.mts['"]/, `${path.relative(REPO_ROOT, file)} must stay SPI-agnostic`);
  }
});

test('All 11 standard contracts populate models, events[].payload, errors, stateProjection, and tck.fixtures and pass lint', () => {
  assert.equal(CONTRACTS.length, 11);
  for (const contract of CONTRACTS) {
    const tck = TCK_SUITES[contract.id];
    assert.ok(tck, `Missing TCK suite for ${contract.id}`);
    assert.ok(contract.models && Object.keys(contract.models).length > 0, `Missing models on ${contract.id}`);
    assert.ok(Array.isArray(contract.errors) && contract.errors.length > 0, `Missing errors on ${contract.id}`);
    assert.ok(contract.stateProjection, `Missing stateProjection on ${contract.id}`);
    assert.ok(Array.isArray(tck.fixtures) && tck.fixtures.length > 0, `Missing tck.fixtures on ${contract.id}`);

    for (const ev of contract.events ?? []) {
      assert.ok(ev.payload, `Missing payload schema on event ${contract.id}:${ev.type}`);
    }

    const lint = lintContract({ contract, tck });
    assert.equal(lint.ok, true, `Lint failed for ${contract.id}: ${JSON.stringify(lint.errors)}`);
  }
});

test('validateOutputSchema validates nested $ref, closed-enum, open-enum, maps, and rejects invalid shapes', () => {
  const voice = CONTRACTS.find((c) => c.id === 'voice-profile@0.1')!;
  const models = voice.models!;
  const getProfileSchema = voice.operations['get-profile']!.outputSchema!;

  const validProfile = {
    profileId: 'custom',
    name: 'Custom Voice',
    standard: 'ISO 24495-1',
    tone: 'direct',
    pace: 'super-custom-pace', // open-enum allows extensible string!
    readingGradeTarget: 8,
    maxSentenceWords: 20,
    activeVoiceRequired: true,
    jargonPolicy: 'plain-everyday',
    formattingRules: ['Use active voice'],
    principles: ['Be clear'],
  };
  assert.deepEqual(validateOutputSchema(validProfile, getProfileSchema, { models, path: 'get-profile' }), []);

  const badProfile = { ...validProfile, maxSentenceWords: 12.5, formattingRules: [42] };
  const errs = validateOutputSchema(badProfile, getProfileSchema, { models, path: 'get-profile' });
  assert.ok(errs.some((e) => e.includes('maxSentenceWords')));
  assert.ok(errs.some((e) => e.includes('formattingRules[0]')));

  const policy = CONTRACTS.find((c) => c.id === 'policy-guard@1')!;
  const evalSchema = policy.operations['evaluate-command']!.outputSchema!;
  assert.deepEqual(
    validateOutputSchema({ decision: 'deny', reason: 'Blocked', failClosed: true }, evalSchema, { models: policy.models }),
    [],
  );
  const badVerdictErrs = validateOutputSchema({ decision: 'maybe' }, evalSchema, { models: policy.models });
  assert.ok(badVerdictErrs.length > 0);
});

test('codegen-core + TypeScriptTarget emits strict .mts SDK + mock + node:test TCK that typechecks and passes', () => {
  const engine = createCodegenEngine();
  assert.deepEqual(engine.listTargets(), ['ts', 'py', 'go', 'bridge']);
  assert.equal(new TypeScriptTarget().id, 'ts');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hspi-codegen-'));
  try {
    for (const contract of CONTRACTS) {
      const tck = TCK_SUITES[contract.id] ?? null;
      const ir = engine.normalize(contract, tck);
      assert.deepEqual(ir.diagnostics, [], `Unexpected IR diagnostics for ${contract.id}: ${ir.diagnostics.join('; ')}`);

      const bundle = engine.generateFromIR(ir, 'ts');
      const outDir = path.join(tmp, ir.contract.slug);
      fs.mkdirSync(outDir, { recursive: true });
      for (const file of bundle.files) {
        fs.writeFileSync(path.join(outDir, file.path), file.content, 'utf8');
        if (file.path.endsWith('.mts')) {
          assert.doesNotMatch(file.content, /:\s*any\b|\bas\s+any\b|<any>/, `Generated ${file.path} must contain zero any`);
        }
      }
      assert.ok(bundle.files.some((f) => f.path === 'models.mts'));
      assert.ok(bundle.files.some((f) => f.path === 'validators.mts'));
      assert.ok(bundle.files.some((f) => f.path === 'client.mts'));
      assert.ok(bundle.files.some((f) => f.path === 'provider.mts'));
      assert.ok(bundle.files.some((f) => f.path === 'mock.mts'));
      assert.ok(bundle.files.some((f) => f.path === 'contract.test.mts'));
      assert.ok(bundle.files.some((f) => f.path === 'manifest.json'));
    }

    // Run strict tsc --noEmit and node --test on generated policy-guard@1 and voice-profile@0.1 bundles!
    const tsconfigPath = path.join(tmp, 'tsconfig.json');
    fs.writeFileSync(
      tsconfigPath,
      JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2024',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            lib: ['ES2024'],
            types: ['node'],
            typeRoots: [path.join(REPO_ROOT, 'node_modules', '@types')],
            strict: true,
            noUncheckedIndexedAccess: true,
            noImplicitOverride: true,
            verbatimModuleSyntax: true,
            erasableSyntaxOnly: true,
            allowImportingTsExtensions: true,
            skipLibCheck: true,
            noEmit: true,
          },
          include: ['**/*.mts'],
        },
        null,
        2,
      ),
    );
    const tscBin = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsc');
    execFileSync(tscBin, ['-p', tsconfigPath, '--noEmit'], { cwd: REPO_ROOT, stdio: 'pipe' });

    const testFiles = CONTRACTS.map((c) => path.join(tmp, c.id.replace(/\//g, '__'), 'contract.test.mts'));
    execFileSync(process.execPath, ['--test', ...testFiles], { cwd: tmp, stdio: 'pipe' });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('SpiCodegenProfile generates cardinality-aware SPI ports, ExecProviderBase, capabilities fragment, and descriptor template', () => {
  const profile = new SpiCodegenProfile();
  const policyContract = CONTRACTS.find((c) => c.id === 'policy-guard@1') as ContractSpecification;
  const bundle = profile.generateTypeScript(policyContract, TCK_SUITES['policy-guard@1'] ?? null, {
    providerId: 'acme-guard',
    pluginName: 'acme-plugin',
  });

  const spiBinding = bundle.spiFiles.find((f) => f.path === 'spi-binding.mts');
  assert.ok(spiBinding);
  assert.match(spiBinding.content, /extends PipelinePort<PolicyGuardV1Contract>/);
  assert.match(spiBinding.content, /extends ExecProviderBase<PolicyGuardV1Contract>/);
  assert.match(spiBinding.content, /interface SpiContractRegistry/);

  const caps = bundle.spiFiles.find((f) => f.path === 'capabilities.fragment.json');
  assert.ok(caps);
  const capsJson = JSON.parse(caps.content) as { provides: Array<{ id: string }>; consumes: Array<{ cardinality: string }> };
  assert.equal(capsJson.provides[0]?.id, 'acme-guard');
  assert.equal(capsJson.consumes[0]?.cardinality, 'pipeline');

  const desc = bundle.spiFiles.find((f) => f.path === 'provider-descriptor.policy-guard@1.json');
  assert.ok(desc);
  const descJson = JSON.parse(desc.content) as { contract: string; id: string; transport: string };
  assert.equal(descJson.contract, 'policy-guard@1');
  assert.equal(descJson.id, 'acme-guard');
  assert.equal(descJson.transport, 'exec');
});
