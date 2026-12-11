---
name: harness-spi-author
description: Construct decoupled, contract-bound AI coding harness plugins (providers, consumers, extension contributors, or pipeline guards) by discovering contracts and polyglot base objects from the Harness SPI SDK MCP (MCP -> CLI -> HTTP) and verifying them against live TCK conformance suites.
---

# Authoring Plugins with Harness SPI (MCP -> CLI -> HTTP)

Use this workflow whenever building a plugin that **provides** or **consumes** cross-plugin capabilities without tight coupling.

## Workflow
1. **Search & Discover (L0/L1):** Call `spi_search` (or `spi_catalog_discover`) to locate the target contract (`harness-discovery@1`, `policy-guard@1`, `harness-catalog@1`, `context-provider@1`, `agent-messaging@1`) and pluggability pattern (`singleton`, `collection`, `pipeline`, `pubsub`).
2. **Hydrate Blueprint & Base Objects (L2):** Call `spi_construct_plan` (backed by HTTP `/v0.1/bundle`) with `contract`, `role` (`provider`, `consumer`, `extension-contributor`, `pipeline-guard`), `lang` (`ts`, `esm`, `python`, `go`, `bash`), and `transport` (`static`, `state`, `exec`, `ipc`, `hybrid`). For TypeScript plugins, prefer `HarnessSpiClient`, `SingletonPort<T>`, and `ExecProviderBase<T>` from the `ts` base objects.
3. **Construct Zero-Coupling Code:**
   - Never hardcode another plugin's home directory or concrete env vars inside a consumer.
   - Always supply a built-in fallback adapter for `fail-open` contracts so end users never need sibling plugins or the `harness-spi` SDK installed at runtime.
   - Write `capabilities.json` declaring `provides[]`, `consumes[]`, and `subscribes[]`.
4. **Certify with Live TCK:** Run `spi_tck_verify` (or `harness-spi verify <contract> <provider-id> --json`) until 100% of conformance assertions pass.
