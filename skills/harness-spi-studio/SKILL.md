---
name: harness-spi-studio
description: Launch and use the interactive Harness SPI Studio MCP App (Explorer, Live IoC Graph Visualizer, Interactive Contract Playground & Implementation Swapper, Visual Plugin Constructor, TCK & Event Sandbox) and inspect/bind local ~/.config/harness-spi/ providers.
---

# Harness SPI Studio & IoC Inspector

- Call `spi_open_studio` (optionally with `tab: "playground"`) to launch the interactive SEP-1865 MCP App (`ui://harness-spi/studio.html`) in the side pane or sidebar.
- Call `spi_invoke` to test a contract operation with JSON input against any swapped provider (`provider: "<id>"`, `"auto"`, or `"inline-mock"`) without mutating bindings, complete with live input/output JSON Schema validation.
- Call `spi_compare_providers` to run identical JSON input across multiple swapped provider implementations side-by-side and inspect latency, output schema conformance, and key-by-key diffs.
- Call `spi_explain` to inspect the 6-tier DI resolution trace (`injected` -> `env` -> `workspace` -> `user-binding` -> `auto-priority` -> `fallback`).
- Call `spi_bind` to pin a specific provider, force `"builtin"` fallback, disable a provider, or reorder `pipeline` stages.
- Call `spi_doctor` to audit `0700`/`0600` permissions, stale descriptors, Unix sockets, and HTTP cache health.
