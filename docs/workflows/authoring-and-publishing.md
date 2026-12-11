---
type: Workflow
title: Authoring, Versioning, Publishing & Federation
description: Scaffold custom contracts, run automated SemVer breaking-change diffs, publish immutable revisions, and federate self-hosted domains.
status: stable
tags: [workflow, contracts, semver, publish, federation]
generated:
  by: harness-spi/0.4.0
  at: "2026-12-11T11:45:00Z"
stale_after: "2027-06-11T00:00:00Z"
---

# Authoring, Versioning, Publishing & Federation

## Three-Tier Contract Ownership

- **Core Standard (`<name>@<major>`):** Built-in standard contracts such as `harness-discovery@1` and `policy-guard@1`.
- **Community & Org Shared (`@<org>/<name>@<major>` or `<domain>/<name>@<major>`):** Published centrally via `POST /api/v0.1/publish` or self-hosted via `POST /api/v0.1/federate` — both automatically indexed into Hybrid Semantic + BM25 search on `https://harness-spi.helms.ai`.
- **Private Drafts (`local/<name>@<major>`):** Local-only contracts for experimentation or internal private HTTPS catalogs.

## Step-by-Step Workflow

```bash
# 1. Scaffold contract.json + tck.json + README.md
node scripts/harness-spi.mts contract init @acme/ticket-context@1 --cardinality collection

# 2. Validate namespace, schema, fail-mode, and TCK coverage
node scripts/harness-spi.mts contract lint ./@acme__ticket-context@1

# 3. Check SemVer breaking changes against previous revision
node scripts/harness-spi.mts contract diff harness-discovery@1 ./draft/contract.json

# 4. Publish immutable SemVer revision to https://harness-spi.helms.ai
HARNESS_SPI_TOKEN=... node scripts/harness-spi.mts contract publish ./@acme__ticket-context@1

# 5. Or federate a self-hosted /.well-known/harness-spi.json domain
node scripts/harness-spi.mts federate register https://acme.com/.well-known/harness-spi.json
```
