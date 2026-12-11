import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  handleFederationRoute,
  MAX_FEDERATED_CONTRACTS,
  MAX_REVISIONS_PER_CONTRACT,
  syncFederatedDomain,
  type FederationAuthResult,
  type FederationBucket,
  type FederationCatalogUpsertInput,
  type FederationCatalogUpsertResult,
  type FederationDatabase,
  type FederationDeps,
  type FederationDomainRecord,
  type FederationEnv,
  type FederationNamespaceInfo,
  type FederationPreparedStatement,
  type FederationRateLimitResult,
  type FederationVectorIndex,
  type JsonObject,
} from '../worker/federation';
import { safeFetchText, validatePublicHttpsUrl } from '../worker/ssrf';

const CONTRACT_ID_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}@(?:[1-9][0-9]*|0\.(?:0|[1-9][0-9]*))$/;

async function sha256Hex(input: string): Promise<string> {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function contractSlug(id: string): string {
  return id.replace(/\//g, '__');
}

function classifyNamespace(id: string): FederationNamespaceInfo {
  const at = id.lastIndexOf('@');
  const epoch = id.slice(at + 1);
  const preReleaseChannel = epoch.startsWith('0.');
  const major = preReleaseChannel ? 0 : Number(epoch);
  const minor = preReleaseChannel ? Number(epoch.slice(2)) : null;
  const stem = id.slice(0, at);
  const slash = stem.indexOf('/');
  if (slash === -1) {
    return { tier: 'core', owner: null, name: stem, epoch, major, minor, preReleaseChannel };
  }
  const prefix = stem.slice(0, slash);
  const name = stem.slice(slash + 1);
  return {
    tier: prefix.startsWith('@') ? 'org' : 'domain',
    owner: prefix,
    name,
    epoch,
    major,
    minor,
    preReleaseChannel,
  };
}

interface MockCatalogRow {
  chunk_id: string;
  kind: string;
  item_id: string;
  namespace: string;
  owner: string | null;
  revision: string;
  status: string;
  trust: string;
  r2_key: string;
  source_domain: string | null;
}

interface MockRevisionRow {
  contract_id: string;
  version: string;
  r2_contract_key: string;
  r2_tck_key: string | null;
  contract_sha256: string;
  tck_sha256: string | null;
  publisher: string;
  trust: string;
  status: string;
  published_at: string;
}

interface MockProviderRow {
  id: string;
  provider_id: string;
  contract_id: string;
  contract_version: string;
  plugin_name: string;
  plugin_version: string;
  repository_url: string | null;
  marketplace: string | null;
  tck_passed: number;
  tck_checks_passed: number;
  tck_checks_total: number;
  tck_sha256: string | null;
  publisher_handle: string;
  trust: string;
  summary: string;
  created_at: string;
  updated_at: string;
}

interface MockChangelogRow {
  id: string;
  event_type: string;
  summary: string;
  actor: string | null;
}

interface MockState {
  federatedDomains: Map<string, FederationDomainRecord>;
  catalogItems: Map<string, MockCatalogRow>;
  catalogFts: Set<string>;
  contractRevisions: Map<string, MockRevisionRow>;
  providerAttestations: Map<string, MockProviderRow>;
  changelogEvents: MockChangelogRow[];
  r2Objects: Map<string, string>;
  deletedVectorBatches: string[][];
}

function createMockState(): MockState {
  return {
    federatedDomains: new Map<string, FederationDomainRecord>(),
    catalogItems: new Map<string, MockCatalogRow>(),
    catalogFts: new Set<string>(),
    contractRevisions: new Map<string, MockRevisionRow>(),
    providerAttestations: new Map<string, MockProviderRow>(),
    changelogEvents: [],
    r2Objects: new Map<string, string>(),
    deletedVectorBatches: [],
  };
}

function createMockEnv(state: MockState): FederationEnv {
  const db: FederationDatabase = {
    prepare(query: string): FederationPreparedStatement {
      let args: unknown[] = [];
      const stmt: FederationPreparedStatement = {
        bind(...values: unknown[]): FederationPreparedStatement {
          args = values;
          return stmt;
        },
        async first<T = JsonObject>(): Promise<T | null> {
          if (query.includes('FROM federated_domains WHERE domain = ?')) {
            const domain = String(args[0]);
            return (state.federatedDomains.get(domain) as T | undefined) ?? null;
          }
          if (query.includes('SELECT chunk_id FROM catalog_items WHERE chunk_id = ?')) {
            const row = state.catalogItems.get(String(args[0]));
            return row ? ({ chunk_id: row.chunk_id } as T) : null;
          }
          if (query.includes('SELECT r2_key, revision FROM catalog_items WHERE chunk_id = ?')) {
            const row = state.catalogItems.get(String(args[0]));
            return row ? ({ r2_key: row.r2_key, revision: row.revision } as T) : null;
          }
          return null;
        },
        async all<T = JsonObject>(): Promise<{ readonly results?: readonly T[] }> {
          if (query.includes('FROM federated_domains ORDER BY domain ASC')) {
            const list = [...state.federatedDomains.values()].sort((a, b) => a.domain.localeCompare(b.domain));
            return { results: list as unknown as T[] };
          }
          if (query.includes('SELECT chunk_id FROM catalog_items WHERE source_domain = ?')) {
            const domain = String(args[0]);
            const rows = [...state.catalogItems.values()]
              .filter((r) => r.source_domain === domain)
              .map((r) => ({ chunk_id: r.chunk_id }));
            return { results: rows as unknown as T[] };
          }
          if (query.includes('SELECT chunk_id, r2_key FROM catalog_items WHERE source_domain = ?')) {
            const domain = String(args[0]);
            const rows = [...state.catalogItems.values()]
              .filter((r) => r.source_domain === domain)
              .map((r) => ({ chunk_id: r.chunk_id, r2_key: r.r2_key }));
            return { results: rows as unknown as T[] };
          }
          if (query.includes('SELECT r2_contract_key, r2_tck_key FROM contract_revisions WHERE contract_id LIKE ?')) {
            const prefix = String(args[0]).replace(/%$/, '');
            const rows = [...state.contractRevisions.values()]
              .filter((r) => r.contract_id.startsWith(prefix))
              .map((r) => ({ r2_contract_key: r.r2_contract_key, r2_tck_key: r.r2_tck_key }));
            return { results: rows as unknown as T[] };
          }
          return { results: [] };
        },
        async run(): Promise<unknown> {
          if (query.startsWith('INSERT INTO federated_domains')) {
            const domain = String(args[0]);
            const wellKnownUrl = String(args[1]);
            const createdAt = String(args[2]);
            const existing = state.federatedDomains.get(domain);
            state.federatedDomains.set(domain, {
              domain,
              well_known_url: wellKnownUrl,
              registry_id: existing?.registry_id ?? null,
              catalog_version: existing?.catalog_version ?? null,
              verified: existing?.verified ?? 0,
              status: 'active',
              contract_count: existing?.contract_count ?? 0,
              last_etag: existing?.last_etag ?? null,
              last_synced_at: existing?.last_synced_at ?? null,
              last_error: existing?.last_error ?? null,
              created_at: existing?.created_at ?? createdAt,
            });
            return { success: true };
          }
          if (query.includes('UPDATE federated_domains SET last_synced_at = ?, last_error = NULL WHERE domain = ?')) {
            const syncedAt = String(args[0]);
            const domain = String(args[1]);
            const cur = state.federatedDomains.get(domain);
            if (cur) {
              state.federatedDomains.set(domain, { ...cur, last_synced_at: syncedAt, last_error: null });
            }
            return { success: true };
          }
          if (query.includes('SET registry_id = ?, catalog_version = ?')) {
            const registryId = args[0] as string | null;
            const catalogVersion = args[1] as string | null;
            const count = Number(args[2]);
            const etag = args[3] as string | null;
            const syncedAt = String(args[4]);
            const lastError = args[5] as string | null;
            const domain = String(args[6]);
            const cur = state.federatedDomains.get(domain);
            if (cur) {
              state.federatedDomains.set(domain, {
                ...cur,
                registry_id: registryId,
                catalog_version: catalogVersion,
                verified: 1,
                status: 'active',
                contract_count: count,
                last_etag: etag,
                last_synced_at: syncedAt,
                last_error: lastError,
              });
            }
            return { success: true };
          }
          if (query.includes('UPDATE federated_domains SET last_error = ?, last_synced_at = ? WHERE domain = ?')) {
            const lastError = String(args[0]);
            const syncedAt = String(args[1]);
            const domain = String(args[2]);
            const cur = state.federatedDomains.get(domain);
            if (cur) {
              state.federatedDomains.set(domain, { ...cur, last_error: lastError, last_synced_at: syncedAt });
            }
            return { success: true };
          }
          if (query.startsWith('INSERT INTO contract_revisions')) {
            const contractId = String(args[0]);
            const version = String(args[1]);
            const key = `${contractId}::${version}`;
            const prev = state.contractRevisions.get(key);
            const nextTckKey = (args[3] as string | null) ?? prev?.r2_tck_key ?? null;
            const nextTckSha = (args[5] as string | null) ?? prev?.tck_sha256 ?? null;
            state.contractRevisions.set(key, {
              contract_id: contractId,
              version,
              r2_contract_key: String(args[2]),
              r2_tck_key: nextTckKey,
              contract_sha256: String(args[4]),
              tck_sha256: nextTckSha,
              publisher: String(args[6]),
              trust: String(args[7]),
              status: String(args[8]),
              published_at: String(args[9]),
            });
            return { success: true };
          }
          if (query.startsWith('INSERT INTO provider_attestations')) {
            const providerId = String(args[1]);
            const contractId = String(args[2]);
            const contractVersion = String(args[3]);
            const pluginVersion = String(args[5]);
            const uniqKey = `${providerId}::${contractId}::${contractVersion}::${pluginVersion}`;
            state.providerAttestations.set(uniqKey, {
              id: String(args[0]),
              provider_id: providerId,
              contract_id: contractId,
              contract_version: contractVersion,
              plugin_name: String(args[4]),
              plugin_version: pluginVersion,
              repository_url: args[6] as string | null,
              marketplace: args[7] as string | null,
              tck_passed: Number(args[8]),
              tck_checks_passed: Number(args[9]),
              tck_checks_total: Number(args[10]),
              tck_sha256: args[11] as string | null,
              publisher_handle: String(args[12]),
              trust: String(args[13]),
              summary: String(args[14]),
              created_at: String(args[15]),
              updated_at: String(args[16]),
            });
            return { success: true };
          }
          if (query.startsWith('DELETE FROM catalog_items WHERE chunk_id = ?')) {
            state.catalogItems.delete(String(args[0]));
            return { success: true };
          }
          if (query.startsWith('DELETE FROM catalog_fts WHERE chunk_id = ?')) {
            state.catalogFts.delete(String(args[0]));
            return { success: true };
          }
          if (query.startsWith('DELETE FROM catalog_items WHERE source_domain = ?')) {
            const domain = String(args[0]);
            for (const [k, v] of state.catalogItems.entries()) {
              if (v.source_domain === domain) state.catalogItems.delete(k);
            }
            return { success: true };
          }
          if (query.startsWith('DELETE FROM contract_revisions WHERE contract_id LIKE ?')) {
            const prefix = String(args[0]).replace(/%$/, '');
            for (const [k, v] of state.contractRevisions.entries()) {
              if (v.contract_id.startsWith(prefix)) state.contractRevisions.delete(k);
            }
            return { success: true };
          }
          if (query.startsWith('DELETE FROM provider_attestations WHERE contract_id LIKE ?')) {
            const prefix = String(args[0]).replace(/%$/, '');
            for (const [k, v] of state.providerAttestations.entries()) {
              if (v.contract_id.startsWith(prefix)) state.providerAttestations.delete(k);
            }
            return { success: true };
          }
          if (query.startsWith('DELETE FROM federated_domains WHERE domain = ?')) {
            state.federatedDomains.delete(String(args[0]));
            return { success: true };
          }
          if (query.startsWith('INSERT INTO changelog_events')) {
            state.changelogEvents.push({
              id: String(args[0]),
              event_type: String(args[1]),
              summary: String(args[5]),
              actor: args[6] as string | null,
            });
            return { success: true };
          }
          return { success: true };
        },
      };
      return stmt;
    },
  };

  const artifacts: FederationBucket = {
    async get(key: string) {
      const text = state.r2Objects.get(key);
      if (text === undefined) return null;
      return {
        async text(): Promise<string> {
          return text;
        },
      };
    },
    async put(key: string, value: string): Promise<unknown> {
      state.r2Objects.set(key, value);
      return { key };
    },
    async delete(keys: string | string[]): Promise<void> {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) state.r2Objects.delete(k);
    },
  };

  const vectors: FederationVectorIndex = {
    async deleteByIds(ids: string[]): Promise<unknown> {
      state.deletedVectorBatches.push([...ids]);
      return { count: ids.length };
    },
  };

  return { DB: db, ARTIFACTS: artifacts, VECTORS: vectors, REGISTRY_ADMIN_TOKEN: 'admin-secret' };
}

function simpleBreakingCheck(oldC: JsonObject, newC: JsonObject): string[] {
  const breaking: string[] = [];
  if (oldC.cardinality !== newC.cardinality) {
    breaking.push(`Cardinality changed (${String(oldC.cardinality)} -> ${String(newC.cardinality)})`);
  }
  const oldOps = (oldC.operations || {}) as Record<string, JsonObject>;
  const newOps = (newC.operations || {}) as Record<string, JsonObject>;
  for (const op of Object.keys(oldOps)) {
    if (!newOps[op]) breaking.push(`Removed operation "${op}"`);
  }
  return breaking;
}

function createDeps(
  state: MockState,
  routes: Map<string, (headers?: Record<string, string>) => { status: number; body: string; headers?: Record<string, string> }>,
  overrides: Partial<FederationDeps<FederationEnv>> = {},
): FederationDeps<FederationEnv> {
  const rateCounts = new Map<string, number>();

  return {
    safeFetch: (rawUrl, opts) =>
      safeFetchText(rawUrl, {
        ...opts,
        fetchFn: async (input, init) => {
          const target = typeof input === 'string' ? input : input.toString();
          const handler = routes.get(target);
          if (!handler) {
            return new Response('Not Found', { status: 404 });
          }
          const reqHeaders = (init?.headers || {}) as Record<string, string>;
          const res = handler(reqHeaders);
          return new Response(res.status === 304 ? null : res.body, {
            status: res.status,
            headers: res.headers ?? { 'content-type': 'application/json' },
          });
        },
      }),
    upsertCatalogItem: async (_env: FederationEnv, item: FederationCatalogUpsertInput): Promise<FederationCatalogUpsertResult> => {
      state.r2Objects.set(item.r2Key, item.rawContent);
      state.catalogItems.set(item.chunkId, {
        chunk_id: item.chunkId,
        kind: item.kind,
        item_id: item.itemId,
        namespace: item.namespace ?? 'domain',
        owner: item.owner ?? null,
        revision: item.revision ?? '1.0.0',
        status: item.status ?? 'stable',
        trust: item.trust ?? 'verified',
        r2_key: item.r2Key,
        source_domain: item.sourceDomain ?? null,
      });
      state.catalogFts.add(item.chunkId);
      return { sha256: await sha256Hex(item.rawContent), vectorized: true };
    },
    lintContract: (contract: JsonObject): { ok: boolean; errors: string[] } => {
      if (!contract.name || !contract.operations) {
        return { ok: false, errors: ['Missing name or operations'] };
      }
      return { ok: true, errors: [] };
    },
    checkBreakingChanges: simpleBreakingCheck,
    checkRateLimit: async (_env: FederationEnv, rateKey: string, maxRequests: number): Promise<FederationRateLimitResult> => {
      const next = (rateCounts.get(rateKey) ?? 0) + 1;
      rateCounts.set(rateKey, next);
      return { allowed: next <= maxRequests, remaining: Math.max(0, maxRequests - next) };
    },
    authenticatePublisher: async (request: Request): Promise<FederationAuthResult> => {
      const auth = request.headers.get('authorization') || '';
      if (auth === 'Bearer admin-secret') {
        return { ok: true, isAdmin: true, handle: 'admin', allowedPrefixes: ['*'], trust: 'official' };
      }
      if (auth === 'Bearer fed-owner-token') {
        return { ok: true, isAdmin: false, handle: 'fed-owner', allowedPrefixes: ['fed.example.com/'], trust: 'verified' };
      }
      if (auth === 'Bearer other-owner-token') {
        return { ok: true, isAdmin: false, handle: 'other-owner', allowedPrefixes: ['other.example.com/'], trust: 'verified' };
      }
      return { ok: false, error: 'Unauthorized' };
    },
    sha256Hex,
    classifyNamespace,
    contractSlug,
    CONTRACT_ID_RE,
    ...overrides,
  };
}

describe('SSRF protection (ssrf.ts)', () => {
  it('allows valid public HTTPS URLs on port 443 and public IPv6', () => {
    expect(validatePublicHttpsUrl('https://fed.example.com/.well-known/harness-spi.json').ok).toBe(true);
    expect(validatePublicHttpsUrl('https://fed.example.com:443/v0.1/contracts/index.json').ok).toBe(true);
    expect(validatePublicHttpsUrl('https://[2606:4700:4700::1111]/.well-known/harness-spi.json').ok).toBe(true);
    expect(validatePublicHttpsUrl('https://100.63.255.254/.well-known/harness-spi.json').ok).toBe(true);
    expect(validatePublicHttpsUrl('https://172.32.0.1/.well-known/harness-spi.json').ok).toBe(true);
  });

  it('rejects non-https, credentials, non-443 ports, and local hostnames', () => {
    const blocked = [
      '',
      'not-a-url',
      'http://fed.example.com/.well-known/harness-spi.json',
      'ftp://fed.example.com/file',
      'https://user:pass@fed.example.com/.well-known/harness-spi.json',
      'https://user@fed.example.com/.well-known/harness-spi.json',
      'https://fed.example.com:8443/.well-known/harness-spi.json',
      'https://fed.example.com:80/.well-known/harness-spi.json',
      'https://localhost/.well-known/harness-spi.json',
      'https://localhost./.well-known/harness-spi.json',
      'https://sub.localhost/.well-known/harness-spi.json',
      'https://printer.local/.well-known/harness-spi.json',
      'https://metadata.internal/.well-known/harness-spi.json',
    ];
    for (const url of blocked) {
      expect(validatePublicHttpsUrl(url).ok, `Expected blocked: ${url}`).toBe(false);
    }
  });

  it('rejects all private/loopback/link-local/CGNAT/reserved IPv4 addresses', () => {
    const blockedV4 = [
      'https://0.0.0.0/',
      'https://0.10.20.30/',
      'https://10.0.0.1/',
      'https://100.64.0.1/',
      'https://100.127.255.254/',
      'https://127.0.0.1/',
      'https://127.1.2.3/',
      'https://169.254.169.254/latest/meta-data/',
      'https://172.16.0.1/',
      'https://172.31.255.254/',
      'https://192.168.1.1/',
      'https://224.0.0.1/',
      'https://255.255.255.255/',
    ];
    for (const url of blockedV4) {
      expect(validatePublicHttpsUrl(url).ok, `Expected IPv4 blocked: ${url}`).toBe(false);
    }
  });

  it('rejects loopback, ULA, link-local, and IPv4-mapped IPv6 addresses', () => {
    const blockedV6 = [
      'https://[::1]/',
      'https://[::]/',
      'https://[fc00::1]/',
      'https://[fd12:3456:789a::1]/',
      'https://[fe80::1]/',
      'https://[::ffff:127.0.0.1]/',
      'https://[::ffff:10.0.0.1]/',
      'https://[::ffff:169.254.169.254]/',
      'https://[::ffff:8.8.8.8]/',
    ];
    for (const url of blockedV6) {
      expect(validatePublicHttpsUrl(url).ok, `Expected IPv6 blocked: ${url}`).toBe(false);
    }
  });

  it('blocks SSRF redirects, enforces maxRedirects=2, and caps body size', async () => {
    const fetchedUrls: string[] = [];
    const ssrfRedirect = await safeFetchText('https://fed.example.com/start', {
      fetchFn: async (input) => {
        fetchedUrls.push(String(input));
        return new Response(null, {
          status: 302,
          headers: { location: 'https://169.254.169.254/latest/meta-data/' },
        });
      },
    });
    expect(ssrfRedirect.ok).toBe(false);
    expect(ssrfRedirect.error).toContain('Blocked redirect target');
    expect(fetchedUrls).toEqual(['https://fed.example.com/start']);

    // Max redirects (default 2): 2 hops succeed, 3rd hop fails
    let hop = 0;
    const tooMany = await safeFetchText('https://fed.example.com/r0', {
      fetchFn: async () => {
        hop += 1;
        return new Response(null, {
          status: 302,
          headers: { location: `https://fed.example.com/r${hop}` },
        });
      },
    });
    expect(tooMany.ok).toBe(false);
    expect(tooMany.error).toContain('Exceeded maximum redirects');
    expect(hop).toBe(3);

    // 2 valid redirects succeed
    let okHop = 0;
    const okRedirect = await safeFetchText('https://fed.example.com/hop0', {
      fetchFn: async () => {
        okHop += 1;
        if (okHop <= 2) {
          return new Response(null, {
            status: 302,
            headers: { location: `https://fed.example.com/hop${okHop}` },
          });
        }
        return new Response('{"ok":true}', { status: 200 });
      },
    });
    expect(okRedirect.ok).toBe(true);
    expect(okRedirect.text).toBe('{"ok":true}');

    // maxBytes enforcement
    const oversized = await safeFetchText('https://fed.example.com/big', {
      maxBytes: 16,
      fetchFn: async () => new Response('0123456789abcdef0123', { status: 200 }),
    });
    expect(oversized.ok).toBe(false);
    expect(oversized.error).toContain('maxBytes');
  });
});

describe('Federated domain sync & routes (federation.ts)', () => {
  it('syncs domain contracts, integrity SHA-256, versions.json, tck.json, providers, 304 ETag, and rejects cross-domain claims', async () => {
    const state = createMockState();
    const widgetSlug = 'fed.example.com__widget@1';

    const widgetV100 = JSON.stringify({
      id: 'fed.example.com/widget@1',
      name: 'Widget Service',
      version: '1.0.0',
      status: 'stable',
      cardinality: 'singleton',
      failMode: 'fail-open',
      summary: 'Domain widget service contract',
      supportedTransports: ['exec'],
      tags: ['widget'],
      operations: { ping: { required: true } },
    });
    const widgetV110 = JSON.stringify({
      id: 'fed.example.com/widget@1',
      name: 'Widget Service',
      version: '1.1.0',
      status: 'stable',
      cardinality: 'singleton',
      failMode: 'fail-open',
      summary: 'Domain widget service contract',
      supportedTransports: ['exec', 'http'],
      tags: ['widget'],
      operations: { ping: { required: true }, info: { required: false } },
    });
    const widgetTck110 = JSON.stringify({
      contract: 'fed.example.com/widget@1',
      version: '1.1.0',
      summary: 'Widget TCK 1.1.0',
      checks: [{ id: 'ping', op: 'ping' }],
    });
    const tamperedContract = JSON.stringify({
      id: 'fed.example.com/tampered@1',
      name: 'Tampered',
      version: '1.0.0',
      operations: { ping: { required: true } },
    });

    const integrityJson = JSON.stringify({
      files: {
        [`/v0.1/contracts/${widgetSlug}.json`]: await sha256Hex(widgetV110),
        [`/v0.1/contracts/${widgetSlug}/1.1.0/contract.json`]: await sha256Hex(widgetV110),
        [`/v0.1/contracts/${widgetSlug}/1.0.0/contract.json`]: await sha256Hex(widgetV100),
        [`/v0.1/contracts/${widgetSlug}/1.1.0/tck.json`]: await sha256Hex(widgetTck110),
        '/v0.1/contracts/fed.example.com__tampered@1.json': '0'.repeat(64),
      },
    });

    const versionsJson = JSON.stringify({
      contract: 'fed.example.com/widget@1',
      latest: '1.1.0',
      versions: [
        {
          version: '1.1.0',
          status: 'stable',
          contractUrl: `/v0.1/contracts/${widgetSlug}/1.1.0/contract.json`,
          contractSha256: await sha256Hex(widgetV110),
          tckUrl: `/v0.1/contracts/${widgetSlug}/1.1.0/tck.json`,
          tckSha256: await sha256Hex(widgetTck110),
        },
        {
          version: '1.0.0',
          status: 'stable',
          contractUrl: `/v0.1/contracts/${widgetSlug}/1.0.0/contract.json`,
          contractSha256: await sha256Hex(widgetV100),
        },
      ],
    });

    const providersJson = JSON.stringify({
      spiVersion: '0.2',
      count: 2,
      items: [
        {
          id: 'prov-1',
          providerId: 'acme-widget-provider',
          contractId: 'fed.example.com/widget@1',
          contractVersion: '1.1.0',
          pluginName: 'acme-widget',
          pluginVersion: '0.4.0',
          tckPassed: true,
          tckChecksPassed: 1,
          tckChecksTotal: 1,
          tckSha256: await sha256Hex(widgetTck110),
          summary: 'Verified widget provider',
        },
        {
          id: 'prov-evil',
          providerId: 'spoofed-provider',
          contractId: 'other.org/hijack@1',
          contractVersion: '1.0.0',
          pluginName: 'hijack',
          pluginVersion: '1.0.0',
          tckPassed: true,
          tckChecksPassed: 1,
          tckChecksTotal: 1,
          summary: 'Should be rejected for cross-domain contract',
        },
      ],
    });

    const wellKnownJson = JSON.stringify({
      spiVersion: '0.2',
      registryId: 'fed-example',
      catalogVersion: '0.5.0',
      baseUrl: 'https://fed.example.com',
      integrity: { algorithm: 'sha256', manifestUrl: '/v0.1/integrity.json' },
      endpoints: {
        contracts: '/v0.1/contracts/index.json',
        providers: '/v0.1/providers/index.json',
      },
    });

    const routes = new Map<
      string,
      (headers?: Record<string, string>) => { status: number; body: string; headers?: Record<string, string> }
    >([
      [
        'https://fed.example.com/.well-known/harness-spi.json',
        (headers) => {
          if (headers?.['if-none-match'] === '"etag-v1"') {
            return { status: 304, body: '' };
          }
          return { status: 200, body: wellKnownJson, headers: { etag: '"etag-v1"' } };
        },
      ],
      ['https://fed.example.com/v0.1/integrity.json', () => ({ status: 200, body: integrityJson })],
      [
        'https://fed.example.com/v0.1/contracts/index.json',
        () => ({
          status: 200,
          body: JSON.stringify({
            items: [
              { id: 'fed.example.com/widget@1', url: `/v0.1/contracts/${widgetSlug}.json` },
              { id: 'other.org/evil@1', url: '/v0.1/contracts/other.org__evil@1.json' },
              { id: 'fed.example.com/tampered@1', url: '/v0.1/contracts/fed.example.com__tampered@1.json' },
            ],
          }),
        }),
      ],
      [`https://fed.example.com/v0.1/contracts/${widgetSlug}.json`, () => ({ status: 200, body: widgetV110 })],
      [`https://fed.example.com/v0.1/contracts/${widgetSlug}/versions.json`, () => ({ status: 200, body: versionsJson })],
      [`https://fed.example.com/v0.1/contracts/${widgetSlug}/1.1.0/contract.json`, () => ({ status: 200, body: widgetV110 })],
      [`https://fed.example.com/v0.1/contracts/${widgetSlug}/1.0.0/contract.json`, () => ({ status: 200, body: widgetV100 })],
      [`https://fed.example.com/v0.1/contracts/${widgetSlug}/1.1.0/tck.json`, () => ({ status: 200, body: widgetTck110 })],
      ['https://fed.example.com/v0.1/contracts/fed.example.com__tampered@1.json', () => ({ status: 200, body: tamperedContract })],
      ['https://fed.example.com/v0.1/providers/index.json', () => ({ status: 200, body: providersJson })],
    ]);

    const env = createMockEnv(state);
    const deps = createDeps(state, routes);

    // POST /api/v0.1/federate registers and triggers immediate sync
    const postRes = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.5' },
        body: JSON.stringify({ wellKnownUrl: 'https://fed.example.com/.well-known/harness-spi.json' }),
      }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate'),
      deps,
    );
    expect(postRes?.status).toBe(200);
    const postJson = (await postRes?.json()) as {
      ok: boolean;
      contracts: number;
      skipped: number;
      revisionsSynced: number;
      providersSynced: number;
      warnings: string[];
    };
    expect(postJson.ok).toBe(true);
    expect(postJson.contracts).toBe(1);
    expect(postJson.skipped).toBe(2); // cross-domain + tampered SHA-256
    expect(postJson.revisionsSynced).toBe(2);
    expect(postJson.providersSynced).toBe(1);

    // Verify R2 archival, contract_revisions, catalog_items (contract + tck), and provider_attestations
    expect(state.r2Objects.has(`federated/fed.example.com/${widgetSlug}/1.1.0/contract.json`)).toBe(true);
    expect(state.r2Objects.has(`federated/fed.example.com/${widgetSlug}/1.0.0/contract.json`)).toBe(true);
    expect(state.r2Objects.has(`federated/fed.example.com/${widgetSlug}/1.1.0/tck.json`)).toBe(true);
    expect(state.contractRevisions.size).toBe(2);
    expect(state.catalogItems.has('contract:fed.example.com/widget@1')).toBe(true);
    expect(state.catalogItems.has('tck:fed.example.com/widget@1')).toBe(true);
    expect(state.catalogItems.has('contract:other.org/evil@1')).toBe(false);
    expect(state.providerAttestations.size).toBe(1);

    // Subsequent sync hits 304 Not Modified via If-None-Match
    const domainRow = state.federatedDomains.get('fed.example.com')!;
    expect(domainRow.last_etag).toBe('"etag-v1"');
    const res304 = await syncFederatedDomain(env, domainRow, deps);
    expect(res304.ok).toBe(true);
    expect(res304.notModified).toBe(true);
    expect(res304.contracts).toBe(1);
  });

  it('rejects breaking updates cleanly while preserving cached contracts, and prunes removed contracts + vectors', async () => {
    const state = createMockState();
    const widgetSlug = 'fed.example.com__widget@1';
    const legacySlug = 'fed.example.com__legacy@1';

    let widgetJson = JSON.stringify({
      id: 'fed.example.com/widget@1',
      name: 'Widget',
      version: '1.0.0',
      cardinality: 'singleton',
      operations: { ping: { required: true }, status: { required: false } },
    });
    const legacyJson = JSON.stringify({
      id: 'fed.example.com/legacy@1',
      name: 'Legacy',
      version: '1.0.0',
      cardinality: 'singleton',
      operations: { run: { required: true } },
    });
    const legacyTck = JSON.stringify({
      contract: 'fed.example.com/legacy@1',
      version: '1.0.0',
      summary: 'Legacy TCK',
      checks: [{ id: 'run', op: 'run' }],
    });

    let indexItems = [
      { id: 'fed.example.com/widget@1', url: `/v0.1/contracts/${widgetSlug}.json` },
      { id: 'fed.example.com/legacy@1', url: `/v0.1/contracts/${legacySlug}.json` },
    ];

    const routes = new Map<
      string,
      () => { status: number; body: string; headers?: Record<string, string> }
    >([
      [
        'https://fed.example.com/.well-known/harness-spi.json',
        () => ({
          status: 200,
          body: JSON.stringify({
            spiVersion: '0.2',
            baseUrl: 'https://fed.example.com',
            endpoints: { contracts: '/v0.1/contracts/index.json' },
          }),
        }),
      ],
      ['https://fed.example.com/v0.1/contracts/index.json', () => ({ status: 200, body: JSON.stringify({ items: indexItems }) })],
      [`https://fed.example.com/v0.1/contracts/${widgetSlug}.json`, () => ({ status: 200, body: widgetJson })],
      [`https://fed.example.com/v0.1/contracts/${legacySlug}.json`, () => ({ status: 200, body: legacyJson })],
      [`https://fed.example.com/v0.1/tck/${legacySlug}.tck.json`, () => ({ status: 200, body: legacyTck })],
    ]);

    const env = createMockEnv(state);
    const deps = createDeps(state, routes);

    const domainRow: FederationDomainRecord = {
      domain: 'fed.example.com',
      well_known_url: 'https://fed.example.com/.well-known/harness-spi.json',
      registry_id: null,
      catalog_version: null,
      verified: 0,
      status: 'active',
      contract_count: 0,
      last_etag: null,
      last_synced_at: null,
      last_error: null,
      created_at: new Date().toISOString(),
    };
    state.federatedDomains.set(domainRow.domain, domainRow);

    const first = await syncFederatedDomain(env, domainRow, deps);
    expect(first.ok).toBe(true);
    expect(first.contracts).toBe(2);
    expect(state.catalogItems.has('contract:fed.example.com/widget@1')).toBe(true);
    expect(state.catalogItems.has('contract:fed.example.com/legacy@1')).toBe(true);
    expect(state.catalogItems.has('tck:fed.example.com/legacy@1')).toBe(true);

    // Mutate remote: breaking change on widget@1 (removed "status" op) + remove legacy@1 from index
    widgetJson = JSON.stringify({
      id: 'fed.example.com/widget@1',
      name: 'Widget',
      version: '1.1.0',
      cardinality: 'singleton',
      operations: { ping: { required: true } },
    });
    indexItems = [{ id: 'fed.example.com/widget@1', url: `/v0.1/contracts/${widgetSlug}.json` }];

    const second = await syncFederatedDomain(env, state.federatedDomains.get('fed.example.com')!, deps);
    expect(second.ok).toBe(true);
    expect(second.skipped).toBe(1);
    expect(second.pruned).toBe(2); // contract:legacy + tck:legacy
    expect(second.warnings.some((w) => w.includes('Breaking changes rejected'))).toBe(true);

    // Cached 1.0.0 widget@1 MUST still be preserved!
    expect(state.catalogItems.get('contract:fed.example.com/widget@1')?.revision).toBe('1.0.0');
    // Stale legacy@1 contract & TCK MUST be removed from catalog_items, catalog_fts, and VECTORS
    expect(state.catalogItems.has('contract:fed.example.com/legacy@1')).toBe(false);
    expect(state.catalogItems.has('tck:fed.example.com/legacy@1')).toBe(false);
    expect(state.catalogFts.has('contract:fed.example.com/legacy@1')).toBe(false);
    expect(state.deletedVectorBatches.flat()).toContain('contract:fed.example.com/legacy@1');
    expect(state.deletedVectorBatches.flat()).toContain('tck:fed.example.com/legacy@1');
  });

  it('enforces caps (MAX_FEDERATED_CONTRACTS=100, MAX_REVISIONS_PER_CONTRACT=25)', async () => {
    expect(MAX_FEDERATED_CONTRACTS).toBe(100);
    expect(MAX_REVISIONS_PER_CONTRACT).toBe(25);

    const state = createMockState();
    const manyItems = Array.from({ length: 105 }, (_, i) => ({
      id: `fed.example.com/svc-${i}@1`,
      url: `/v0.1/contracts/fed.example.com__svc-${i}@1.json`,
    }));
    const manyVersions = Array.from({ length: 30 }, (_, i) => ({
      version: `1.0.${29 - i}`,
      contractUrl: `/v0.1/contracts/fed.example.com__svc-0@1/1.0.${29 - i}/contract.json`,
    }));

    const routes = new Map<string, () => { status: number; body: string }>([
      [
        'https://fed.example.com/.well-known/harness-spi.json',
        () => ({
          status: 200,
          body: JSON.stringify({ spiVersion: '0.2', baseUrl: 'https://fed.example.com' }),
        }),
      ],
      ['https://fed.example.com/v0.1/contracts/index.json', () => ({ status: 200, body: JSON.stringify({ items: manyItems }) })],
      [
        'https://fed.example.com/v0.1/contracts/fed.example.com__svc-0@1/versions.json',
        () => ({ status: 200, body: JSON.stringify({ versions: manyVersions }) }),
      ],
    ]);

    for (let i = 0; i < 105; i += 1) {
      routes.set(`https://fed.example.com/v0.1/contracts/fed.example.com__svc-${i}@1.json`, () => ({
        status: 200,
        body: JSON.stringify({
          id: `fed.example.com/svc-${i}@1`,
          name: `Svc ${i}`,
          version: '1.0.0',
          operations: { ping: { required: true } },
        }),
      }));
    }
    for (let v = 0; v < 30; v += 1) {
      routes.set(`https://fed.example.com/v0.1/contracts/fed.example.com__svc-0@1/1.0.${v}/contract.json`, () => ({
        status: 200,
        body: JSON.stringify({
          id: 'fed.example.com/svc-0@1',
          name: 'Svc 0',
          version: `1.0.${v}`,
          operations: { ping: { required: true } },
        }),
      }));
    }

    const env = createMockEnv(state);
    const deps = createDeps(state, routes);
    const domainRow: FederationDomainRecord = {
      domain: 'fed.example.com',
      well_known_url: 'https://fed.example.com/.well-known/harness-spi.json',
      registry_id: null,
      catalog_version: null,
      verified: 0,
      status: 'active',
      contract_count: 0,
      last_etag: null,
      last_synced_at: null,
      last_error: null,
      created_at: new Date().toISOString(),
    };
    state.federatedDomains.set(domainRow.domain, domainRow);

    const res = await syncFederatedDomain(env, domainRow, deps);
    expect(res.ok).toBe(true);
    expect(res.contracts).toBe(100);
    const svc0Revs = [...state.contractRevisions.values()].filter((r) => r.contract_id === 'fed.example.com/svc-0@1');
    expect(svc0Revs.length).toBe(25);
  });

  it('handles GET/POST/sync/DELETE routes with auth, baseUrl mismatch checks, rate limits, and full cleanup', async () => {
    const state = createMockState();
    const routes = new Map<string, () => { status: number; body: string }>([
      [
        'https://fed.example.com/.well-known/harness-spi.json',
        () => ({
          status: 200,
          body: JSON.stringify({
            spiVersion: '0.2',
            baseUrl: 'https://fed.example.com',
            endpoints: { contracts: '/v0.1/contracts/index.json' },
          }),
        }),
      ],
      [
        'https://fed.example.com/v0.1/contracts/index.json',
        () => ({
          status: 200,
          body: JSON.stringify({
            items: [{ id: 'fed.example.com/alpha@1', url: '/v0.1/contracts/fed.example.com__alpha@1.json' }],
          }),
        }),
      ],
      [
        'https://fed.example.com/v0.1/contracts/fed.example.com__alpha@1.json',
        () => ({
          status: 200,
          body: JSON.stringify({
            id: 'fed.example.com/alpha@1',
            name: 'Alpha',
            version: '1.0.0',
            operations: { run: { required: true } },
          }),
        }),
      ],
      [
        'https://mismatch.example.com/.well-known/harness-spi.json',
        () => ({
          status: 200,
          body: JSON.stringify({
            spiVersion: '0.2',
            baseUrl: 'https://somewhere-else.example.com',
          }),
        }),
      ],
    ]);

    const env = createMockEnv(state);
    const deps = createDeps(state, routes);

    // Rejects baseUrl mismatch without domain publisher auth
    const mismatchRes = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
        body: JSON.stringify({ wellKnownUrl: 'https://mismatch.example.com/.well-known/harness-spi.json' }),
      }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate'),
      deps,
    );
    expect(mismatchRes?.status).toBe(403);

    // Rejects private IP registration
    const ssrfPost = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
        body: JSON.stringify({ wellKnownUrl: 'https://127.0.0.1/.well-known/harness-spi.json' }),
      }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate'),
      deps,
    );
    expect(ssrfPost?.status).toBe(400);

    // Register fed.example.com
    const regOk = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.2' },
        body: JSON.stringify({ wellKnownUrl: 'https://fed.example.com/.well-known/harness-spi.json' }),
      }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate'),
      deps,
    );
    expect(regOk?.status).toBe(200);

    // GET /api/v0.1/federate lists domain
    const listRes = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate', { method: 'GET' }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate'),
      deps,
    );
    expect(listRes?.status).toBe(200);
    const listJson = (await listRes?.json()) as { domains: FederationDomainRecord[] };
    expect(listJson.domains.map((d) => d.domain)).toEqual(['fed.example.com']);

    // POST /api/v0.1/federate/fed.example.com/sync
    const syncRes = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate/fed.example.com/sync', { method: 'POST' }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate/fed.example.com/sync'),
      deps,
    );
    expect(syncRes?.status).toBe(200);

    // Rate limit on POST /api/v0.1/federate (5/hr from same IP)
    for (let i = 0; i < 3; i += 1) {
      await handleFederationRoute(
        new Request('https://registry.example.com/api/v0.1/federate', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
          body: JSON.stringify({ wellKnownUrl: 'https://127.0.0.1/.well-known/harness-spi.json' }),
        }),
        env,
        new URL('https://registry.example.com/api/v0.1/federate'),
        deps,
      );
    }
    const rateLimited = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.1' },
        body: JSON.stringify({ wellKnownUrl: 'https://fed.example.com/.well-known/harness-spi.json' }),
      }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate'),
      deps,
    );
    expect(rateLimited?.status).toBe(429);

    // DELETE requires auth & domain ownership
    const delUnauth = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate/fed.example.com', { method: 'DELETE' }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate/fed.example.com'),
      deps,
    );
    expect(delUnauth?.status).toBe(401);

    const delWrongOwner = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate/fed.example.com', {
        method: 'DELETE',
        headers: { authorization: 'Bearer other-owner-token' },
      }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate/fed.example.com'),
      deps,
    );
    expect(delWrongOwner?.status).toBe(403);

    // DELETE by domain owner removes everything cleanly
    const delOk = await handleFederationRoute(
      new Request('https://registry.example.com/api/v0.1/federate/fed.example.com', {
        method: 'DELETE',
        headers: { authorization: 'Bearer fed-owner-token' },
      }),
      env,
      new URL('https://registry.example.com/api/v0.1/federate/fed.example.com'),
      deps,
    );
    expect(delOk?.status).toBe(200);
    expect(state.federatedDomains.size).toBe(0);
    expect(state.catalogItems.size).toBe(0);
    expect(state.catalogFts.size).toBe(0);
    expect(state.contractRevisions.size).toBe(0);
    expect(state.deletedVectorBatches.flat()).toContain('contract:fed.example.com/alpha@1');
  });
});
