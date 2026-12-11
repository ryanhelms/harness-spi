// Authoritative Polyglot Base Objects served via HTTP /v0.1/base-objects/* for constructing compliant plugins.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContractCodegenEngine, renderGoKernel, renderPythonKernel } from '../../lib/codegen-core/index.mts';
import type { BaseObjectArtifact } from '../../lib/search-engine.mts';
import { CONTRACTS } from './contracts.mts';
import { TCK_SUITES } from './tck.mts';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

export function buildBaseObjects(): BaseObjectArtifact[] {
  const liteSource = fs.readFileSync(path.join(ROOT, 'lib', 'lite.mts'), 'utf8');
  const containerSource = fs.readFileSync(path.join(ROOT, 'lib', 'container.mts'), 'utf8');
  const clientSource = fs.readFileSync(path.join(ROOT, 'lib', 'client.mts'), 'utf8');
  const eventsSource = fs.readFileSync(path.join(ROOT, 'lib', 'events.mts'), 'utf8');
  const providerBaseSource = fs.readFileSync(path.join(ROOT, 'lib', 'provider-base.mts'), 'utf8');

  const engine = new ContractCodegenEngine();
  const discoveryContract = CONTRACTS.find((c) => c.id === 'harness-discovery@1') ?? CONTRACTS[0]!;
  const discoveryTck = TCK_SUITES[discoveryContract.id] ?? null;
  const pyDiscoveryBundle = engine.generate(discoveryContract, { tck: discoveryTck, target: 'py' });
  const goDiscoveryBundle = engine.generate(discoveryContract, { tck: discoveryTck, target: 'go' });
  const bridgeDiscoveryBundle = engine.generate(discoveryContract, { tck: discoveryTck, target: 'bridge' });
  const pickFile = (files: typeof pyDiscoveryBundle.files, name: string): string =>
    files.find((f) => f.path === name)?.content ?? '';

  return [
    {
      id: 'spi-container-lite',
      name: 'Harness SPI Lite Container (Level 0-1 Zero-Dep)',
      pattern: 'singleton-di',
      languages: ['ts', 'esm'],
      summary:
        'Zero-dependency Level 0-1 SPI resolver (static + state transports, 6-tier precedence except IPC/exec, Option C SemVer) using ONLY node:crypto, node:fs, node:os, node:path. Runs natively in Node >=22.18 strict TypeScript (.mts) and CI scripts.',
      tags: ['lite', 'zero-dep', 'embeddable', 'state', 'static', 'ci', 'ts', 'esm'],
      implementations: {
        ts: {
          filename: 'spi-lite.mts',
          code: liteSource,
        },
        esm: {
          filename: 'spi-lite.mts',
          code: liteSource,
        },
      },
      aiHints: {
        usage: 'Embed or import directly in consumer plugins that must run standalone in CI with zero npm dependencies.',
      },
    },
    {
      id: 'spi-container-full',
      name: 'Harness SPI Full IoC Container & Client (Level 0-4 Strict TypeScript)',
      pattern: 'singleton-di',
      languages: ['ts', 'esm'],
      summary:
        'Full Level 0-4 zero-npm-dep generic TypeScript IoC container & HarnessSpiClient<TRegistry> supporting pluggable SpiTransport, SpiPipelineStrategy, SpiInvocationMiddleware, SpiUriSchemeHandler, SpiValidationRule, 6 DI tiers, and explain().',
      tags: ['container', 'client', 'ioc', 'di', 'generics', 'exec', 'ipc', 'pipeline', 'collection', 'ts', 'esm'],
      implementations: {
        ts: {
          filename: 'spi-client.mts',
          code: clientSource,
        },
        esm: {
          filename: 'spi-container.mts',
          code: containerSource,
        },
      },
      aiHints: {
        usage: 'Use HarnessSpiClient.builder() in TypeScript plugin CLIs, MCP servers, and hooks for full typed ports, transports, middleware, and pipelines.',
      },
    },
    {
      id: 'singleton-consumer',
      name: 'Singleton Consumer Port & Built-In Fallback Base Object',
      pattern: 'singleton-di',
      languages: ['ts', 'esm', 'python', 'go'],
      summary:
        'Constructor-injectable typed Port wrapper (SingletonPort<TContract>) around a singleton Harness SPI contract with deterministic built-in fallback and zero concrete provider coupling.',
      tags: ['consumer', 'port', 'adapter', 'fallback', 'di', 'singleton', 'ts', 'generics'],
      implementations: {
        ts: {
          filename: 'port-consumer.mts',
          code: `// Base Object: Strictly-Typed Generic Singleton Consumer Port with HarnessSpiClient & Built-In Fallback
import { HarnessSpiClient, SingletonPort } from 'harness-spi/client';
import type { HarnessDiscoveryV1, SingletonInvocationResult } from 'harness-spi/types';

export class HarnessDiscoveryPort extends SingletonPort<HarnessDiscoveryV1> {
  constructor(spi: HarnessSpiClient) {
    super('harness-discovery@1', spi.container, {
      contractRange: '^1.0.0',
      requiredFeatures: ['detect'],
      failMode: 'fail-open',
    });
  }

  async detectGlobal(): Promise<SingletonInvocationResult<HarnessDiscoveryV1['operations']['detect']['result']>> {
    return this.invoke('detect', { scope: 'global' });
  }
}
`,
        },
        esm: {
          filename: 'port-consumer.mjs',
          code: `// Base Object: Contract-bound Singleton Consumer Port with Constructor DI, SemVer Range & Fallback
export function createContractPort({ contract, contractRange = null, requiredFeatures = [], failMode = 'fail-open', container, fallback }) {
  return {
    contract,
    contractRange,
    async call(op, params = {}) {
      return container.invokeSingleton(contract, op, params, { contractRange, requiredFeatures, failMode, fallback });
    },
    explain() {
      return container.explain(contract, { cardinality: 'singleton', contractRange, requiredFeatures });
    },
  };
}
`,
        },
        python: {
          filename: 'port_consumer.py',
          code: `${pickFile(pyDiscoveryBundle.files, 'client.py')}\n# Generated via harness-spi/codegen-core (pair with spi_kernel.py & models.py).\n`,
        },
        go: {
          filename: 'port_consumer.go',
          code: `${pickFile(goDiscoveryBundle.files, 'client.go')}\n// Generated via harness-spi/codegen-core (pair with spi_kernel.go & models.go).\n`,
        },
      },
    },
    {
      id: 'singleton-provider',
      name: 'Polyglot Exec / Hybrid Provider Base Object',
      pattern: 'singleton-di',
      languages: ['ts', 'esm', 'python', 'bash', 'go'],
      summary:
        'Drop-in provider wire handler (including TypeScript abstract ExecProviderBase<TContract>) reading NDJSON SPI wire requests from stdin, dispatching contract ops cleanly, and returning UNSUPPORTED_OP for unrecognized operations.',
      tags: ['provider', 'exec', 'stdin', 'stdout', 'polyglot', 'ts', 'python', 'bash', 'go', 'esm'],
      implementations: {
        ts: {
          filename: 'spi-provider-base.mts',
          code: providerBaseSource,
        },
        esm: {
          filename: 'spi-provider.mjs',
          code: `#!/usr/bin/env node
import fs from 'node:fs';

export async function runExecProvider(providerId, handlers) {
  const raw = fs.readFileSync(0, 'utf8').trim();
  const req = JSON.parse(raw || '{}');
  const fn = handlers[req.op];
  if (typeof fn !== 'function') {
    process.stdout.write(JSON.stringify({
      spi: '0.2', id: req.id || 'req', ok: false, provider: providerId,
      error: { code: 'UNSUPPORTED_OP', message: \`Operation "\${req.op}" is not supported\`, retryable: false },
    }) + '\\n');
    return;
  }
  try {
    const result = await fn(req.params || {}, req.context || {});
    process.stdout.write(JSON.stringify({ spi: '0.2', id: req.id || 'req', ok: true, provider: providerId, result }) + '\\n');
  } catch (err) {
    process.stdout.write(JSON.stringify({
      spi: '0.2', id: req.id || 'req', ok: false, provider: providerId,
      error: { code: 'INTERNAL', message: err.message || String(err), retryable: false },
    }) + '\\n');
  }
}
`,
        },
        python: {
          filename: 'spi_provider.py',
          code: `${pickFile(pyDiscoveryBundle.files, 'provider.py')}\n# Generated via harness-spi/codegen-core (pair with spi_kernel.py & models.py).\n`,
        },
        bash: {
          filename: 'spi-provider.sh',
          code: pickFile(bridgeDiscoveryBundle.files, 'spi-bridge.sh'),
        },
        go: {
          filename: 'spi_provider.go',
          code: `${pickFile(goDiscoveryBundle.files, 'provider.go')}\n// Generated via harness-spi/codegen-core (pair with spi_kernel.go & models.go).\n`,
        },
      },
    },
    {
      id: 'collection-extension',
      name: 'Collection Extension Point Host & Contributor Base Object',
      pattern: 'collection-extension-point',
      languages: ['ts', 'esm', 'json'],
      summary:
        'Reusable host collector merging 0..N extension contributors with error isolation (CollectionPort<TContract>) plus static JSON contributor descriptor template.',
      tags: ['collection', 'extension-point', 'contributes', 'static', 'ts'],
      implementations: {
        ts: {
          filename: 'collection-host.mts',
          code: `import { HarnessSpiClient } from 'harness-spi/client';
import type { CollectionInvocationItem } from 'harness-spi/types';

export interface CollectedHarnessDefinitions {
  readonly ok: true;
  readonly definitions: Array<Record<string, unknown>>;
  readonly contributors: string[];
  readonly warnings: CollectionInvocationItem<{ definitions: Array<Record<string, unknown>> }>[];
}

export async function collectHarnessDefinitions(spi: HarnessSpiClient): Promise<CollectedHarnessDefinitions> {
  const catalogPort = spi.collection('harness-catalog@1');
  const out = await catalogPort.invoke('list-definitions', {});
  return {
    ok: true,
    definitions: out.results.flatMap((r) => r.result?.definitions ?? []),
    contributors: out.results.map((r) => r.provider),
    warnings: out.errors,
  };
}
`,
        },
        esm: {
          filename: 'collection-host.mjs',
          code: `export async function collectExtensions(container, contract, op, params = {}, mergeFn = (acc, item) => acc.concat(item)) {
  const out = await container.invokeCollection(contract, op, params);
  let merged = [];
  for (const r of out.results) {
    merged = mergeFn(merged, r.result, r.provider);
  }
  return { ok: true, merged, contributors: out.results.map((r) => r.provider), warnings: out.errors };
}
`,
        },
        json: {
          filename: 'contributor-descriptor.json',
          code: JSON.stringify(
            {
              spiVersion: '0.2',
              contract: 'harness-catalog@1',
              contractVersion: '1.0.0',
              id: 'my-harness-definition',
              priority: 100,
              features: ['list-definitions'],
              transport: 'static',
              static: {
                'list-definitions': {
                  definitions: [
                    {
                      id: 'my-ai-ide',
                      name: 'My AI IDE',
                      vendor: 'Example Corp',
                      binaries: ['my-ai-ide'],
                      projectMarkers: ['.my-ai-ide'],
                      adapter: 'my-ai-ide',
                      metadata: {},
                    },
                  ],
                },
              },
            },
            null,
            2,
          ),
        },
      },
    },
    {
      id: 'pipeline-middleware',
      name: 'Ordered Security Pipeline & Stage Base Object',
      pattern: 'pipeline-middleware',
      languages: ['ts', 'esm'],
      summary:
        'Reusable fail-closed fail-fast-deny pipeline caller (PipelinePort<PolicyGuardV1>) plus custom SpiPipelineStrategy extension point.',
      tags: ['pipeline', 'middleware', 'policy-guard', 'fail-closed', 'security', 'ts'],
      implementations: {
        ts: {
          filename: 'policy-pipeline.mts',
          code: `import { HarnessSpiClient } from 'harness-spi/client';
import type { PipelineInvocationResult, PolicyVerdict } from 'harness-spi/types';

export async function evaluateCommandPolicy(
  spi: HarnessSpiClient,
  command: string,
  cwd?: string,
): Promise<PipelineInvocationResult<PolicyVerdict>> {
  const guard = spi.pipeline('policy-guard@1', { policy: 'fail-fast-deny', failMode: 'fail-closed' });
  return guard.invoke('evaluate-command', { command, cwd });
}
`,
        },
        esm: {
          filename: 'policy-pipeline.mjs',
          code: `export async function evaluatePolicyPipeline(container, { op = 'evaluate-command', params, fallback = null }) {
  return container.invokePipeline('policy-guard@1', op, params, {
    policy: 'fail-fast-deny',
    failMode: 'fail-closed',
    fallback,
  });
}
`,
        },
      },
    },
    {
      id: 'event-pubsub',
      name: 'Contract-Scoped Pub/Sub & Echo-Loop Suppression Base Object',
      pattern: 'typed-pubsub-suppression',
      languages: ['ts', 'esm'],
      summary:
        'Canonical contract-scoped CloudEvents SpiEventBus<TRegistry>, subscriber registration, and short-lived echo-suppression implementation.',
      tags: ['events', 'pubsub', 'suppression', 'cloudevents', 'ts'],
      implementations: {
        ts: {
          filename: 'spi-events.mts',
          code: eventsSource,
        },
        esm: {
          filename: 'spi-events.mts',
          code: eventsSource,
        },
      },
    },
    {
      id: 'wire-codec',
      name: 'NDJSON Unix Socket IPC Server Base Object',
      pattern: 'hybrid-state-exec-ipc',
      languages: ['esm'],
      summary:
        'Zero-dependency POSIX Unix domain socket (0600) NDJSON IPC server implementing the Harness SPI v0.2 wire protocol with spi.ping health check.',
      tags: ['ipc', 'unix-socket', 'ndjson', 'daemon', 'wire-codec'],
      implementations: {
        esm: {
          filename: 'unix-ipc-server.mjs',
          code: `import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export function startUnixSpiServer({ socketPath, providerId, handlers }) {
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', async (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let req;
        try { req = JSON.parse(line); } catch { continue; }
        if (req.op === 'spi.ping') {
          sock.write(JSON.stringify({ spi: '0.2', id: req.id, ok: true, provider: providerId, result: { pong: true } }) + '\\n');
          continue;
        }
        const fn = handlers[req.op];
        if (typeof fn !== 'function') {
          sock.write(JSON.stringify({ spi: '0.2', id: req.id, ok: false, provider: providerId, error: { code: 'UNSUPPORTED_OP', message: \`Unsupported op: \${req.op}\` } }) + '\\n');
          continue;
        }
        try {
          const result = await fn(req.params || {}, req.context || {});
          sock.write(JSON.stringify({ spi: '0.2', id: req.id, ok: true, provider: providerId, result }) + '\\n');
        } catch (err) {
          sock.write(JSON.stringify({ spi: '0.2', id: req.id, ok: false, provider: providerId, error: { code: 'INTERNAL', message: err.message } }) + '\\n');
        }
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(socketPath, () => {
      try { fs.chmodSync(socketPath, 0o600); } catch {}
      resolve(server);
    });
  });
}
`,
        },
      },
    },
    {
      id: 'spi-kernel-polyglot',
      name: 'Polyglot Tier-B Stdlib Kernels (Python 3.11+ & Go 1.22+)',
      pattern: 'singleton-di',
      languages: ['python', 'go', 'bash'],
      summary:
        'Zero-dependency Tier-B stdlib SPI runtime kernels (Python 3.11+ spi_kernel.py & Go 1.22+ spi_kernel.go) and Tier-A CLI bridge (spi-bridge.sh) proven 100% compliant against kernel-tck.json.',
      tags: ['kernel', 'python', 'go', 'bash', 'zero-dep', 'semver', 'ndjson', 'codegen'],
      implementations: {
        python: {
          filename: 'spi_kernel.py',
          code: renderPythonKernel(),
        },
        go: {
          filename: 'spi_kernel.go',
          code: renderGoKernel('spi'),
        },
        bash: {
          filename: 'spi-bridge.sh',
          code: pickFile(bridgeDiscoveryBundle.files, 'spi-bridge.sh'),
        },
      },
      aiHints: {
        usage: 'Generate full typed contract SDKs + TCKs + kernels via `harness-spi codegen <contract-uri> --lang <ts|py|go|bridge> --out <dir>`.',
      },
    },
  ];
}
