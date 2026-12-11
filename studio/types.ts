// Strongly-typed domain interfaces and generic MCP tool map for Harness SPI Studio (SEP-1865 MCP App).
import type { App } from '@modelcontextprotocol/ext-apps';

export type StudioHostCapabilities = ReturnType<App['getHostCapabilities']>;
export type StudioHostContext = ReturnType<App['getHostContext']>;
export type StudioToolInputParams = Parameters<NonNullable<App['ontoolinput']>>[0];
export type StudioToolResultParams = Parameters<NonNullable<App['ontoolresult']>>[0];
import type {
  BaseObjectArtifact,
  BaseObjectImplementation,
  SearchCatalogResult,
  SearchResultItem,
} from '../lib/search-engine.mts';
import type {
  CapabilitiesManifest,
  Cardinality,
  ContractOperationSpec,
  ContractSpecification,
  ExplainReport,
  FailMode,
  HealthCheckResult,
  PermissionCheckResult,
  ProviderDescriptor,
  SpiError,
  VoiceTextMetrics,
} from '../lib/types.mts';

export type StudioTab = 'explorer' | 'graph' | 'playground' | 'constructor' | 'tck';

export interface StudioJsonSchemaProperty {
  readonly type?: string | readonly string[];
  readonly default?: unknown;
  readonly enum?: readonly unknown[];
}

export interface StudioOperationSchema {
  readonly required?: readonly string[];
  readonly properties?: Record<string, StudioJsonSchemaProperty>;
}

export interface StudioCatalogSourceInfo {
  readonly id: string;
  readonly source?: string;
  readonly ok: boolean;
  readonly transport?: string;
  readonly error?: string;
}

export interface StudioContractSummary {
  readonly id: string;
  readonly version?: string;
  readonly name?: string;
  readonly cardinality?: string;
  readonly failMode?: string;
  readonly summary?: string;
}

export interface StudioBaseObjectSummary {
  readonly id: string;
  readonly name?: string;
  readonly languages?: readonly string[];
  readonly summary?: string;
}

export interface StudioPatternSummary {
  readonly id: string;
  readonly name?: string;
  readonly cardinality?: string;
  readonly summary?: string;
}

export interface StudioCatalogSummary {
  readonly ok?: boolean;
  readonly mode?: string;
  readonly catalogs?: readonly StudioCatalogSourceInfo[];
  readonly contracts?: readonly StudioContractSummary[];
  readonly baseObjects?: readonly StudioBaseObjectSummary[];
  readonly patterns?: readonly StudioPatternSummary[];
}

export interface StudioProviderSummary {
  readonly contract: string;
  readonly contractVersion?: string | null;
  readonly id: string;
  readonly name?: string;
  readonly version?: string;
  readonly transport: string;
  readonly priority?: number;
  readonly stage?: string;
  readonly enabled?: boolean;
  readonly features?: readonly string[];
  readonly health?: HealthCheckResult;
  readonly permissions?: PermissionCheckResult;
  readonly file?: string;
}

export interface StudioProvidersPayload {
  readonly ok?: boolean;
  readonly spiHome?: string;
  readonly contracts?: readonly string[];
  readonly count?: number;
  readonly providers?: readonly StudioProviderSummary[];
}

export interface StudioExplainPayload extends Partial<ExplainReport> {
  readonly traces?: readonly ExplainReport[];
}

export interface StudioValidationOutcome {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly warnings?: readonly string[];
}

export interface StudioInvocationValidation {
  readonly checked?: boolean;
  readonly input?: StudioValidationOutcome | null;
  readonly output?: StudioValidationOutcome | null;
}

export interface StudioInvocationResult {
  readonly ok: boolean;
  readonly contract: string;
  readonly resolvedContractUri?: string | null;
  readonly cardinality?: Cardinality;
  readonly op: string;
  readonly params?: Record<string, unknown>;
  readonly requestedProvider?: string;
  readonly provider?: string | null;
  readonly contractVersion?: string | null;
  readonly transport?: string | null;
  readonly tier?: string;
  readonly durationMs?: number;
  readonly output?: unknown;
  readonly error?: SpiError | string | null;
  readonly validation?: StudioInvocationValidation;
}

export interface StudioOutputDiff {
  readonly identical: boolean;
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly matching?: readonly string[];
}

export interface StudioComparisonRun {
  readonly provider: string;
  readonly ok: boolean;
  readonly contractVersion?: string | null;
  readonly transport?: string | null;
  readonly tier?: string | null;
  readonly durationMs: number;
  readonly output?: unknown;
  readonly error?: SpiError | string | null;
  readonly schemaValid: boolean | null;
  readonly schemaErrors?: readonly string[];
  readonly diffFromBaseline?: StudioOutputDiff;
}

export interface StudioComparisonSummary {
  readonly total?: number;
  readonly succeeded?: number;
  readonly failed?: number;
  readonly identicalOutputs?: boolean;
  readonly allSchemaValid?: boolean;
  readonly fastestProvider?: string | null;
  readonly fastestMs?: number | null;
}

export interface StudioComparisonResult {
  readonly ok: boolean;
  readonly contract: string;
  readonly op: string;
  readonly params?: Record<string, unknown>;
  readonly baselineProvider?: string | null;
  readonly runs?: readonly StudioComparisonRun[];
  readonly summary?: StudioComparisonSummary;
  readonly error?: string;
}

export interface StudioTckCheck {
  readonly id: string;
  readonly title: string;
  readonly op?: string;
  readonly transport?: string;
  readonly durationMs?: number;
  readonly passed: boolean;
  readonly skipped: boolean;
  readonly detail: string;
}

export interface StudioTckSummary {
  readonly total: number;
  readonly executed: number;
  readonly passed: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface StudioTckReport {
  readonly ok: boolean;
  readonly contract: string;
  readonly contractVersion?: string;
  readonly provider?: string;
  readonly error?: string;
  readonly summary?: StudioTckSummary;
  readonly checks?: readonly StudioTckCheck[];
}

export interface StudioPlannedFile {
  readonly path: string;
  readonly purpose: string;
}

export interface StudioPlannedBaseObject {
  readonly id: string;
  readonly name: string;
  readonly summary?: string;
  readonly implementations?: Record<string, BaseObjectImplementation>;
}

export interface StudioConstructPlan {
  readonly pluginName: string;
  readonly providerId?: string | null;
  readonly contract: string;
  readonly contractVersion?: string | null;
  readonly cardinality?: Cardinality;
  readonly failMode?: FailMode;
  readonly role: string;
  readonly lang: string;
  readonly transport: string;
  readonly features?: readonly string[];
  readonly files?: readonly StudioPlannedFile[];
  readonly capabilities: CapabilitiesManifest;
  readonly sampleDescriptor?: ProviderDescriptor | null;
  readonly baseObjects?: readonly StudioPlannedBaseObject[];
  readonly verifyCommand: string;
}

export interface StudioSearchResult extends SearchCatalogResult {
  readonly source?: string;
  readonly catalogId?: string;
}

export interface StudioEventTestResult {
  readonly ok: boolean;
  readonly suppressed?: boolean;
  readonly contract?: string;
  readonly subscriptionCount?: number;
  readonly dispatched?: readonly Record<string, unknown>[];
  readonly event?: Record<string, unknown>;
  readonly error?: string;
}

export interface StudioBindResult {
  readonly ok: boolean;
  readonly scope?: 'user' | 'workspace';
  readonly file?: string;
  readonly contract?: string;
  readonly error?: string;
}

export interface StudioToolPayload {
  readonly ok?: boolean;
  readonly error?: string;
  readonly view?: StudioTab;
  readonly focusContract?: string;
  readonly catalog?: StudioCatalogSummary;
  readonly contract?: ContractSpecification;
  readonly baseObject?: BaseObjectArtifact;
  readonly search?: StudioSearchResult;
  readonly providers?: StudioProvidersPayload;
  readonly explain?: StudioExplainPayload;
  readonly invocation?: StudioInvocationResult;
  readonly comparison?: StudioComparisonResult;
  readonly plan?: StudioConstructPlan;
  readonly tck?: StudioTckReport;
}

export interface StudioVoicePreviewOutput {
  readonly standard?: string;
  readonly transformedText?: string;
  readonly systemPrompt?: string;
  readonly metrics?: Partial<VoiceTextMetrics>;
}

export interface PlaygroundHistoryItem {
  readonly id: number;
  readonly contract: string;
  readonly op: string;
  readonly provider: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly params: Record<string, unknown>;
  readonly invocation: StudioInvocationResult;
}

export interface StudioConstructForm {
  contract: string;
  role: string;
  lang: string;
  transport: string;
  pluginName: string;
}

export interface StudioState {
  tab: StudioTab;
  focusContract: string;
  catalog: StudioCatalogSummary | null;
  contractDetail: ContractSpecification | null;
  contractCache: Record<string, ContractSpecification>;
  baseObjectDetail: BaseObjectArtifact | null;
  baseObjectLang: string;
  searchQuery: string;
  searchResults: StudioSearchResult | null;
  providers: StudioProvidersPayload | null;
  explain: StudioExplainPayload | null;
  explainRange: string;
  // Interactive Playground & Implementation Swapper state
  playgroundContract: string;
  playgroundOp: string;
  playgroundProvider: string;
  playgroundRange: string;
  playgroundParamsText: string;
  playgroundParamsError: string | null;
  playgroundUseMock: boolean;
  playgroundMockText: string;
  playgroundCompareIds: string[];
  playgroundValidateOutput: boolean;
  playgroundLastRun: StudioInvocationResult | null;
  playgroundPrevRun: StudioInvocationResult | null;
  playgroundComparison: StudioComparisonResult | null;
  playgroundHistory: PlaygroundHistoryItem[];
  // Constructor & TCK state
  constructForm: StudioConstructForm;
  constructPlan: StudioConstructPlan | null;
  tckContract: string;
  tckProvider: string;
  tckResult: StudioTckReport | null;
  eventResult: StudioEventTestResult | null;
  hostCaps: StudioHostCapabilities;
  statusMsg: string;
  loading: boolean;
}

export interface StudioToolCallSpec<TArgs extends Record<string, unknown>, TResult> {
  readonly args: TArgs;
  readonly result: TResult;
}

export interface StudioToolMap {
  spi_app_state: StudioToolCallSpec<
    { readonly contract?: string },
    { readonly ok?: boolean; readonly error?: string; readonly catalog?: StudioCatalogSummary; readonly providers?: StudioProvidersPayload; readonly explain?: StudioExplainPayload }
  >;
  spi_contract_get: StudioToolCallSpec<
    { readonly contract: string; readonly version?: string; readonly range?: string; readonly fields?: string },
    { readonly ok?: boolean; readonly error?: string; readonly contract?: ContractSpecification }
  >;
  spi_base_objects: StudioToolCallSpec<
    { readonly id: string; readonly lang?: string; readonly fields?: string },
    { readonly ok?: boolean; readonly error?: string; readonly baseObject?: BaseObjectArtifact }
  >;
  spi_search: StudioToolCallSpec<
    { readonly q?: string; readonly limit?: number },
    { readonly ok?: boolean; readonly error?: string; readonly search?: StudioSearchResult }
  >;
  spi_explain: StudioToolCallSpec<
    { readonly contract?: string; readonly contract_range?: string },
    { readonly ok?: boolean; readonly error?: string; readonly explain?: StudioExplainPayload }
  >;
  spi_app_save_binding: StudioToolCallSpec<
    { readonly contract: string; readonly provider?: string; readonly scope?: 'user' | 'workspace' },
    StudioBindResult
  >;
  spi_invoke: StudioToolCallSpec<
    {
      readonly contract: string;
      readonly op: string;
      readonly provider?: string;
      readonly params?: Record<string, unknown>;
      readonly mock_result?: unknown;
      readonly contract_range?: string;
      readonly validate_output?: boolean;
    },
    { readonly ok?: boolean; readonly error?: string; readonly invocation?: StudioInvocationResult }
  >;
  spi_compare_providers: StudioToolCallSpec<
    {
      readonly contract: string;
      readonly op: string;
      readonly providers?: readonly string[];
      readonly params?: Record<string, unknown>;
      readonly mock_result?: unknown;
      readonly contract_range?: string;
      readonly validate_output?: boolean;
    },
    { readonly ok?: boolean; readonly error?: string; readonly comparison?: StudioComparisonResult }
  >;
  spi_construct_plan: StudioToolCallSpec<
    {
      readonly contract: string;
      readonly role?: string;
      readonly lang?: string;
      readonly transport?: string;
      readonly plugin_name?: string;
    },
    { readonly ok?: boolean; readonly error?: string; readonly plan?: StudioConstructPlan }
  >;
  spi_tck_verify: StudioToolCallSpec<
    { readonly contract: string; readonly provider?: string },
    { readonly ok?: boolean; readonly error?: string; readonly tck?: StudioTckReport }
  >;
  spi_app_event_test: StudioToolCallSpec<
    { readonly contract: string; readonly type?: string; readonly subject?: string },
    StudioEventTestResult
  >;
}

export type StudioToolName = keyof StudioToolMap;

export type {
  BaseObjectArtifact,
  BaseObjectImplementation,
  ContractOperationSpec,
  ContractSpecification,
  SearchResultItem,
};
