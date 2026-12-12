---
description: "Core mission, architectural seams, and hard non-goal scope boundaries keeping harness-spi focused and free of domain creep"
mode: always
priority: 10
---

# Harness SPI Mission, Architecture & Scope Guardrails

## Core Identity (What `harness-spi` Is)
`harness-spi` is strictly a **vendor-neutral Capability Control Plane, Polyglot Contract IDL Compiler, Local IoC/Interceptor Kernel, Cryptographic TCK/Lockfile Verifier, and SEP-1865 MCP Apps Studio** for AI coding harnesses.

Preserve these non-negotiable architectural seams on every change:
- **Zero runtime npm dependencies** across the core runtime (`lib/`), CLI (`scripts/harness-spi.mts`), MCP server (`lib/mcp.mts`), and emitted TypeScript, Python, Go, and Tier-A bridge SDKs (`Node >=22.18` stdlib only).
- **Strict `MCP -> CLI -> Authoritative Contract URI` boundary**: `lib/mcp.mts` executes `scripts/harness-spi.mts` via subprocess (`worker-stdio` / one-shot) and imports zero runtime, container, catalog, or validator internals; `lib/codegen-core/` imports zero SPI runtime modules; `lib/generated-contracts.mts` stays in zero-drift lockstep with `catalog/src/contracts.mts`.
- **Zero concrete plugin coupling**: Consumers and core resolution logic depend solely on contract IDs/URIs (`injected > env > workspace > user-binding > auto-priority > fallback`), never on hardcoded provider plugin names or repo paths.

## Hard Scope Boundaries (What `harness-spi` Must Not Become)
Keep `harness-spi` on course by rejecting out-of-scope domain creep and routing those responsibilities to dedicated external plugins or contracts:
1. **Not a durable workflow engine or scheduler**: Keep invocations stateless and short-lived; multi-step sagas, retries across reboots, cron schedules, and human-approval state machines belong in `northstar`, Cloudflare Workflows/Durable Objects, or `/automation` calling SPI ports.
2. **Not a distributed message broker or streaming bus**: Keep NDJSON wire envelopes unary request/response and `SpiEventBus` strictly local CloudEvents trigger fan-out; multi-node durable pub/sub, replayable logs, and streaming backpressure belong in `agent-bus` (NATS JetStream) plugged in via `agent-messaging@1` or custom `SpiTransport`.
3. **Not an OS or container sandbox**: Keep `policy-guard@1`, `dlp-sanitizer@0.1`, and `0700`/`0600` descriptor checks as cooperative application-layer policy gates; container, VM, and kernel isolation belong in `sbx`.
4. **Not an LLM planner, prompt orchestrator, or RAG/vector store**: Keep zero LLM calls, planning loops, or codebase embedding stores out of the local runtime; planning and indexing belong in `crew`, `harness-coordinator`, `northstar`, and context contributor plugins.
5. **Not a package manager, binary installer, or daemon supervisor**: Discover, health-check, pool, lock, and invoke installed descriptors (surfacing `installHint`s), leaving artifact installation, vendoring, and OS service supervision to `plugin-forge`, `helms-ctl`, `marketplace`, and `launchd`/`systemd`.

## Trajectory Litmus Test & Verification
- **Litmus test before adding code**: Ask *"Does this define, compile, resolve, validate, transport, or verify a contract boundary?"* If it implements concrete domain logic, build it as a separate **provider or consumer plugin** bound to a contract—not inside `harness-spi`.
- **Verification**: Run `npm run verify` (`npm run typecheck && npm run build && npm test`) and `node .rules/sync.mjs --check` before opening or merging any PR.
