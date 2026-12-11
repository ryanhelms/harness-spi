---
type: Overview
title: Harness SPI Architecture Overview
description: Two-plane IoC/DI architecture, 6-tier resolution precedence, polyglot transports, and security boundaries for Harness SPI.
status: stable
tags: [overview, architecture, ioc, spi, mcp-apps]
generated:
  by: harness-spi/0.1.0
  at: "2026-12-11T10:35:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Harness SPI Architecture Overview

Harness SPI (*Open Service Provider Interface*) provides deterministic **Plugin-to-Plugin Inversion of Control (IoC) and Dependency Injection (DI)** across AI coding harnesses without LLM token overhead or tight coupling.

## Two-Plane Design

1. **Plane 1 — AI-Optimized HTTP Registry & Thin SDK (`MCP -> CLI -> HTTP`):**
   - Hosted at `https://harness-spi.helms.ai` on Cloudflare Workers + Static Assets + D1 FTS5 + R2 immutable SemVer storage + Vectorize v2 + Workers AI hybrid search.
   - Exposes `/.well-known/harness-spi.json`, `/llms.txt`, `/openapi.json`, `/v0.1/search`, `/v0.1/bundle`, `/v0.1/feed.json`, and `/api/v0.1/{publish,federate}`.
   - The installed `harness-spi` plugin is ultra-thin: it ships zero hardcoded contract libraries, caching verified HTTP artifacts by `ETag` + SHA-256 with automatic offline BM25 fallback and optional `file://` local mirrors.
2. **Plane 2 — Zero-Dependency Local IoC Runtime (`~/.config/harness-spi/`):**
   - Plugins constructed from SDK base objects resolve contracts locally via 6-tier precedence (`injected` → `env` → workspace ID-only `.harness-spi.json` → user `bindings.json` → auto-priority → built-in fallback).
   - Supports `singleton`, `collection`, and `pipeline` cardinalities, 5 transports (`static`, `state`, `exec`, `ipc`, `injected` + `hybrid`), and contract-scoped CloudEvents with echo-loop suppression.
   - End users never need the `harness-spi` SDK plugin installed just to run plugins built against Harness SPI contracts.
