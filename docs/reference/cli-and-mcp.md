---
type: Reference
title: CLI & MCP Server Reference
description: Contract-bound CLI commands, 37 MCP tools strictly executing the CLI subprocess, URI-driven contract resolution, full validation suite, and SEP-1865 Harness SPI Studio metadata.
status: stable
tags: [reference, cli, mcp, mcp-apps, tools, semver, validation, uri]
generated:
  by: harness-spi/0.3.0
  at: "2026-12-11T11:15:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# CLI & MCP Server Reference

**Strict Architectural Invariant:** 100% of MCP tools and data resources in `lib/mcp.mjs` execute `scripts/harness-spi.mjs` directly as a CLI subprocess (`MCP -> CLI -> Resolved Contract URI`), and every contract/TCK retrieval resolves and fetches directly from the authoritative local (`file://`, `local/*`) or remote (`https://`, `<domain>/*`, registry) URI.

## Core MCP Tools (`34` Model + `3` App-Only)

- **Discovery, Search & Catalog Artifacts:** `spi_open_studio`, `spi_catalog_discover`, `spi_search`, `spi_schemas_list`, `spi_schemas_get`, `spi_patterns_list`, `spi_patterns_get`, `spi_templates_list`, `spi_templates_get`, `spi_base_objects_list`, `spi_base_objects`, `spi_construct_plan`, `spi_feed`
- **URI-Driven Contract Resolution & Lifecycle:** `spi_contract_resolve`, `spi_contract_get`, `spi_contract_versions`, `spi_contract_init`, `spi_contract_lint`, `spi_contract_validate`, `spi_contract_install_local`, `spi_contract_diff`, `spi_contract_publish`, `spi_federate_register`
- **Validation & SemVer Toolset:** `spi_validate_descriptor`, `spi_validate_capabilities`, `spi_validate_envelope`, `spi_validate_bindings`, `spi_validate_plugin`, `spi_semver_check`
- **Local IoC Registry, Config & TCK:** `spi_providers_list`, `spi_explain`, `spi_bind`, `spi_tck_verify`, `spi_doctor`, `spi_config_get`, `spi_config_catalog_add`, `spi_config_cache_clear`
- **App-Only (`visibility: ["app"]`):** `spi_app_state`, `spi_app_save_binding`, `spi_app_event_test`

## SEP-1865 MCP App Resource

- **URI:** `ui://harness-spi/studio.html` (`text/html;profile=mcp-app`)
- **Entrypoints:** Inline conversation cards, Antigravity `aux_pane` (`+` menu), and `global` left sidebar (`Harness SPI Studio`).
