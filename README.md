# Harness SPI — Open Service Provider Interface for AI Coding Harnesses

**Harness SPI** (`v0.2`) is a vendor-neutral, polyglot **Plugin-to-Plugin IoC / DI, Extension Point, Pipeline, IPC, and Typed Event** specification, AI-optimized Cloudflare edge registry (`https://harness-spi.helms.ai`), zero-dependency reference runtime with **Hybrid Compatibility-Epoch Channels (`@<major>` / `@0.<minor>`) + First-Class SemVer (`contractVersion` / `contractRange`)**, exact-revision TCK conformance runner, and SEP-1865 MCP Apps Studio.

## Install

```bash
# Claude Code
/plugin install harness-spi --marketplace ryanhelms/marketplace

# OpenAI Codex
codex plugin marketplace add https://github.com/ryanhelms/marketplace

# Google Antigravity
cp -R plugins/harness-spi ~/.gemini/config/plugins/harness-spi
```

## Architecture

- **Strict TypeScript SDK & Pluggable Client (`0.6.0`, zero runtime npm deps, Node `>=22.18`):** Generic `HarnessSpiClient<TRegistry>` & fluent `HarnessSpiClientBuilder`, open declaration-mergeable `SpiContractRegistry`, typed `SingletonPort` / `CollectionPort` / `PipelinePort`, abstract `SpiProviderBase` / `ExecProviderBase` / `StaticProviderBase` / `HybridProviderBase`, pluggable `SpiTransport`, `SpiPipelineStrategy`, `SpiInvocationMiddleware`, `SpiUriSchemeHandler`, `SpiValidationRule`, and immutable `SemverVersion` / `SemverRange` value objects.
- **Standard Contracts & Pluggable AI Voice Reference Providers (`voice-profile@0.1`):** Ships 6 standard contracts (`harness-discovery@1`, `policy-guard@1`, `harness-catalog@1`, `context-provider@1`, `agent-messaging@1`, and `voice-profile@0.1`) plus 4 hot-swappable `ExecProviderBase<VoiceProfileV01>` reference voice implementations (`iso-24495-plain-english`, `asd-ste100`, `executive-bluf`, `w3c-coga-clear`) under `examples/voice-providers/`.
- **Strict Contract-Bound Access Stack:** `MCP / MCP Apps → CLI subprocess (scripts/harness-spi.mts) → Authoritative Contract URI` *(every MCP tool executes the CLI directly; every contract/TCK retrieval resolves directly to its authoritative local `file://` / `local/*` or remote `https://` / `<domain>/*` / registry URI with `ETag` + SHA-256 verification)*.
- **Full Validation, Playground & Framework Toolset (CLI + MCP):** `invoke` & `compare` (non-destructive implementation swapping + side-by-side output diffing + live schema checking in Studio's Playground tab), `contract resolve|validate|lint|diff|install-local|publish`, `validate descriptor|capabilities|envelope|bindings|plugin`, `schemas|patterns|templates|base-objects`, `semver check`, `config`, `explain`, `bind`, and exact-revision `verify`.
- **AI-Optimized Edge Registry (`https://harness-spi.helms.ai`):** `/.well-known/harness-spi.json`, `/llms.txt`, `/openapi.json`, Hybrid Semantic (Vectorize v2 + Workers AI) + Lexical (D1 FTS5 BM25) RRF `/v0.1/search`, immutable R2 SemVer contract revisions, single-shot `/v0.1/bundle`, community publishing (`/api/v0.1/publish`), and federated domain sync (`/api/v0.1/federate`).
- **Zero-Coupling End-User Runtime:** Plugins constructed from SDK base objects resolve contracts locally via `~/.config/harness-spi/` with zero runtime dependency on the `harness-spi` plugin.

See [docs/reference/rfc-0001.md](docs/reference/rfc-0001.md) and [docs/reference/rfc-0002.md](docs/reference/rfc-0002.md) for the complete normative specifications.
