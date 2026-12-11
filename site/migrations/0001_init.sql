-- Harness SPI Hybrid Community & Federated Registry Schema (Cloudflare D1 + FTS5 BM25)

CREATE TABLE IF NOT EXISTS catalog_items (
  chunk_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  item_id TEXT NOT NULL,
  namespace TEXT NOT NULL DEFAULT 'core',
  owner TEXT,
  revision TEXT NOT NULL DEFAULT '1.0.0',
  status TEXT NOT NULL DEFAULT 'stable',
  trust TEXT NOT NULL DEFAULT 'official',
  cardinality TEXT,
  fail_mode TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  url_path TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  estimated_tokens INTEGER NOT NULL DEFAULT 100,
  transports_json TEXT NOT NULL DEFAULT '[]',
  languages_json TEXT NOT NULL DEFAULT '[]',
  features_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]',
  synonyms_json TEXT NOT NULL DEFAULT '[]',
  search_text TEXT NOT NULL,
  source_domain TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_kind ON catalog_items(kind);
CREATE INDEX IF NOT EXISTS idx_catalog_item ON catalog_items(kind, item_id);
CREATE INDEX IF NOT EXISTS idx_catalog_trust ON catalog_items(trust);
CREATE INDEX IF NOT EXISTS idx_catalog_source_domain ON catalog_items(source_domain);

-- SQLite FTS5 BM25 lexical search index paired with Vectorize v2 via Reciprocal Rank Fusion (RRF)
CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
  chunk_id UNINDEXED,
  item_id,
  title,
  summary,
  search_text,
  tokenize='porter unicode61'
);

-- Immutable SemVer contract revision archive backed by R2 blobs
CREATE TABLE IF NOT EXISTS contract_revisions (
  contract_id TEXT NOT NULL,
  version TEXT NOT NULL,
  r2_contract_key TEXT NOT NULL,
  r2_tck_key TEXT,
  contract_sha256 TEXT NOT NULL,
  tck_sha256 TEXT,
  publisher TEXT NOT NULL,
  trust TEXT NOT NULL DEFAULT 'community',
  status TEXT NOT NULL DEFAULT 'stable',
  published_at TEXT NOT NULL,
  PRIMARY KEY (contract_id, version)
);

CREATE INDEX IF NOT EXISTS idx_revisions_contract ON contract_revisions(contract_id, published_at DESC);

-- Verified federated external /.well-known/harness-spi.json domains synced via Cron
CREATE TABLE IF NOT EXISTS federated_domains (
  domain TEXT PRIMARY KEY,
  well_known_url TEXT NOT NULL,
  registry_id TEXT,
  catalog_version TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  contract_count INTEGER NOT NULL DEFAULT 0,
  last_etag TEXT,
  last_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL
);

-- Authenticated external publishers (SHA-256 hashed tokens only — zero plaintext storage)
CREATE TABLE IF NOT EXISTS publishers (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  token_sha256 TEXT NOT NULL UNIQUE,
  allowed_prefixes_json TEXT NOT NULL DEFAULT '[]',
  trust TEXT NOT NULL DEFAULT 'community',
  created_at TEXT NOT NULL
);

-- Live What's New changelog feed (/v0.1/feed.json)
CREATE TABLE IF NOT EXISTS changelog_events (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  contract_id TEXT,
  version TEXT,
  trust TEXT,
  summary TEXT NOT NULL,
  actor TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_changelog_time ON changelog_events(created_at DESC);
