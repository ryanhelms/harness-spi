# Harness SPI — Open Service Provider Interface for AI Coding Harnesses

**Harness SPI** (`v0.1`) is a vendor-neutral, polyglot **Plugin-to-Plugin IoC / DI, Extension Point, Pipeline, IPC, and Typed Event** specification, AI-optimized HTTP framework catalog, zero-dependency reference runtime, TCK conformance runner, and SEP-1865 MCP Apps Studio.

## Architecture

- **Strict Contract-Bound Access Stack:** `MCP / MCP Apps → CLI (harness-spi) → HTTP Base Access Model` *(with `ETag` + SHA-256 caching and local `file://` mirror support)*.
- **AI-Optimized Data Source:** `/.well-known/harness-spi.json`, `/llms.txt`, `/openapi.json`, faceted BM25 `/v0.1/search` (+ offline `/v0.1/search-index.json`), selective `?fields=`/`?lang=` hydration, single-shot `/v0.1/bundle`, and `Accept: text/markdown` negotiation.
- **Zero-Coupling End-User Runtime:** Plugins constructed from SDK base objects resolve contracts locally via `~/.config/harness-spi/` (6-tier DI precedence, `static`/`state`/`exec`/`ipc`/`injected` + `hybrid` transports, `singleton`/`collection`/`pipeline` cardinalities, contract-scoped CloudEvents + echo-loop suppression) with zero runtime dependency on the `harness-spi` plugin.

See [spec/RFC-0001.md](spec/RFC-0001.md) for the complete normative specification.

## Quickstart

```bash
npm install
npm run build        # Builds dist-catalog/ (AI-optimized HTTP data source) and assets/studio.html (SEP-1865 MCP App)
npm test             # Runs full container, events, HTTP->CLI->MCP, and polyglot TCK swap suites
npm run serve        # Starts local HTTP Base Access Model on http://127.0.0.1:4173
```
