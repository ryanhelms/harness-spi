---
type: Reference
title: Contracts & HTTP Edge Registry API
description: Standard v0.1 contract catalog, Cloudflare D1/R2/Vectorize endpoints, hybrid RRF search parameters, and immutability guarantees.
status: stable
tags: [reference, contracts, http, api, cloudflare, vectorize, d1, r2]
generated:
  by: harness-spi/0.6.0
  at: "2026-12-11T11:00:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Contracts & HTTP Edge Registry API

## Inaugural Standard Contracts (`v0.1`)

| Contract | Cardinality | Fail Mode | Purpose |
|---|---|---|---|
| `harness-discovery@1` | `singleton` + `events` | `fail-open` | Discover installed AI harnesses, generic `adapter` + `metadata`, config dirs, workspace markers, and change events |
| `policy-guard@1` | `pipeline` (`fail-fast-deny`) | `fail-closed` | Ordered `PreToolUse` command, network, and file-write security guards |
| `harness-catalog@1` | `collection` | `fail-open` | Declarative extension point contributing new harness definitions (`adapter` + `metadata`) |
| `context-provider@1` | `collection` | `fail-open` | Multi-plugin token-budgeted `SessionStart` context enrichment |
| `agent-messaging@1` | `singleton` + `ipc` + `events` | `fail-open` | Decoupled inter-agent messaging over Unix sockets, NATS, or MCP bridges (`1.1.0` adds optional `rooms`, `peers`, `ack`, `webhook-verify`) |
| `voice-profile@0.1` | `singleton` + `events` | `fail-open` | Pluggable AI communication voice, tone, pace, and writing standards (`ISO 24495-1`, `ASD-STE100`, `BLUF`, `W3C COGA`) |

## Production HTTP Endpoints (`https://harness-spi.helms.ai`)

- `GET /.well-known/harness-spi.json` — Root framework discovery manifest with live counts, capabilities, and optional Ed25519 `jwks`
- `GET /llms.txt` & `GET /llms-full.txt` — AI navigation map combining live registry contracts and OKF docs
- `GET /openapi.json` — OpenAPI 3.1 contract for the HTTP base access model
- `GET /v0.1/search?q=...&kind=...&cardinality=...&lang=...&trust=...&status=...&namespace=...&sourceDomain=...&offset=...&maxTokens=...` — Hybrid Vectorize v2 + D1 FTS5 BM25 Reciprocal Rank Fusion search
- `GET /v0.1/bundle?contract=...&version=...&role=...&lang=...&transport=...` — Single-shot plugin construction bundle (supports optional SemVer pinning and federated contracts)
- `GET /v0.1/contracts/<slug>/versions.json` — List all immutable SemVer revisions published in a compatibility-epoch channel (`@<major>` or `@0.<minor>`)
- `GET /v0.1/contracts/<slug>/<semver>/(contract|tck).json` — Immutable content-addressed SemVer contract & TCK revision in R2 (`Cache-Control: immutable`)
- `GET /v0.1/providers/index.json` & `GET/POST /api/v0.1/providers` — Registry Provider Directory & TCK Conformance Attestations
- `GET /v0.1/integrity.json`, `GET /v0.1/integrity.sig.json` & `GET /v0.1/feed.json` — Live SHA-256 integrity manifest (including immutable revisions), Ed25519 signature, and What’s New changelog feed
- `POST /api/v0.1/publish` — Authenticated SemVer-checked, linted contract publisher with stable-latest protection
- `POST /api/v0.1/contracts/<slug>/deprecate`, `POST /api/v0.1/contracts/<slug>/<semver>/yank`, `DELETE /api/v0.1/contracts/<slug>` — Contract deprecation, revision yank, and archival lifecycle endpoints
- `POST /api/v0.1/auth/{register,domain/challenge,domain/verify}` & `GET/POST/DELETE /api/v0.1/auth/tokens` — GitHub PAT / GitHub Actions OIDC publisher registration, DNS-TXT / `.well-known` domain verification, and scoped API token management
- `GET/POST /api/v0.1/federate`, `POST /api/v0.1/federate/:domain/sync`, `DELETE /api/v0.1/federate/:domain` — Hardened, SSRF-guarded self-hosted domain registration, TCK/revision verification, stale pruning, and 6-hour Cron re-indexing
- `GET /registry` — Interactive Live Registry Explorer Web UI for browsing contracts, providers, federated domains, self-hosting guides, and live feed events
