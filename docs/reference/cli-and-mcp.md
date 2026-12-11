---
type: Reference
title: CLI & MCP Server Reference
description: Contract-bound CLI commands, 39 MCP tools strictly executing the CLI subprocess (including Playground invoke/compare implementation swapping), URI-driven contract resolution, full validation suite, and SEP-1865 Harness SPI Studio metadata.
status: stable
tags: [reference, cli, mcp, mcp-apps, tools, semver, validation, uri, playground]
generated:
  by: harness-spi/0.5.0
  at: "2026-12-11T12:00:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# CLI & MCP Server Reference

**Strict Architectural Invariant:** 100% of MCP tools and data resources in `lib/mcp.mts` execute `scripts/harness-spi.mts` directly as a CLI subprocess (`MCP -> CLI -> Resolved Contract URI`), and every contract/TCK retrieval resolves and fetches directly from the authoritative local (`file://`, `local/*`) or remote (`https://`, `<domain>/*`, registry) URI.

## Core MCP Tools (`36` Model + `3` App-Only)

- **Discovery, Search & Catalog Artifacts:** `spi_open_studio`, `spi_catalog_discover`, `spi_search`, `spi_schemas_list`, `spi_schemas_get`, `spi_patterns_list`, `spi_patterns_get`, `spi_templates_list`, `spi_templates_get`, `spi_base_objects_list`, `spi_base_objects`, `spi_construct_plan`, `spi_feed`
- **Playground & Implementation Swapping:** `spi_invoke` (execute any contract operation with JSON input against a swapped provider, `auto`, or `inline-mock` without mutating bindings + live input/output schema validation), `spi_compare_providers` (execute identical JSON input across multiple swapped implementations side-by-side with latency + key-by-key diffs + schema conformance)
- **URI-Driven Contract Resolution & Lifecycle:** `spi_contract_resolve`, `spi_contract_get`, `spi_contract_versions`, `spi_contract_init`, `spi_contract_lint`, `spi_contract_validate`, `spi_contract_install_local`, `spi_contract_diff`, `spi_contract_publish`, `spi_contract_deprecate`, `spi_contract_yank`, `spi_federate_register`, `spi_federate_sync`, `spi_federate_unregister`
- **Self-Hosted Registry Builder, Auth, Lockfiles & Provider Directory:** `spi_registry_init`, `spi_registry_build`, `spi_registry_validate`, `spi_registry_export_worker`, `spi_auth_register`, `spi_auth_domain_challenge`, `spi_auth_domain_verify`, `spi_auth_tokens`, `spi_providers_directory`, `spi_providers_attest`, `spi_lock_generate`, `spi_lock_verify`
- **Validation & SemVer Toolset:** `spi_validate_descriptor`, `spi_validate_capabilities`, `spi_validate_envelope`, `spi_validate_bindings`, `spi_validate_plugin`, `spi_semver_check`
- **Local IoC Registry, Config & TCK:** `spi_providers_list`, `spi_explain`, `spi_bind`, `spi_tck_verify`, `spi_doctor`, `spi_config_get`, `spi_config_catalog_add`, `spi_config_cache_clear`
- **App-Only (`visibility: ["app"]`):** `spi_app_state`, `spi_app_save_binding`, `spi_app_event_test`

## SEP-1865 MCP App Resource

- **URI:** `ui://harness-spi/studio.html` (`text/html;profile=mcp-app`)
- **Tabs:** `Explorer`, `IoC Graph`, `Playground` (input → output implementation swapper & side-by-side compare), `Constructor`, `TCK & Events`
- **Entrypoints:** Inline conversation cards, Antigravity `aux_pane` (`+` menu), and `global` left sidebar (`Harness SPI Studio`).
