// Authoritative Polyglot Base Objects served via HTTP /v0.1/base-objects/* for constructing compliant plugins.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BaseObjectArtifact } from '../../lib/search-engine.mts';

const ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

export function buildBaseObjects(): BaseObjectArtifact[] {
  const liteSource = fs.readFileSync(path.join(ROOT, 'lib', 'lite.mts'), 'utf8');
  const containerSource = fs.readFileSync(path.join(ROOT, 'lib', 'container.mts'), 'utf8');
  const clientSource = fs.readFileSync(path.join(ROOT, 'lib', 'client.mts'), 'utf8');
  const eventsSource = fs.readFileSync(path.join(ROOT, 'lib', 'events.mts'), 'utf8');
  const providerBaseSource = fs.readFileSync(path.join(ROOT, 'lib', 'provider-base.mts'), 'utf8');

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
          code: `"""Base Object: Harness SPI Singleton Consumer helper (Python 3 stdlib only)."""
import json, os, pathlib, subprocess

def resolve_spi_home() -> pathlib.Path:
    if os.environ.get("HARNESS_SPI_HOME"):
        return pathlib.Path(os.environ["HARNESS_SPI_HOME"]).resolve()
    if os.environ.get("XDG_CONFIG_HOME"):
        return pathlib.Path(os.environ["XDG_CONFIG_HOME"]).resolve() / "harness-spi"
    return pathlib.Path.home() / ".config" / "harness-spi"

def invoke_exec_descriptor(desc: dict, op: str, params: dict, timeout: float = 3.0) -> dict:
    exec_cfg = desc.get("exec") or desc.get("transports", {}).get("exec")
    req = {"spi": "0.2", "id": "py-req-1", "contract": desc["contract"], "op": op, "params": params}
    proc = subprocess.run(
        [exec_cfg["command"], *exec_cfg.get("args", [])],
        input=json.dumps(req) + "\\n", text=True, capture_output=True, timeout=timeout, check=False,
    )
    return json.loads(proc.stdout.strip().splitlines()[-1])
`,
        },
        go: {
          filename: 'port_consumer.go',
          code: `package spi

import (
	"bytes"
	"encoding/json"
	"os/exec"
)

type WireRequest struct {
	SPI      string         \`json:"spi"\`
	ID       string         \`json:"id"\`
	Contract string         \`json:"contract"\`
	Op       string         \`json:"op"\`
	Params   map[string]any \`json:"params"\`
}

type WireResponse struct {
	SPI      string         \`json:"spi"\`
	ID       string         \`json:"id"\`
	OK       bool           \`json:"ok"\`
	Provider string         \`json:"provider"\`
	Result   map[string]any \`json:"result,omitempty"\`
	Error    *WireError     \`json:"error,omitempty"\`
}

type WireError struct {
	Code    string \`json:"code"\`
	Message string \`json:"message"\`
}

func InvokeExec(command string, args []string, req WireRequest) (*WireResponse, error) {
	payload, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	cmd := exec.Command(command, args...)
	cmd.Stdin = bytes.NewReader(append(payload, '\\n'))
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	var resp WireResponse
	if err := json.Unmarshal(bytes.TrimSpace(out), &resp); err != nil {
		return nil, err
	}
	return &resp, nil
}
`,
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
          code: `#!/usr/bin/env python3
"""Base Object: Harness SPI v0.2 exec provider handler (Python 3 stdlib only)."""
import json, sys

def run_exec_provider(provider_id: str, handlers: dict) -> None:
    req = json.loads(sys.stdin.read().strip() or "{}")
    op = req.get("op", "")
    req_id = req.get("id", "req")
    fn = handlers.get(op)
    if fn is None:
        print(json.dumps({
            "spi": "0.2", "id": req_id, "ok": False, "provider": provider_id,
            "error": {"code": "UNSUPPORTED_OP", "message": f"Unsupported op: {op}", "retryable": False},
        }))
        return
    try:
        result = fn(req.get("params") or {}, req.get("context") or {})
        print(json.dumps({"spi": "0.2", "id": req_id, "ok": True, "provider": provider_id, "result": result}))
    except Exception as exc:
        print(json.dumps({
            "spi": "0.2", "id": req_id, "ok": False, "provider": provider_id,
            "error": {"code": "INTERNAL", "message": str(exc), "retryable": False},
        }))
`,
        },
        bash: {
          filename: 'spi-provider.sh',
          code: `#!/usr/bin/env bash
# Base Object: Harness SPI v0.2 exec provider skeleton (requires jq or python3 for JSON parsing)
set -euo pipefail
REQ="$(cat)"
REQ_ID="$(printf '%s' "$REQ" | jq -r '.id // "req"')"
OP="$(printf '%s' "$REQ" | jq -r '.op // ""')"
PROVIDER_ID="my-bash-provider"

case "$OP" in
  detect)
    printf '{"spi":"0.2","id":"%s","ok":true,"provider":"%s","result":{"detectedIds":["claude"],"harnesses":{"claude":{"configDir":"%s/.claude","adapter":"claude"}}}}\n' "$REQ_ID" "$PROVIDER_ID" "$HOME"
    ;;
  resolve-homes)
    printf '{"spi":"0.2","id":"%s","ok":true,"provider":"%s","result":{"homes":{"claude":"%s/.claude"}}}\n' "$REQ_ID" "$PROVIDER_ID" "$HOME"
    ;;
  *)
    printf '{"spi":"0.2","id":"%s","ok":false,"provider":"%s","error":{"code":"UNSUPPORTED_OP","message":"Unsupported op: %s","retryable":false}}\n' "$REQ_ID" "$PROVIDER_ID" "$OP"
    ;;
esac
`,
        },
        go: {
          filename: 'spi_provider.go',
          code: `package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
)

type Req struct {
	ID     string         \`json:"id"\`
	Op     string         \`json:"op"\`
	Params map[string]any \`json:"params"\`
}

func respond(v any) {
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}

func RunProvider(providerID string, handlers map[string]func(map[string]any) (any, error)) {
	scanner := bufio.NewScanner(os.Stdin)
	if !scanner.Scan() {
		return
	}
	var req Req
	_ = json.Unmarshal(scanner.Bytes(), &req)
	fn, ok := handlers[req.Op]
	if !ok {
		respond(map[string]any{"spi": "0.2", "id": req.ID, "ok": false, "provider": providerID, "error": map[string]any{"code": "UNSUPPORTED_OP", "message": "Unsupported op"}})
		return
	}
	res, err := fn(req.Params)
	if err != nil {
		respond(map[string]any{"spi": "0.2", "id": req.ID, "ok": false, "provider": providerID, "error": map[string]any{"code": "INTERNAL", "message": err.Error()}})
		return
	}
	respond(map[string]any{"spi": "0.2", "id": req.ID, "ok": true, "provider": providerID, "result": res})
}
`,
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
  ];
}
