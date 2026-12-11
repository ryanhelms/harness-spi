// Strict TypeScript interfaces for the Harness SPI Edge Registry web client & UI.

export type CatalogKind =
  | 'contract'
  | 'base-object'
  | 'pattern'
  | 'tck'
  | 'schema'
  | 'template';

export type TrustTier = 'official' | 'verified' | 'community';

export type CardinalityKind = 'singleton' | 'collection' | 'pipeline';

export type FailModeKind = 'fail-open' | 'fail-closed';

export type ContractStatusKind = 'stable' | 'experimental' | 'deprecated' | 'yanked' | 'archived';

export type RegistryTabId = 'catalog' | 'providers' | 'federation' | 'publish' | 'feed';

export type GuideTabId = 'publish-org' | 'self-host-static' | 'writable-worker' | 'federate-domain';

export type CliSnippetTabId = 'resolve' | 'codegen' | 'verify' | 'lockfile';

export type CodegenLang = 'ts' | 'py' | 'go' | 'bridge';

export interface WellKnownIntegrity {
  readonly algorithm: string;
  readonly manifestUrl: string;
  readonly signatureUrl?: string;
}

export interface WellKnownJwk {
  readonly kid: string;
  readonly kty: string;
  readonly crv: string;
  readonly alg: string;
  readonly use?: string;
  readonly x: string;
}

export interface WellKnownJwks {
  readonly keys: readonly WellKnownJwk[];
}

export interface WellKnownEndpoints {
  readonly llms?: string;
  readonly llmsFull?: string;
  readonly openapi?: string;
  readonly spec?: string;
  readonly specMarkdown?: string;
  readonly search?: string;
  readonly searchIndex?: string;
  readonly bundle?: string;
  readonly feed?: string;
  readonly chunks?: string;
  readonly schemas?: string;
  readonly contracts?: string;
  readonly baseObjects?: string;
  readonly patterns?: string;
  readonly tck?: string;
  readonly kernelTck?: string;
  readonly templates?: string;
  readonly providers?: string;
  readonly publish?: string;
  readonly federate?: string;
}

export interface WellKnownCounts {
  readonly contract?: number;
  readonly 'base-object'?: number;
  readonly pattern?: number;
  readonly tck?: number;
  readonly schema?: number;
  readonly template?: number;
  readonly federatedDomains?: number;
  readonly providers?: number;
}

export interface WellKnownCapabilities {
  readonly cors?: boolean;
  readonly etag?: boolean;
  readonly contentNegotiation?: readonly string[];
  readonly fieldProjection?: boolean;
  readonly serverSearch?: readonly string[];
  readonly offlineSearchIndex?: boolean;
  readonly bundleHydration?: boolean;
  readonly communityPublishing?: boolean;
  readonly federatedDomainIndex?: boolean;
  readonly semverRanges?: boolean;
  readonly versionedTck?: boolean;
  readonly preReleaseChannels?: boolean;
}

export interface WellKnownManifest {
  readonly spiVersion: string;
  readonly registryId: string;
  readonly name: string;
  readonly catalogVersion: string;
  readonly baseUrl: string;
  readonly updatedAt: string;
  readonly integrity?: WellKnownIntegrity;
  readonly jwks?: WellKnownJwks;
  readonly endpoints: WellKnownEndpoints;
  readonly counts: WellKnownCounts;
  readonly capabilities?: WellKnownCapabilities;
}

export interface SearchHitFacets {
  readonly kind: string;
  readonly cardinality: string | null;
  readonly failMode: string | null;
  readonly trust: string;
  readonly transports: readonly string[];
  readonly languages: readonly string[];
  readonly features: readonly string[];
  readonly tags: readonly string[];
}

export interface SearchHit {
  readonly chunkId: string;
  readonly kind: string;
  readonly id: string;
  readonly revision: string;
  readonly trust: string;
  readonly status: string;
  readonly namespace: string;
  readonly sourceDomain: string | null;
  readonly title: string;
  readonly url: string;
  readonly summary: string;
  readonly estimatedTokens: number;
  readonly sha256?: string | null;
  readonly facets: SearchHitFacets;
  readonly score: number;
}

export interface SearchFilters {
  readonly q?: string;
  readonly kind?: string;
  readonly trust?: string;
  readonly cardinality?: string;
  readonly status?: string;
  readonly lang?: string;
  readonly transport?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface SearchResponse {
  readonly ok: boolean;
  readonly mode: string;
  readonly query: string;
  readonly totalMatches: number;
  readonly returned: number;
  readonly estimatedTokensTotal: number;
  readonly results: readonly SearchHit[];
}

export interface ContractSchemaFieldView {
  readonly type?: string | readonly string[];
  readonly description?: string;
  readonly enum?: readonly (string | number | boolean | null)[];
  readonly default?: string | number | boolean | null;
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, ContractSchemaFieldView>>;
  readonly items?: ContractSchemaFieldView;
  readonly $ref?: string;
  readonly oneOf?: readonly ContractSchemaFieldView[];
  readonly anyOf?: readonly ContractSchemaFieldView[];
  readonly deprecated?: boolean;
  readonly format?: string;
}

export interface ContractOperationView {
  readonly name: string;
  readonly required: boolean;
  readonly feature?: string;
  readonly summary: string;
  readonly deprecated?: boolean;
  readonly deprecationMessage?: string;
  readonly errors: readonly string[];
  readonly inputSchema?: ContractSchemaFieldView;
  readonly outputSchema?: ContractSchemaFieldView;
}

export interface ContractEventView {
  readonly type: string;
  readonly summary: string;
  readonly deprecated?: boolean;
  readonly payload?: ContractSchemaFieldView;
}

export interface ContractErrorView {
  readonly code: string;
  readonly summary: string;
  readonly retryable: boolean;
}

export interface ContractFeaturesView {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

export interface ContractDeprecationView {
  readonly deprecated: boolean;
  readonly reason: string | null;
  readonly replacementId: string | null;
  readonly deprecatedAt: string | null;
  readonly actor: string | null;
}

export interface ContractSpecView {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly spiVersion: string;
  readonly status: string;
  readonly trust?: string;
  readonly namespace?: string;
  readonly owner?: string | null;
  readonly cardinality: string;
  readonly failMode: string;
  readonly pipelinePolicy?: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly synonyms: readonly string[];
  readonly supportedTransports: readonly string[];
  readonly features: ContractFeaturesView;
  readonly operations: readonly ContractOperationView[];
  readonly events: readonly ContractEventView[];
  readonly errors: readonly ContractErrorView[];
  readonly modelNames: readonly string[];
  readonly sha256?: string | null;
  readonly deprecation?: ContractDeprecationView | null;
}

export interface ContractRevisionView {
  readonly version: string;
  readonly status: string;
  readonly trust: string;
  readonly publisher: string;
  readonly publishedAt: string;
  readonly contractUrl: string;
  readonly contractSha256: string;
  readonly tckUrl: string | null;
  readonly tckSha256: string | null;
  readonly yankedReason?: string | null;
  readonly yankedAt?: string | null;
}

export interface VersionsResponse {
  readonly spiVersion: string;
  readonly contract: string;
  readonly latest: string;
  readonly latestStable: string | null;
  readonly versions: readonly ContractRevisionView[];
}

export interface TckSuiteSummaryView {
  readonly contract: string;
  readonly version: string | null;
  readonly summary: string;
  readonly checkCount: number;
  readonly fixtureCount: number;
  readonly negativeCount: number;
  readonly requiredFeatures: readonly string[];
}

export interface ProviderAttestationView {
  readonly id: string;
  readonly providerId: string;
  readonly contractId: string;
  readonly contractVersion: string;
  readonly pluginName: string;
  readonly pluginVersion: string;
  readonly repositoryUrl: string | null;
  readonly marketplace: string | null;
  readonly tckPassed: boolean;
  readonly tckChecksPassed: number;
  readonly tckChecksTotal: number;
  readonly tckSha256: string | null;
  readonly publisherHandle: string;
  readonly trust: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProvidersResponse {
  readonly ok: boolean;
  readonly count: number;
  readonly items: readonly ProviderAttestationView[];
}

export interface FederatedDomainView {
  readonly domain: string;
  readonly wellKnownUrl: string;
  readonly registryId: string | null;
  readonly catalogVersion: string | null;
  readonly verified: boolean;
  readonly status: string;
  readonly contractCount: number;
  readonly lastEtag: string | null;
  readonly lastSyncedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
}

export interface FederatedDomainsResponse {
  readonly ok: boolean;
  readonly domains: readonly FederatedDomainView[];
}

export interface FederateRegisterResponse {
  readonly ok: boolean;
  readonly domain: string;
  readonly wellKnownUrl: string;
  readonly contracts: number;
  readonly error?: string;
}

export interface FeedEventView {
  readonly id: string;
  readonly eventType: string;
  readonly contractId: string | null;
  readonly version: string | null;
  readonly trust: string | null;
  readonly summary: string;
  readonly actor: string | null;
  readonly createdAt: string;
}

export interface FeedResponse {
  readonly ok: boolean;
  readonly spiVersion: string;
  readonly items: readonly FeedEventView[];
}
