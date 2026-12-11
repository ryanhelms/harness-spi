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

- **Strict Contract-Bound Access Stack:** `MCP / MCP Apps → CLI (harness-spi) → HTTP Base Access Model` *(with `ETag` + SHA-256 caching and local `file://` mirror support)*.
- **AI-Optimized Edge Registry (`https://harness-spi.helms.ai`):** `/.well-known/harness-spi.json`, `/llms.txt`, `/openapi.json`, Hybrid Semantic (Vectorize v2 + Workers AI) + Lexical (D1 FTS5 BM25) RRF `/v0.1/search`, immutable R2 SemVer contract revisions, single-shot `/v0.1/bundle`, community publishing (`/api/v0.1/publish`), and federated domain sync (`/api/v0.1/federate`).
- **Zero-Coupling End-User Runtime:** Plugins constructed from SDK base objects resolve contracts locally via `~/.config/harness-spi/` with zero runtime dependency on the `harness-spi` plugin.

See [docs/reference/rfc-0001.md](docs/reference/rfc-0001.md) and [docs/reference/rfc-0002.md](docs/reference/rfc-0002.md) for the complete normative specifications.
