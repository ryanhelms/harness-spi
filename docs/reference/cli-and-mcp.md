---
type: Reference
title: CLI & MCP Server Reference
description: Contract-bound CLI commands, 18 model MCP tools, 3 app-only tools, SemVer range/revision flags, and SEP-1865 Harness SPI Studio metadata.
status: stable
tags: [reference, cli, mcp, mcp-apps, tools, semver]
generated:
  by: harness-spi/0.2.0
  at: "2026-12-11T11:00:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# CLI & MCP Server Reference

Every MCP tool delegates 1:1 through `lib/cli-core.mjs` to the HTTP Base Access Model (`MCP -> CLI -> HTTP`).

## Core MCP Tools

- **Discovery & Search:** `spi_open_studio`, `spi_catalog_discover`, `spi_search`, `spi_contract_get` (supports exact `version` / SemVer `range`), `spi_contract_versions`, `spi_base_objects`, `spi_construct_plan`, `spi_feed`
- **Local IoC Registry & TCK:** `spi_providers_list`, `spi_explain` (supports `contract_range`), `spi_bind` (supports `contract_range`), `spi_tck_verify` (pins TCK to provider `contractVersion` or explicit `contract_version`), `spi_doctor`
- **Contract Authoring & Federation:** `spi_contract_init`, `spi_contract_lint`, `spi_contract_diff`, `spi_contract_publish`, `spi_federate_register`
- **App-Only (`visibility: ["app"]`):** `spi_app_state`, `spi_app_save_binding`, `spi_app_event_test`

## SEP-1865 MCP App Resource

- **URI:** `ui://harness-spi/studio.html` (`text/html;profile=mcp-app`)
- **Entrypoints:** Inline conversation cards, Antigravity `aux_pane` (`+` menu), and `global` left sidebar (`Harness SPI Studio`).
