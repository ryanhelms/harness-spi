import type { D1DatabaseLike, WorkerEnv } from './worker-types';

const ECOSYSTEM_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS publisher_tokens (
    id TEXT PRIMARY KEY,
    publisher_id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT 'default',
    token_sha256 TEXT NOT NULL UNIQUE,
    scopes_json TEXT NOT NULL DEFAULT '["publish"]',
    expires_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_publisher_tokens_publisher ON publisher_tokens(publisher_id)',
  `CREATE TABLE IF NOT EXISTS publisher_challenges (
    id TEXT PRIMARY KEY,
    publisher_id TEXT NOT NULL,
    challenge_type TEXT NOT NULL,
    target TEXT NOT NULL,
    challenge_token TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    expires_at TEXT NOT NULL,
    verified_at TEXT,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_publisher_challenges_target ON publisher_challenges(target)',
  `CREATE TABLE IF NOT EXISTS provider_attestations (
    id TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL,
    contract_id TEXT NOT NULL,
    contract_version TEXT NOT NULL,
    plugin_name TEXT NOT NULL,
    plugin_version TEXT NOT NULL,
    repository_url TEXT,
    marketplace TEXT,
    tck_passed INTEGER NOT NULL DEFAULT 0,
    tck_checks_passed INTEGER NOT NULL DEFAULT 0,
    tck_checks_total INTEGER NOT NULL DEFAULT 0,
    tck_sha256 TEXT,
    publisher_handle TEXT,
    trust TEXT NOT NULL DEFAULT 'community',
    summary TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(provider_id, contract_id, contract_version, plugin_version)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_provider_attestations_contract ON provider_attestations(contract_id)',
  'CREATE INDEX IF NOT EXISTS idx_provider_attestations_provider ON provider_attestations(provider_id)',
  `CREATE TABLE IF NOT EXISTS contract_deprecations (
    contract_id TEXT PRIMARY KEY,
    reason TEXT NOT NULL,
    replacement_id TEXT,
    actor TEXT NOT NULL,
    deprecated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS yanked_revisions (
    contract_id TEXT NOT NULL,
    version TEXT NOT NULL,
    reason TEXT NOT NULL,
    actor TEXT NOT NULL,
    yanked_at TEXT NOT NULL,
    PRIMARY KEY (contract_id, version)
  )`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    rate_key TEXT PRIMARY KEY,
    window_start INTEGER NOT NULL,
    req_count INTEGER NOT NULL DEFAULT 1
  )`,
];

let schemaInitPromise: Promise<void> | null = null;
let schemaDbRef: D1DatabaseLike | null = null;

/**
 * Idempotently bootstraps 0002_registry_ecosystem tables & indexes via the Worker's native D1 binding.
 * Memoized per isolate + DB instance; resets automatically if initialization fails so transient errors recover.
 */
export async function ensureEcosystemSchema(env: WorkerEnv): Promise<void> {
  if (schemaInitPromise && schemaDbRef === env.DB) {
    return schemaInitPromise;
  }
  schemaDbRef = env.DB;
  schemaInitPromise = (async (): Promise<void> => {
    const stmts = ECOSYSTEM_DDL_STATEMENTS.map((sql) => env.DB.prepare(sql));
    await env.DB.batch(stmts);
  })().catch((err: unknown) => {
    schemaInitPromise = null;
    schemaDbRef = null;
    throw err;
  });
  return schemaInitPromise;
}
