// Core TypeScript Type System, Generics & Open Declaration-Mergeable Contract Registry for Harness SPI v0.4.

export type SpiVersion = '0.1' | '0.2';
export type TransportKind = 'static' | 'state' | 'exec' | 'ipc' | 'hybrid';
export type RuntimeTransportKind = TransportKind | 'injected' | 'builtin' | (string & {});
export type Cardinality = 'singleton' | 'collection' | 'pipeline';
export type FailMode = 'fail-open' | 'fail-closed';
export type PipelinePolicy = 'fail-fast-deny' | 'transform-chain' | 'first-match' | (string & {});
export type CatalogMode = 'http-with-cache' | 'http-only' | 'local-only';
export type NamespaceTier = 'core' | 'org' | 'domain' | 'local';
export type ResolutionTier = 'injected' | 'env' | 'workspace' | 'user-binding' | 'auto-priority' | 'fallback';

export type SpiErrorCode =
  | 'INVALID_REQUEST'
  | 'INVALID_PARAMS'
  | 'UNSUPPORTED_OP'
  | 'TIMEOUT'
  | 'UNAVAILABLE'
  | 'PERMISSION_DENIED'
  | 'SCHEMA_MISMATCH'
  | 'INTERNAL';

export interface SpiError {
  readonly code: SpiErrorCode;
  readonly message: string;
  readonly retryable?: boolean;
  readonly detail?: unknown;
}

export interface SpiAnyOperationDef {
  readonly params: unknown;
  readonly result: unknown;
}

export interface SpiOperationDef<TParams = Record<string, unknown>, TResult = unknown> extends SpiAnyOperationDef {
  readonly params: TParams;
  readonly result: TResult;
}

export interface SpiContractDef<
  TId extends string = string,
  TCardinality extends Cardinality = Cardinality,
  TOps extends Record<string, SpiAnyOperationDef> = Record<string, SpiAnyOperationDef>,
  TEvents extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly id: TId;
  readonly cardinality: TCardinality;
  readonly operations: TOps;
  readonly events: TEvents;
}

// --- Built-In Core Standard Contract Types ---

export interface HarnessInfo {
  readonly id?: string;
  readonly configDir?: string;
  readonly adapter?: string;
  readonly metadata?: Record<string, unknown>;
  /** @deprecated Use generic `adapter` and `metadata` instead. Retained for backward compatibility. */
  readonly rulebookAdapter?: string | null;
  readonly binaryVersion?: string | null;
  readonly version?: string | null;
  readonly detected?: boolean;
  readonly [key: string]: unknown;
}

export interface HarnessDiscoveryV1
  extends SpiContractDef<
    'harness-discovery@1',
    'singleton',
    {
      detect: SpiOperationDef<
        { scope?: 'global' | 'project'; repoRoot?: string | null },
        { detectedIds: string[]; harnesses: Record<string, HarnessInfo>; updatedAt: string | null }
      >;
      'resolve-homes': SpiOperationDef<Record<string, never>, { homes: Record<string, string>; updatedAt?: string | null }>;
      'get-harness': SpiOperationDef<{ id: string }, { harness: HarnessInfo | null }>;
      scan: SpiOperationDef<
        { scope?: 'global' | 'project'; repoRoot?: string | null },
        { detectedIds: string[]; updatedAt?: string }
      >;
    },
    {
      'instruction.changed': { scope: string; harness: string | null; file: string | null; workspace?: string | null };
      'policy.changed': { scope: string; harness: string | null; file: string | null; workspace?: string | null };
      'harness.installed': { harness: string };
      'harness.removed': { harness: string };
      'catalog.updated': { catalogVersion?: string };
    }
  > {}

export type PolicyDecision = 'allow' | 'ask' | 'deny';

export interface PolicyVerdict {
  readonly decision: PolicyDecision;
  readonly reason?: string | null;
  readonly justification?: string | null;
  readonly ruleId?: string | null;
  readonly provider?: string | null;
  readonly failClosed?: boolean;
}

export interface PolicyGuardV1
  extends SpiContractDef<
    'policy-guard@1',
    'pipeline',
    {
      'evaluate-command': SpiOperationDef<
        { command: string; cwd?: string | null; harness?: string | null; env?: Record<string, string> },
        PolicyVerdict
      >;
      'evaluate-network': SpiOperationDef<{ url: string; method?: string; harness?: string | null }, PolicyVerdict>;
      'evaluate-file-write': SpiOperationDef<{ path: string; harness?: string | null }, PolicyVerdict>;
    },
    {
      'verdict.denied': { ruleId?: string | null; reason?: string | null };
      'verdict.escalated': { ruleId?: string | null; reason?: string | null };
    }
  > {}

export interface HarnessCatalogV1
  extends SpiContractDef<
    'harness-catalog@1',
    'collection',
    {
      'list-definitions': SpiOperationDef<Record<string, never>, { definitions: Array<Record<string, unknown>> }>;
    },
    Record<string, Record<string, unknown>>
  > {}

export interface ContextProviderV1
  extends SpiContractDef<
    'context-provider@1',
    'collection',
    {
      collect: SpiOperationDef<
        { repoRoot?: string | null; harness?: string | null; maxTokens?: number },
        { items: Array<{ id: string; priority?: number; tokens?: number; markdown: string }> }
      >;
    },
    Record<string, Record<string, unknown>>
  > {}

export interface AgentMessagingRoom {
  readonly id: string;
  readonly name?: string | null;
  readonly topic?: string | null;
  readonly memberCount?: number | null;
  readonly members?: readonly string[];
  readonly createdAt?: string | null;
}

export interface AgentMessagingRoomsParams {
  readonly includeArchived?: boolean;
  readonly limit?: number;
}

export interface AgentMessagingRoomsResult {
  readonly rooms: readonly AgentMessagingRoom[];
}

export type AgentMessagingPeerStatus = 'online' | 'idle' | 'offline' | 'unknown';

export interface AgentMessagingPeer {
  readonly id: string;
  readonly name?: string | null;
  readonly harness?: string | null;
  readonly status?: AgentMessagingPeerStatus;
  readonly rooms?: readonly string[];
  readonly lastSeenAt?: string | null;
}

export interface AgentMessagingPeersParams {
  readonly room?: string | null;
  readonly status?: 'online' | 'idle' | 'offline' | 'all';
  readonly limit?: number;
}

export interface AgentMessagingPeersResult {
  readonly peers: readonly AgentMessagingPeer[];
}

export interface AgentMessagingAckParams {
  readonly messageId: string;
  readonly identity?: string | null;
  readonly status?: 'handled' | 'rejected' | 'deferred';
  readonly note?: string | null;
}

export interface AgentMessagingAckResult {
  readonly acknowledged: boolean;
  readonly messageId: string;
  readonly acknowledgedAt?: string | null;
}

export interface AgentMessagingWebhookVerifyParams {
  readonly payload: string;
  readonly signature: string;
  readonly timestamp?: string | null;
  readonly headers?: Record<string, string>;
  readonly secretRef?: string | null;
  readonly maxSkewSeconds?: number;
}

export interface AgentMessagingWebhookVerifyResult {
  readonly valid: boolean;
  readonly reason?: string | null;
  readonly verifiedAt?: string | null;
  readonly keyId?: string | null;
}

export interface AgentMessagingV1
  extends SpiContractDef<
    'agent-messaging@1',
    'singleton',
    {
      send: SpiOperationDef<
        { to: string; body: string; room?: string | null; correlationId?: string | null },
        { delivered: boolean; messageId?: string | null }
      >;
      inbox: SpiOperationDef<{ limit?: number }, { messages: Array<Record<string, unknown>> }>;
      status: SpiOperationDef<Record<string, never>, { connected: boolean; identity?: string | null; transport?: string }>;
      rooms: SpiOperationDef<AgentMessagingRoomsParams, AgentMessagingRoomsResult>;
      peers: SpiOperationDef<AgentMessagingPeersParams, AgentMessagingPeersResult>;
      ack: SpiOperationDef<AgentMessagingAckParams, AgentMessagingAckResult>;
      'webhook-verify': SpiOperationDef<AgentMessagingWebhookVerifyParams, AgentMessagingWebhookVerifyResult>;
    },
    {
      'message.received': { id: string; from: string; room?: string; body?: string };
    }
  > {}

export interface VoiceProfileSpec {
  readonly profileId: string;
  readonly name: string;
  readonly standard: string;
  readonly version?: string;
  readonly tone: string;
  readonly pace: 'brisk' | 'measured' | 'deliberate' | 'relaxed' | (string & {});
  readonly readingGradeTarget: number;
  readonly maxSentenceWords: number;
  readonly activeVoiceRequired: boolean;
  readonly jargonPolicy: 'ban-unless-defined' | 'controlled-dictionary' | 'plain-everyday' | 'domain-precise' | (string & {});
  readonly formattingRules: string[];
  readonly principles: string[];
}

export interface VoiceDirectivesResult {
  readonly profileId: string;
  readonly standard: string;
  readonly systemPrompt: string;
  readonly doRules: string[];
  readonly dontRules: string[];
  readonly checklist: string[];
}

export interface VoiceTextMetrics {
  readonly wordCountBefore: number;
  readonly wordCountAfter: number;
  readonly sentenceCountBefore: number;
  readonly sentenceCountAfter: number;
  readonly avgSentenceWordsBefore: number;
  readonly avgSentenceWordsAfter: number;
  readonly estimatedGradeBefore: number;
  readonly estimatedGradeAfter: number;
  readonly readingTimeSecAfter: number;
}

export interface VoiceTransformResult {
  readonly profileId: string;
  readonly standard: string;
  readonly originalText: string;
  readonly transformedText: string;
  readonly appliedRules: string[];
  readonly metrics: VoiceTextMetrics;
}

export interface VoiceAuditViolation {
  readonly ruleId: string;
  readonly severity: 'info' | 'warn' | 'error';
  readonly message: string;
  readonly excerpt?: string;
  readonly suggestion?: string;
}

export interface VoiceAuditMetrics {
  readonly wordCount: number;
  readonly sentenceCount: number;
  readonly avgSentenceWords: number;
  readonly maxSentenceWordsFound: number;
  readonly estimatedGrade: number;
}

export interface VoiceAuditResult {
  readonly profileId: string;
  readonly standard: string;
  readonly score: number;
  readonly passed: boolean;
  readonly violations: VoiceAuditViolation[];
  readonly metrics: VoiceAuditMetrics;
}

export interface VoiceProfileV01
  extends SpiContractDef<
    'voice-profile@0.1',
    'singleton',
    {
      'get-profile': SpiOperationDef<Record<string, never>, VoiceProfileSpec>;
      'render-directives': SpiOperationDef<
        { audience?: string; channel?: string; task?: string; intensity?: number },
        VoiceDirectivesResult
      >;
      'transform-text': SpiOperationDef<
        { text: string; audience?: string; contentType?: string },
        VoiceTransformResult
      >;
      'audit-text': SpiOperationDef<
        { text: string; contentType?: string },
        VoiceAuditResult
      >;
    },
    {
      'profile.updated': { profileId: string; standard: string };
    }
  > {}

// Open Declaration-Mergeable Contract Registry!
// Third-party plugins can augment this interface via `declare module 'harness-spi/types'` to get
// 100% compile-time typed operations, params, results, and events on HarnessSpiClient & SpiContainer.
export interface SpiContractRegistry {
  'harness-discovery@1': HarnessDiscoveryV1;
  'policy-guard@1': PolicyGuardV1;
  'harness-catalog@1': HarnessCatalogV1;
  'context-provider@1': ContextProviderV1;
  'agent-messaging@1': AgentMessagingV1;
  'voice-profile@0.1': VoiceProfileV01;
}

export type ContractRegistryMap<T = SpiContractRegistry> = {
  [K in keyof T]: SpiContractDef;
};

export type ContractIdOf<TRegistry extends ContractRegistryMap<TRegistry>> = Extract<keyof TRegistry, string>;

export type OperationNameOf<
  TRegistry extends ContractRegistryMap<TRegistry>,
  TContract extends ContractIdOf<TRegistry>,
> = Extract<keyof TRegistry[TContract]['operations'], string>;

export type OperationParamsOf<
  TRegistry extends ContractRegistryMap<TRegistry>,
  TContract extends ContractIdOf<TRegistry>,
  TOp extends OperationNameOf<TRegistry, TContract>,
> = TRegistry[TContract]['operations'][TOp]['params'];

export type OperationResultOf<
  TRegistry extends ContractRegistryMap<TRegistry>,
  TContract extends ContractIdOf<TRegistry>,
  TOp extends OperationNameOf<TRegistry, TContract>,
> = TRegistry[TContract]['operations'][TOp]['result'];

export type EventTypeOf<
  TRegistry extends ContractRegistryMap<TRegistry>,
  TContract extends ContractIdOf<TRegistry>,
> = Extract<keyof TRegistry[TContract]['events'], string>;

export type EventDataOf<
  TRegistry extends ContractRegistryMap<TRegistry>,
  TContract extends ContractIdOf<TRegistry>,
  TType extends EventTypeOf<TRegistry, TContract>,
> = TRegistry[TContract]['events'][TType];

// --- Descriptor, Binding, Config, Wire & Event Schemas ---

export interface StateTransportConfig {
  readonly registryFile?: string;
  readonly workspacesDir?: string;
  readonly harnessesDir?: string;
  readonly maxStalenessMs?: number;
  readonly [key: string]: unknown;
}

export interface ExecTransportConfig {
  readonly command: string;
  readonly args?: readonly string[];
  readonly timeoutMs?: number;
  readonly env?: Record<string, string>;
}

export type IpcProtocol = 'unix' | 'pipe' | 'http' | 'https' | 'mcp-bridge';

export interface IpcTransportConfig {
  readonly protocol: IpcProtocol;
  readonly socketPath?: string;
  readonly pipeName?: string;
  readonly endpoint?: string;
  readonly tokenFile?: string;
  readonly tokenEnv?: string;
  readonly allowRemoteHttps?: boolean;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Record<string, string>;
  readonly opToolMap?: Record<string, string>;
  readonly timeoutMs?: number;
}

export interface ProviderHealthConfig {
  readonly mode?: 'file-exists' | 'socket-exists' | string;
  readonly path?: string;
}

export interface ProviderDescriptor {
  readonly spiVersion?: SpiVersion;
  readonly contract: string;
  readonly contractVersion?: string;
  readonly contractUri?: string;
  readonly id: string;
  readonly name?: string;
  readonly version?: string;
  readonly enabled?: boolean;
  readonly priority?: number;
  readonly stage?: string;
  readonly features?: readonly string[];
  readonly transport: TransportKind | (string & {});
  readonly static?: Record<string, unknown>;
  readonly state?: StateTransportConfig;
  readonly exec?: ExecTransportConfig;
  readonly ipc?: IpcTransportConfig;
  readonly transports?: {
    readonly static?: Record<string, unknown>;
    readonly state?: StateTransportConfig;
    readonly exec?: ExecTransportConfig;
    readonly ipc?: IpcTransportConfig;
    readonly [customKind: string]: unknown;
  };
  readonly opRouting?: Record<string, readonly string[]>;
  readonly health?: ProviderHealthConfig;
  readonly metadata?: Record<string, unknown>;
}

export interface PermissionCheckResult {
  readonly ok: boolean;
  readonly mode?: number;
  readonly reason?: string;
}

export interface HealthCheckResult {
  readonly ok: boolean;
  readonly status: 'healthy' | 'stale' | 'invalid';
  readonly reason?: string;
}

export interface ProviderEntry {
  readonly contract: string;
  readonly id: string;
  readonly file: string;
  readonly descriptor: ProviderDescriptor;
  readonly permissions: PermissionCheckResult;
  readonly health: HealthCheckResult;
}

export interface InjectedProvider<TContract extends SpiContractDef = SpiContractDef> {
  readonly id?: string;
  readonly contractVersion?: string;
  readonly features?: readonly string[];
  readonly priority?: number;
  readonly stage?: string;
  invoke<TOp extends Extract<keyof TContract['operations'], string>>(
    op: TOp,
    params: TContract['operations'][TOp]['params'],
  ): Promise<TContract['operations'][TOp]['result']> | TContract['operations'][TOp]['result'];
}

export interface DynamicInjectedProvider {
  readonly id?: string;
  readonly contractVersion?: string;
  readonly features?: readonly string[];
  readonly priority?: number;
  readonly stage?: string;
  invoke(op: string, params: Record<string, unknown>): Promise<unknown> | unknown;
}

export type InjectedProviderEntry<TContract extends SpiContractDef = SpiContractDef> =
  | InjectedProvider<TContract>
  | readonly InjectedProvider<TContract>[];

export type DynamicInjectedProviderEntry =
  | DynamicInjectedProvider
  | readonly DynamicInjectedProvider[];

export type AnyInjectedProviderValue =
  | DynamicInjectedProvider
  | InjectedProvider<SpiContractDef>;

export type AnyInjectedProviderEntry =
  | DynamicInjectedProviderEntry
  | InjectedProviderEntry<SpiContractDef>;

export type InjectedProvidersMap<TRegistry extends ContractRegistryMap<TRegistry> = SpiContractRegistry> = {
  [K in keyof TRegistry]?: InjectedProviderEntry<TRegistry[K]>;
} & {
  [customContract: string]: DynamicInjectedProviderEntry | InjectedProviderEntry<TRegistry[keyof TRegistry]> | undefined;
};

export interface WireRequestContext {
  readonly caller?: string;
  readonly workspace?: string | null;
  readonly traceId?: string;
  readonly deadlineMs?: number;
  readonly contractRange?: string | null;
}

export interface WireRequestEnvelope<TParams = Record<string, unknown>> {
  readonly spi: SpiVersion;
  readonly id: string;
  readonly contract: string;
  readonly contractVersion?: string;
  readonly op: string;
  readonly params: TParams;
  readonly context?: WireRequestContext;
}

export interface WireResponseEnvelope<TResult = unknown> {
  readonly spi: SpiVersion;
  readonly id: string;
  readonly ok: boolean;
  readonly provider: string;
  readonly result?: TResult;
  readonly error?: SpiError;
  readonly meta?: Record<string, unknown>;
}

export interface SpiEventEnvelope<TData = Record<string, unknown>> {
  readonly spi: SpiVersion;
  readonly id: string;
  readonly contract: string;
  readonly contractVersion?: string;
  readonly type: string;
  readonly source: string;
  readonly time: string;
  readonly subject: string | null;
  readonly correlationId: string | null;
  readonly data: TData;
}

export interface EventSubscription {
  readonly spiVersion: SpiVersion;
  readonly id: string;
  readonly contract: string;
  readonly enabled: boolean;
  readonly description?: string;
  readonly events: readonly string[];
  readonly filter: {
    readonly scopes?: readonly string[];
    readonly harnesses?: readonly string[];
    readonly [key: string]: unknown;
  };
  readonly delivery: {
    readonly transport: 'exec' | string;
    readonly command: string;
    readonly args?: readonly string[];
    readonly timeoutMs?: number;
  };
  readonly debounceMs: number;
  readonly cooldownMs: number;
  readonly registeredAt: string;
}

export interface EchoSuppression {
  readonly spiVersion: SpiVersion;
  readonly contract: string;
  readonly owner: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly eventTypes: readonly string[];
  readonly subjects: readonly string[];
}

export interface UserContractBinding {
  mode?: Cardinality;
  provider?: string;
  contractRange?: string;
  order?: string[];
  disabled?: string[];
  failMode?: FailMode;
}

export interface UserBindingsFile {
  spiVersion: SpiVersion;
  contracts: Record<string, UserContractBinding>;
  updatedAt?: string;
}

export interface WorkspaceContractBinding {
  preferred?: string[];
  provider?: string;
  contractRange?: string;
  order?: string[];
  disabled?: string[];
  require?: string[];
  allowFallback?: boolean;
}

export interface WorkspaceBindingsFile {
  spiVersion: SpiVersion;
  bindings: Record<string, WorkspaceContractBinding>;
  recommendedProviders?: Array<{ contract: string; contractRange?: string; id: string; installHint?: string }>;
}

export interface ConfiguredCatalogEntry {
  readonly id: string;
  readonly source: string;
  readonly priority?: number;
  readonly enabled?: boolean;
  readonly domains?: readonly string[];
  readonly authTokenEnv?: string | null;
  readonly verifyIntegrity?: boolean;
  readonly cacheTtlSeconds?: number;
}

export interface SpiConfig {
  readonly spiVersion: SpiVersion;
  readonly catalogMode: CatalogMode;
  readonly catalogs: ConfiguredCatalogEntry[];
  readonly domainResolvers?: Record<string, string | { source: string; authTokenEnv?: string; verifyIntegrity?: boolean }>;
  readonly timeouts: {
    readonly stateMs: number;
    readonly ipcMs: number;
    readonly execMs: number;
  };
  readonly updatedAt?: string;
  readonly [key: string]: unknown;
}

export interface ResolutionCandidateTrace {
  readonly id: string;
  readonly status: 'selected' | 'eligible' | 'skipped' | 'directive';
  readonly tier?: ResolutionTier;
  readonly reason?: string;
  readonly detail?: string;
  readonly contractVersion?: string;
  readonly priority?: number;
  readonly stage?: string;
  readonly transport?: string;
  readonly features?: readonly string[];
}

export interface ExplainWinner {
  readonly id: string;
  readonly contractVersion: string | null;
  readonly transport: string;
  readonly features: readonly string[];
  readonly priority: number;
  readonly stage: string;
}

export interface ExplainReport {
  readonly ok: true;
  readonly contract: string;
  readonly contractRange: string | null;
  readonly cardinality: Cardinality;
  readonly spiHome: string;
  readonly workspaceRoot: string | null;
  readonly winningTier: ResolutionTier;
  readonly directive: string;
  readonly winners: ExplainWinner[];
  readonly candidates: ResolutionCandidateTrace[];
}

export interface TransportInvokeResult<TResult = unknown> {
  readonly ok: boolean;
  readonly transport?: RuntimeTransportKind;
  readonly result?: TResult;
  readonly error?: SpiError;
  readonly meta?: Record<string, unknown>;
}

export interface ProviderInvokeOutcome<TResult = unknown> extends TransportInvokeResult<TResult> {
  readonly provider: string;
}

export interface SingletonInvocationResult<TResult = unknown> {
  readonly ok: boolean;
  readonly disabled?: boolean;
  readonly provider: string | null;
  readonly contractVersion?: string | null;
  readonly tier: ResolutionTier;
  readonly transport?: RuntimeTransportKind;
  readonly features?: readonly string[];
  readonly degradedFrom?: string;
  readonly warning?: string;
  readonly result?: TResult;
  readonly error?: SpiError;
  readonly meta?: Record<string, unknown>;
}

export interface CollectionInvocationItem<TResult = unknown> {
  readonly provider: string;
  readonly transport: RuntimeTransportKind;
  readonly ok: boolean;
  readonly result?: TResult;
  readonly error?: SpiError;
  readonly meta?: Record<string, unknown>;
}

export interface CollectionInvocationResult<TResult = unknown> {
  readonly ok: boolean;
  readonly contract: string;
  readonly disabled?: boolean;
  readonly tier: ResolutionTier;
  readonly results: CollectionInvocationItem<TResult>[];
  readonly errors: CollectionInvocationItem<TResult>[];
}

export interface PipelineStageResult<TResult = unknown> {
  readonly provider: string;
  readonly ok: boolean;
  readonly transport?: RuntimeTransportKind;
  readonly decision?: PolicyDecision;
  readonly reason?: string;
  readonly result?: TResult;
  readonly error?: SpiError;
}

export interface PipelineInvocationResult<TResult = unknown> {
  readonly ok: boolean;
  readonly contract: string;
  readonly disabled?: boolean;
  readonly tier?: ResolutionTier;
  readonly shortCircuited?: boolean;
  readonly haltedBy?: string;
  readonly handled?: boolean;
  readonly provider?: string | null;
  readonly stages: PipelineStageResult<TResult>[];
  readonly verdict?: PolicyVerdict | TResult;
  readonly payload?: unknown;
  readonly annotations?: unknown[];
  readonly result?: TResult | null;
  readonly error?: SpiError;
}

export type JsonSchemaPrimitiveType = 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'object' | 'array';
export type EnumKind = 'closed' | 'open';
export type ContractModelKind = 'struct' | 'closed-enum' | 'open-enum' | 'tagged-union' | 'alias';

export interface ContractJsonSchema {
  readonly $ref?: string;
  readonly $defs?: Record<string, ContractJsonSchema>;
  readonly title?: string;
  readonly description?: string;
  readonly type?: JsonSchemaPrimitiveType | readonly JsonSchemaPrimitiveType[];
  readonly enum?: readonly (string | number | boolean | null)[];
  readonly const?: string | number | boolean | null;
  readonly default?: unknown;
  readonly properties?: Record<string, ContractJsonSchema>;
  readonly required?: readonly string[];
  readonly items?: ContractJsonSchema;
  readonly additionalProperties?: boolean | ContractJsonSchema;
  readonly oneOf?: readonly ContractJsonSchema[];
  readonly anyOf?: readonly ContractJsonSchema[];
  readonly discriminator?: { readonly propertyName: string; readonly mapping?: Record<string, string> };
  readonly format?: string;
  readonly pattern?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly deprecated?: boolean;
  readonly 'x-enumKind'?: EnumKind;
  readonly 'x-enum-kind'?: EnumKind;
  readonly 'x-open-enum'?: boolean;
  readonly 'x-deprecation-message'?: string;
  readonly [key: string]: unknown;
}

export interface ContractModelDef extends ContractJsonSchema {
  readonly kind?: ContractModelKind;
  readonly enumKind?: EnumKind;
}

export interface ContractEventSpec {
  readonly type: string;
  readonly summary?: string;
  readonly payload?: ContractJsonSchema;
  readonly deprecated?: boolean;
}

export interface ContractErrorSpec {
  readonly code: string;
  readonly summary?: string;
  readonly retryable?: boolean;
  readonly detailSchema?: ContractJsonSchema;
}

export interface StateProjectionOperationMapping {
  readonly source?: 'registryFile' | 'workspacesDir' | 'harnessesDir' | 'static' | (string & {});
  readonly strategy?: 'merge-workspace' | 'project-map' | 'lookup-by-id' | 'direct' | (string & {});
  readonly keyParam?: string;
  readonly scopeParam?: string;
  readonly scopeValue?: string;
  readonly rootKey?: string;
  readonly mapField?: string;
  readonly extractField?: string;
  readonly resultField?: string;
  readonly mergeFields?: readonly string[];
  readonly expandTilde?: boolean;
}

export interface ContractStateProjection {
  readonly description?: string;
  readonly fields?: Record<string, string>;
  readonly operations?: Record<string, StateProjectionOperationMapping>;
}

export interface ContractOperationSpec {
  readonly required?: boolean;
  readonly feature?: string;
  readonly summary?: string;
  readonly deprecated?: boolean;
  readonly deprecationMessage?: string;
  readonly errors?: readonly string[];
  readonly inputSchema?: ContractJsonSchema;
  readonly outputSchema?: ContractJsonSchema;
}

export interface ContractSpecification {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly spiVersion?: SpiVersion;
  readonly uri?: string;
  readonly status?: string;
  readonly namespace?: NamespaceTier;
  readonly owner?: string | null;
  readonly cardinality: Cardinality;
  readonly pipelinePolicy?: PipelinePolicy;
  readonly failMode: FailMode;
  readonly allowWorkspaceStatic?: boolean;
  readonly summary: string;
  readonly tags?: readonly string[];
  readonly synonyms?: readonly string[];
  readonly supportedTransports?: readonly string[];
  readonly features?: {
    readonly required?: readonly string[];
    readonly optional?: readonly string[];
  };
  readonly models?: Record<string, ContractModelDef>;
  readonly $defs?: Record<string, ContractModelDef>;
  readonly errors?: readonly ContractErrorSpec[];
  readonly operations: Record<string, ContractOperationSpec>;
  readonly stateProjection?: ContractStateProjection;
  readonly events?: readonly ContractEventSpec[];
  readonly aiHints?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface TckAssertion {
  readonly path: string;
  readonly exists?: boolean;
  readonly type?: 'array' | 'object' | 'boolean' | 'string' | 'number' | 'integer' | 'null';
  readonly enum?: readonly unknown[];
}

export interface TckFixture {
  readonly id: string;
  readonly title?: string;
  readonly op: string;
  readonly whenFeature?: string;
  readonly params: Record<string, unknown>;
  readonly expectOk?: boolean;
  readonly result?: unknown;
  readonly error?: SpiError;
  readonly tags?: readonly string[];
}

export interface TckNegativeCheckSpec {
  readonly id: string;
  readonly title: string;
  readonly op: string;
  readonly whenFeature?: string;
  readonly optional?: boolean;
  readonly params?: Record<string, unknown>;
  readonly expectErrorCode: SpiErrorCode | (string & {});
}

export interface TckCompositionCheckSpec {
  readonly id: string;
  readonly title: string;
  readonly kind: 'pipeline-fail-fast-deny' | 'pipeline-fail-closed' | 'collection-isolation' | (string & {});
  readonly op: string;
  readonly params?: Record<string, unknown>;
}

export interface TckCheckSpec {
  readonly id: string;
  readonly title: string;
  readonly op: string;
  readonly whenFeature?: string;
  readonly optional?: boolean;
  readonly params?: Record<string, unknown>;
  readonly expectOk: boolean;
  readonly expectErrorCode?: SpiErrorCode | (string & {});
  readonly assertions?: readonly TckAssertion[];
  readonly validateOutputSchema?: boolean;
  readonly repeat?: number;
  readonly maxDurationMs?: number;
}

export interface TckSuite {
  readonly spiVersion?: SpiVersion;
  readonly contract: string;
  readonly version?: string;
  readonly summary: string;
  readonly requiredFeatures?: readonly string[];
  readonly validateOutputSchema?: boolean;
  readonly fixtures?: readonly TckFixture[];
  readonly negative?: readonly TckNegativeCheckSpec[];
  readonly compositionChecks?: readonly TckCompositionCheckSpec[];
  readonly checks: readonly TckCheckSpec[];
}

export interface CapabilitiesManifest {
  readonly spiVersion: SpiVersion;
  readonly plugin: string;
  readonly version: string;
  readonly catalog?: string;
  readonly provides?: ReadonlyArray<{
    readonly contract: string;
    readonly contractVersion?: string;
    readonly contractUri?: string;
    readonly id: string;
    readonly priority?: number;
    readonly stage?: string;
    readonly features?: readonly string[];
    readonly transports?: readonly string[];
  }>;
  readonly consumes?: ReadonlyArray<{
    readonly contract: string;
    readonly contractRange?: string;
    readonly contractUri?: string;
    readonly cardinality?: Cardinality;
    readonly required?: boolean;
    readonly requiredFeatures?: readonly string[];
    readonly optionalFeatures?: readonly string[];
    readonly fallback?: string;
  }>;
  readonly subscribes?: ReadonlyArray<{
    readonly contract: string;
    readonly contractUri?: string;
    readonly events?: readonly string[];
  }>;
}

export interface ContractNamespaceInfo {
  readonly id: string;
  readonly tier: NamespaceTier;
  readonly owner: string | null;
  readonly name: string;
  readonly epoch: string;
  readonly major: number;
  readonly minor: number | null;
  readonly preReleaseChannel: boolean;
}

export type ContractLocationKind =
  | 'local-file'
  | 'local-registry'
  | 'local-domain-mirror'
  | 'local-mirror'
  | 'remote-direct'
  | 'remote-loopback'
  | 'remote-domain'
  | 'remote-registry'
  | (string & {});

export interface ResolvedContractUri {
  readonly ok: true;
  readonly input: string;
  readonly normalizedRef?: string;
  readonly locationKind: ContractLocationKind;
  readonly scheme: string;
  readonly authority: string;
  readonly contractId: string | null;
  readonly slug: string | null;
  readonly namespace: ContractNamespaceInfo | null;
  readonly requestedVersion: string | null;
  readonly requestedRange: string | null;
  readonly resolvedContractUri: string;
  readonly resolvedTckUri: string | null;
  readonly resolvedVersionsUri: string | null;
  readonly localRootDir?: string;
  readonly localContractPath?: string;
  readonly localTckPath?: string;
  readonly localVersionsPath?: string | null;
  readonly localDir?: string;
  readonly searchRoots?: readonly string[];
  readonly wellKnownUri: string | null;
  readonly integrityUri: string | null;
  readonly authTokenEnv?: string | null;
  readonly verifyIntegrity?: boolean;
}

export interface FailedUriResolution {
  readonly ok: false;
  readonly code?: SpiErrorCode;
  readonly error: string;
}

export type ContractUriResolution = ResolvedContractUri | FailedUriResolution;
