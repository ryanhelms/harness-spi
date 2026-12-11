import type {
  ContractDeprecationView,
  ContractErrorView,
  ContractEventView,
  ContractOperationView,
  ContractRevisionView,
  ContractSchemaFieldView,
  ContractSpecView,
  FederatedDomainView,
  FederatedDomainsResponse,
  FederateRegisterResponse,
  FeedEventView,
  FeedResponse,
  ProviderAttestationView,
  ProvidersResponse,
  SearchFilters,
  SearchHit,
  SearchResponse,
  TckSuiteSummaryView,
  VersionsResponse,
  WellKnownCounts,
  WellKnownJwk,
  WellKnownManifest,
} from './types';

export interface RegistryApiOptions {
  readonly baseUrl?: string;
  readonly signal?: AbortSignal;
}

export class RegistryApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'RegistryApiError';
    this.status = status;
  }
}

type JsonObject = Readonly<Record<string, unknown>>;

function isObj(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function optStr(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function bool(value: unknown, fallback = false): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  return fallback;
}

function strArr(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function buildUrl(path: string, baseUrl?: string): string {
  if (!baseUrl) return path;
  const trimmed = baseUrl.replace(/\/+$/, '');
  return `${trimmed}${path.startsWith('/') ? path : `/${path}`}`;
}

async function fetchJsonObject(url: string, init?: RequestInit): Promise<JsonObject> {
  const response = await fetch(url, init);
  const text = await response.text();
  let parsed: unknown = null;
  if (text.trim().length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      if (!response.ok) {
        throw new RegistryApiError(`HTTP ${response.status} (${response.statusText})`, response.status);
      }
      throw new RegistryApiError(`Invalid JSON response from ${url}`, response.status);
    }
  }
  if (!response.ok) {
    const errMsg = isObj(parsed) && typeof parsed.error === 'string'
      ? parsed.error
      : `Request failed with HTTP ${response.status}`;
    throw new RegistryApiError(errMsg, response.status);
  }
  if (!isObj(parsed)) {
    throw new RegistryApiError(`Expected JSON object from ${url}`, response.status);
  }
  return parsed;
}

export function contractSlug(contractIdOrSlug: string): string {
  return contractIdOrSlug.replace(/\//g, '__');
}

function encodeSlugPath(slug: string): string {
  // Preserve '@' (valid RFC 3986 pchar) so Cloudflare Worker D1 url_path & R2 keys match verbatim.
  return encodeURIComponent(slug).replace(/%40/g, '@');
}

function parseSchemaField(raw: unknown, depth = 0): ContractSchemaFieldView | undefined {
  if (!isObj(raw) || depth > 8) return undefined;
  const rawType = raw.type;
  let type: string | readonly string[] | undefined;
  if (typeof rawType === 'string') {
    type = rawType;
  } else if (Array.isArray(rawType)) {
    type = rawType.filter((t): t is string => typeof t === 'string');
  }

  let properties: Record<string, ContractSchemaFieldView> | undefined;
  if (isObj(raw.properties)) {
    properties = {};
    for (const [key, propVal] of Object.entries(raw.properties)) {
      const parsedProp = parseSchemaField(propVal, depth + 1);
      if (parsedProp) properties[key] = parsedProp;
    }
  }

  const enumVals = Array.isArray(raw.enum)
    ? raw.enum.filter(
        (v): v is string | number | boolean | null =>
          v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean',
      )
    : undefined;

  const defVal = raw.default;
  const parsedDefault =
    defVal === null || typeof defVal === 'string' || typeof defVal === 'number' || typeof defVal === 'boolean'
      ? defVal
      : undefined;

  const oneOf = Array.isArray(raw.oneOf)
    ? raw.oneOf
        .map((entry) => parseSchemaField(entry, depth + 1))
        .filter((entry): entry is ContractSchemaFieldView => entry !== undefined)
    : undefined;

  const anyOf = Array.isArray(raw.anyOf)
    ? raw.anyOf
        .map((entry) => parseSchemaField(entry, depth + 1))
        .filter((entry): entry is ContractSchemaFieldView => entry !== undefined)
    : undefined;

  return {
    ...(type !== undefined ? { type } : {}),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
    ...(enumVals !== undefined ? { enum: enumVals } : {}),
    ...(parsedDefault !== undefined ? { default: parsedDefault } : {}),
    ...(Array.isArray(raw.required) ? { required: strArr(raw.required) } : {}),
    ...(properties !== undefined ? { properties } : {}),
    ...(isObj(raw.items) ? { items: parseSchemaField(raw.items, depth + 1) } : {}),
    ...(typeof raw.$ref === 'string' ? { $ref: raw.$ref } : {}),
    ...(oneOf !== undefined && oneOf.length > 0 ? { oneOf } : {}),
    ...(anyOf !== undefined && anyOf.length > 0 ? { anyOf } : {}),
    ...(typeof raw.deprecated === 'boolean' ? { deprecated: raw.deprecated } : {}),
    ...(typeof raw.format === 'string' ? { format: raw.format } : {}),
  };
}

function normalizeWellKnown(raw: JsonObject): WellKnownManifest {
  const endpointsRaw = isObj(raw.endpoints) ? raw.endpoints : {};
  const countsRaw = isObj(raw.counts) ? raw.counts : {};
  const capsRaw = isObj(raw.capabilities) ? raw.capabilities : undefined;
  const intRaw = isObj(raw.integrity) ? raw.integrity : undefined;
  const jwksRaw = isObj(raw.jwks) && Array.isArray(raw.jwks.keys) ? raw.jwks.keys : null;
  const jwksKeys: WellKnownJwk[] = jwksRaw
    ? jwksRaw.filter(isObj).map((k) => ({
        kid: str(k.kid),
        kty: str(k.kty),
        crv: str(k.crv),
        alg: str(k.alg),
        ...(typeof k.use === 'string' ? { use: k.use } : {}),
        x: str(k.x),
      }))
    : [];

  const counts: WellKnownCounts = {
    contract: num(countsRaw.contract, 0),
    'base-object': num(countsRaw['base-object'], 0),
    pattern: num(countsRaw.pattern, 0),
    tck: num(countsRaw.tck, 0),
    schema: num(countsRaw.schema, 0),
    template: num(countsRaw.template, 0),
    federatedDomains: num(countsRaw.federatedDomains, 0),
    providers: num(countsRaw.providers, 0),
  };

  return {
    spiVersion: str(raw.spiVersion, '0.2'),
    registryId: str(raw.registryId, 'open-harness-spi'),
    name: str(raw.name, 'Harness SPI Registry'),
    catalogVersion: str(raw.catalogVersion, '0.8.0'),
    baseUrl: str(raw.baseUrl, ''),
    updatedAt: str(raw.updatedAt, ''),
    ...(intRaw
      ? {
          integrity: {
            algorithm: str(intRaw.algorithm, 'sha256'),
            manifestUrl: str(intRaw.manifestUrl, '/v0.1/integrity.json'),
            ...(typeof intRaw.signatureUrl === 'string' ? { signatureUrl: intRaw.signatureUrl } : {}),
          },
        }
      : {}),
    ...(jwksKeys.length > 0 ? { jwks: { keys: jwksKeys } } : {}),
    endpoints: {
      llms: optStr(endpointsRaw.llms) ?? undefined,
      llmsFull: optStr(endpointsRaw.llmsFull) ?? undefined,
      openapi: optStr(endpointsRaw.openapi) ?? undefined,
      spec: optStr(endpointsRaw.spec) ?? undefined,
      specMarkdown: optStr(endpointsRaw.specMarkdown) ?? undefined,
      search: optStr(endpointsRaw.search) ?? undefined,
      searchIndex: optStr(endpointsRaw.searchIndex) ?? undefined,
      bundle: optStr(endpointsRaw.bundle) ?? undefined,
      feed: optStr(endpointsRaw.feed) ?? undefined,
      chunks: optStr(endpointsRaw.chunks) ?? undefined,
      schemas: optStr(endpointsRaw.schemas) ?? undefined,
      contracts: optStr(endpointsRaw.contracts) ?? undefined,
      baseObjects: optStr(endpointsRaw.baseObjects) ?? undefined,
      patterns: optStr(endpointsRaw.patterns) ?? undefined,
      tck: optStr(endpointsRaw.tck) ?? undefined,
      kernelTck: optStr(endpointsRaw.kernelTck) ?? undefined,
      templates: optStr(endpointsRaw.templates) ?? undefined,
      providers: optStr(endpointsRaw.providers) ?? undefined,
      publish: optStr(endpointsRaw.publish) ?? undefined,
      federate: optStr(endpointsRaw.federate) ?? undefined,
    },
    counts,
    ...(capsRaw
      ? {
          capabilities: {
            cors: typeof capsRaw.cors === 'boolean' ? capsRaw.cors : undefined,
            etag: typeof capsRaw.etag === 'boolean' ? capsRaw.etag : undefined,
            contentNegotiation: strArr(capsRaw.contentNegotiation),
            fieldProjection: typeof capsRaw.fieldProjection === 'boolean' ? capsRaw.fieldProjection : undefined,
            serverSearch: strArr(capsRaw.serverSearch),
            offlineSearchIndex: typeof capsRaw.offlineSearchIndex === 'boolean' ? capsRaw.offlineSearchIndex : undefined,
            bundleHydration: typeof capsRaw.bundleHydration === 'boolean' ? capsRaw.bundleHydration : undefined,
            communityPublishing: typeof capsRaw.communityPublishing === 'boolean' ? capsRaw.communityPublishing : undefined,
            federatedDomainIndex: typeof capsRaw.federatedDomainIndex === 'boolean' ? capsRaw.federatedDomainIndex : undefined,
            semverRanges: typeof capsRaw.semverRanges === 'boolean' ? capsRaw.semverRanges : undefined,
            versionedTck: typeof capsRaw.versionedTck === 'boolean' ? capsRaw.versionedTck : undefined,
            preReleaseChannels: typeof capsRaw.preReleaseChannels === 'boolean' ? capsRaw.preReleaseChannels : undefined,
          },
        }
      : {}),
  };
}

function normalizeSearchHit(raw: JsonObject): SearchHit {
  const facetsRaw = isObj(raw.facets) ? raw.facets : {};
  const kind = str(raw.kind, str(facetsRaw.kind, 'contract'));
  const trust = str(raw.trust, str(facetsRaw.trust, 'official'));
  return {
    chunkId: str(raw.chunkId, `${kind}:${str(raw.id)}`),
    kind,
    id: str(raw.id),
    revision: str(raw.revision, str(raw.version, '1.0.0')),
    trust,
    status: str(raw.status, 'stable'),
    namespace: str(raw.namespace, 'core'),
    sourceDomain: optStr(raw.sourceDomain),
    title: str(raw.title, str(raw.name, str(raw.id))),
    url: str(raw.url),
    summary: str(raw.summary),
    estimatedTokens: num(raw.estimatedTokens, 0),
    sha256: optStr(raw.sha256),
    facets: {
      kind,
      cardinality: optStr(facetsRaw.cardinality),
      failMode: optStr(facetsRaw.failMode),
      trust,
      transports: strArr(facetsRaw.transports),
      languages: strArr(facetsRaw.languages),
      features: strArr(facetsRaw.features),
      tags: strArr(facetsRaw.tags),
    },
    score: num(raw.score, 1),
  };
}

function normalizeContractSpec(raw: JsonObject): ContractSpecView {
  const featuresRaw = isObj(raw.features) ? raw.features : {};
  const opsRaw = isObj(raw.operations) ? raw.operations : {};
  const operations: ContractOperationView[] = Object.entries(opsRaw)
    .filter((entry): entry is [string, JsonObject] => isObj(entry[1]))
    .map(([name, op]) => ({
      name,
      required: bool(op.required, false),
      ...(typeof op.feature === 'string' ? { feature: op.feature } : {}),
      summary: str(op.summary),
      ...(typeof op.deprecated === 'boolean' ? { deprecated: op.deprecated } : {}),
      ...(typeof op.deprecationMessage === 'string' ? { deprecationMessage: op.deprecationMessage } : {}),
      errors: strArr(op.errors),
      inputSchema: parseSchemaField(op.inputSchema),
      outputSchema: parseSchemaField(op.outputSchema),
    }));

  const events: ContractEventView[] = Array.isArray(raw.events)
    ? raw.events.filter(isObj).map((ev) => ({
        type: str(ev.type),
        summary: str(ev.summary),
        ...(typeof ev.deprecated === 'boolean' ? { deprecated: ev.deprecated } : {}),
        payload: parseSchemaField(ev.payload),
      }))
    : [];

  const errors: ContractErrorView[] = Array.isArray(raw.errors)
    ? raw.errors.filter(isObj).map((err) => ({
        code: str(err.code),
        summary: str(err.summary),
        retryable: bool(err.retryable, false),
      }))
    : [];

  const modelsRaw = isObj(raw.models) ? raw.models : isObj(raw.$defs) ? raw.$defs : {};
  const depRaw = isObj(raw.deprecation) ? raw.deprecation : null;
  const status = str(raw.status, 'stable');
  const isDeprecated = Boolean(
    status === 'deprecated' ||
      raw.deprecated === true ||
      (depRaw && bool(depRaw.deprecated, true)) ||
      typeof raw.deprecationReason === 'string',
  );

  const deprecation: ContractDeprecationView | null = isDeprecated
    ? {
        deprecated: true,
        reason: optStr(depRaw?.reason) ?? optStr(raw.deprecationReason) ?? optStr(raw.deprecationMessage),
        replacementId: optStr(depRaw?.replacementId) ?? optStr(depRaw?.replacement_id) ?? optStr(raw.replacementId),
        deprecatedAt: optStr(depRaw?.deprecatedAt) ?? optStr(depRaw?.deprecated_at) ?? optStr(raw.deprecatedAt),
        actor: optStr(depRaw?.actor),
      }
    : null;

  return {
    id: str(raw.id),
    name: str(raw.name, str(raw.id)),
    version: str(raw.version, '1.0.0'),
    spiVersion: str(raw.spiVersion, '0.2'),
    status,
    ...(typeof raw.trust === 'string' ? { trust: raw.trust } : {}),
    ...(typeof raw.namespace === 'string' ? { namespace: raw.namespace } : {}),
    owner: optStr(raw.owner),
    cardinality: str(raw.cardinality, 'singleton'),
    failMode: str(raw.failMode, 'fail-open'),
    ...(typeof raw.pipelinePolicy === 'string' ? { pipelinePolicy: raw.pipelinePolicy } : {}),
    summary: str(raw.summary),
    tags: strArr(raw.tags),
    synonyms: strArr(raw.synonyms),
    supportedTransports: strArr(raw.supportedTransports),
    features: {
      required: strArr(featuresRaw.required),
      optional: strArr(featuresRaw.optional),
    },
    operations,
    events,
    errors,
    modelNames: Object.keys(modelsRaw),
    sha256: optStr(raw.sha256),
    deprecation,
  };
}

function normalizeProvider(raw: JsonObject): ProviderAttestationView {
  return {
    id: str(raw.id, `${str(raw.providerId ?? raw.provider_id)}:${str(raw.contractId ?? raw.contract_id)}`),
    providerId: str(raw.providerId ?? raw.provider_id),
    contractId: str(raw.contractId ?? raw.contract_id),
    contractVersion: str(raw.contractVersion ?? raw.contract_version, '1.0.0'),
    pluginName: str(raw.pluginName ?? raw.plugin_name),
    pluginVersion: str(raw.pluginVersion ?? raw.plugin_version, '0.1.0'),
    repositoryUrl: optStr(raw.repositoryUrl ?? raw.repository_url),
    marketplace: optStr(raw.marketplace),
    tckPassed: bool(raw.tckPassed ?? raw.tck_passed, false),
    tckChecksPassed: num(raw.tckChecksPassed ?? raw.tck_checks_passed, 0),
    tckChecksTotal: num(raw.tckChecksTotal ?? raw.tck_checks_total, 0),
    tckSha256: optStr(raw.tckSha256 ?? raw.tck_sha256),
    publisherHandle: str(raw.publisherHandle ?? raw.publisher_handle, 'community'),
    trust: str(raw.trust, 'community'),
    summary: str(raw.summary),
    createdAt: str(raw.createdAt ?? raw.created_at),
    updatedAt: str(raw.updatedAt ?? raw.updated_at),
  };
}

function normalizeFederatedDomain(raw: JsonObject): FederatedDomainView {
  return {
    domain: str(raw.domain),
    wellKnownUrl: str(raw.wellKnownUrl ?? raw.well_known_url),
    registryId: optStr(raw.registryId ?? raw.registry_id),
    catalogVersion: optStr(raw.catalogVersion ?? raw.catalog_version),
    verified: bool(raw.verified, false),
    status: str(raw.status, 'active'),
    contractCount: num(raw.contractCount ?? raw.contract_count, 0),
    lastEtag: optStr(raw.lastEtag ?? raw.last_etag),
    lastSyncedAt: optStr(raw.lastSyncedAt ?? raw.last_synced_at),
    lastError: optStr(raw.lastError ?? raw.last_error),
    createdAt: str(raw.createdAt ?? raw.created_at),
  };
}

function normalizeFeedEvent(raw: JsonObject): FeedEventView {
  return {
    id: str(raw.id),
    eventType: str(raw.eventType ?? raw.event_type, 'catalog.updated'),
    contractId: optStr(raw.contractId ?? raw.contract_id),
    version: optStr(raw.version),
    trust: optStr(raw.trust),
    summary: str(raw.summary),
    actor: optStr(raw.actor),
    createdAt: str(raw.createdAt ?? raw.created_at),
  };
}

export async function fetchWellKnownManifest(opts: RegistryApiOptions = {}): Promise<WellKnownManifest> {
  const url = buildUrl('/.well-known/harness-spi.json', opts.baseUrl);
  const raw = await fetchJsonObject(url, {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });
  return normalizeWellKnown(raw);
}

export async function searchRegistry(
  filters: SearchFilters = {},
  opts: RegistryApiOptions = {},
): Promise<SearchResponse> {
  const params = new URLSearchParams();
  if (filters.q && filters.q.trim().length > 0) params.set('q', filters.q.trim());
  if (filters.kind && filters.kind !== 'all') params.set('kind', filters.kind);
  if (filters.trust && filters.trust !== 'all') params.set('trust', filters.trust);
  if (filters.cardinality && filters.cardinality !== 'all') params.set('cardinality', filters.cardinality);
  if (filters.status && filters.status !== 'all') params.set('status', filters.status);
  if (filters.lang && filters.lang !== 'all') params.set('lang', filters.lang);
  if (filters.transport && filters.transport !== 'all') params.set('transport', filters.transport);
  if (typeof filters.limit === 'number') params.set('limit', String(filters.limit));
  if (typeof filters.offset === 'number' && filters.offset > 0) params.set('offset', String(filters.offset));

  const qs = params.toString();
  const path = qs ? `/v0.1/search?${qs}` : '/v0.1/search';
  const raw = await fetchJsonObject(buildUrl(path, opts.baseUrl), {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });

  const results = Array.isArray(raw.results)
    ? raw.results.filter(isObj).map(normalizeSearchHit)
    : [];

  return {
    ok: bool(raw.ok, true),
    mode: str(raw.mode, 'facet-browse'),
    query: str(raw.query),
    totalMatches: num(raw.totalMatches, results.length),
    returned: num(raw.returned, results.length),
    estimatedTokensTotal: num(raw.estimatedTokensTotal, 0),
    results,
  };
}

export async function fetchContractSpec(
  slugOrId: string,
  opts: RegistryApiOptions & { readonly version?: string | null } = {},
): Promise<ContractSpecView> {
  const slug = encodeSlugPath(contractSlug(slugOrId));
  const path = opts.version
    ? `/v0.1/contracts/${slug}/${encodeURIComponent(opts.version)}/contract.json`
    : `/v0.1/contracts/${slug}.json`;
  const raw = await fetchJsonObject(buildUrl(path, opts.baseUrl), {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });
  return normalizeContractSpec(raw);
}

export async function fetchContractVersions(
  slugOrId: string,
  opts: RegistryApiOptions = {},
): Promise<VersionsResponse> {
  const slug = encodeSlugPath(contractSlug(slugOrId));
  const path = `/v0.1/contracts/${slug}/versions.json`;
  const raw = await fetchJsonObject(buildUrl(path, opts.baseUrl), {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });

  const versions: ContractRevisionView[] = Array.isArray(raw.versions)
    ? raw.versions.filter(isObj).map((v) => ({
        version: str(v.version),
        status: str(v.status, 'stable'),
        trust: str(v.trust, 'official'),
        publisher: str(v.publisher, 'open-harness-spi'),
        publishedAt: str(v.publishedAt ?? v.published_at),
        contractUrl: str(v.contractUrl),
        contractSha256: str(v.contractSha256),
        tckUrl: optStr(v.tckUrl),
        tckSha256: optStr(v.tckSha256),
        yankedReason: optStr(v.yankedReason ?? v.yanked_reason),
        yankedAt: optStr(v.yankedAt ?? v.yanked_at),
      }))
    : [];

  return {
    spiVersion: str(raw.spiVersion, '0.2'),
    contract: str(raw.contract, slugOrId),
    latest: str(raw.latest, versions[0]?.version ?? '1.0.0'),
    latestStable: optStr(raw.latestStable),
    versions,
  };
}

export async function fetchContractTckSummary(
  slugOrId: string,
  version?: string | null,
  opts: RegistryApiOptions = {},
): Promise<TckSuiteSummaryView | null> {
  const slug = encodeSlugPath(contractSlug(slugOrId));
  const path = version
    ? `/v0.1/contracts/${slug}/${encodeURIComponent(version)}/tck.json`
    : `/v0.1/tck/${slug}.tck.json`;
  try {
    const raw = await fetchJsonObject(buildUrl(path, opts.baseUrl), {
      headers: { accept: 'application/json' },
      signal: opts.signal,
    });
    return {
      contract: str(raw.contract, slugOrId),
      version: optStr(raw.version),
      summary: str(raw.summary),
      checkCount: Array.isArray(raw.checks) ? raw.checks.length : 0,
      fixtureCount: Array.isArray(raw.fixtures) ? raw.fixtures.length : 0,
      negativeCount: Array.isArray(raw.negative) ? raw.negative.length : 0,
      requiredFeatures: strArr(raw.requiredFeatures),
    };
  } catch (err) {
    if (err instanceof RegistryApiError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

export async function fetchProviders(
  filters: { readonly contract?: string; readonly trust?: string } = {},
  opts: RegistryApiOptions = {},
): Promise<ProvidersResponse> {
  const params = new URLSearchParams();
  if (filters.contract && filters.contract.trim().length > 0) {
    params.set('contract', filters.contract.trim());
  }
  if (filters.trust && filters.trust !== 'all') {
    params.set('trust', filters.trust);
  }
  const qs = params.toString();
  const path = qs ? `/v0.1/providers/index.json?${qs}` : '/v0.1/providers/index.json';
  const raw = await fetchJsonObject(buildUrl(path, opts.baseUrl), {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });

  const rawList = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.providers)
      ? raw.providers
      : [];
  const items = rawList.filter(isObj).map(normalizeProvider);

  return {
    ok: bool(raw.ok, true),
    count: num(raw.count, items.length),
    items,
  };
}

export async function fetchFederatedDomains(
  opts: RegistryApiOptions = {},
): Promise<FederatedDomainsResponse> {
  const raw = await fetchJsonObject(buildUrl('/api/v0.1/federate', opts.baseUrl), {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });
  const domains = Array.isArray(raw.domains)
    ? raw.domains.filter(isObj).map(normalizeFederatedDomain)
    : [];
  return {
    ok: bool(raw.ok, true),
    domains,
  };
}

export async function registerFederatedDomain(
  wellKnownUrl: string,
  opts: RegistryApiOptions = {},
): Promise<FederateRegisterResponse> {
  const raw = await fetchJsonObject(buildUrl('/api/v0.1/federate', opts.baseUrl), {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ wellKnownUrl }),
    signal: opts.signal,
  });
  return {
    ok: bool(raw.ok, true),
    domain: str(raw.domain),
    wellKnownUrl: str(raw.wellKnownUrl, wellKnownUrl),
    contracts: num(raw.contracts, 0),
    ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
  };
}

export async function validateExternalWellKnown(
  wellKnownUrl: string,
  opts: RegistryApiOptions = {},
): Promise<WellKnownManifest> {
  const raw = await fetchJsonObject(wellKnownUrl, {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });
  return normalizeWellKnown(raw);
}

export async function fetchRegistryFeed(opts: RegistryApiOptions = {}): Promise<FeedResponse> {
  const raw = await fetchJsonObject(buildUrl('/v0.1/feed.json', opts.baseUrl), {
    headers: { accept: 'application/json' },
    signal: opts.signal,
  });
  const items = Array.isArray(raw.items) ? raw.items.filter(isObj).map(normalizeFeedEvent) : [];
  return {
    ok: bool(raw.ok, true),
    spiVersion: str(raw.spiVersion, '0.2'),
    items,
  };
}
