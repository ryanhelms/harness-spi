---
type: Guide
title: Quickstart
description: Install the thin SDK + TCK plugin, search live contracts over HTTPS, launch Harness SPI Studio, and verify providers.
status: stable
tags: [quickstart, cli, mcp, studio, tck]
generated:
  by: harness-spi/0.4.0
  at: "2026-12-11T11:45:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Quickstart

## Discover Live Contracts Over HTTPS

```bash
node scripts/harness-spi.mts catalog discover --json
node scripts/harness-spi.mts search "policy guard pipeline" --kind contract --json
```

## Generate a Plugin Construction Blueprint

```bash
node scripts/harness-spi.mts construct plan \
  --contract harness-discovery@1 \
  --role provider \
  --lang ts \
  --transport exec \
  --json
```

## Verify Any Provider Against the Live TCK

```bash
node scripts/harness-spi.mts verify harness-discovery@1 harness-detection --json
```

## Launch Harness SPI Studio (SEP-1865 MCP App)

In Antigravity, open **Harness SPI Studio** from the side pane (`+`) or left sidebar, or invoke `spi_open_studio` to browse live contracts, visualize your machine's IoC dependency graph, construct plugins, and run interactive TCK checks.
