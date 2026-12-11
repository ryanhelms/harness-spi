// AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.
// Generated from `catalog/src/contracts.mts` via `lib/spi-codegen/registry-emitter.mts`.
import type { SpiContractDef, SpiOperationDef } from './types.mts';

// === harness-discovery@1 (v1.0.0) ===

/** Detected AI coding harness inventory record. */
export interface HarnessInfo {
  readonly id?: string;
  /** Absolute or tilde-expanded configuration directory path. */
  readonly configDir?: string | null;
  /** Generic harness adapter identifier (preferred over deprecated rulebookAdapter). */
  readonly adapter?: string | null;
  /** Optional provider or harness-specific metadata map. */
  readonly metadata?: Record<string, unknown> | null;
  /** @deprecated DEPRECATED: Consumer-specific adapter name; use generic "adapter" and "metadata" instead. Retained for backward compatibility. */
  readonly rulebookAdapter?: string | null;
  readonly binaryVersion?: string | null;
  readonly version?: string | null;
  readonly detected?: boolean;
  readonly [key: string]: unknown;
}

export interface HarnessDiscoveryV1DetectParams {
  readonly scope?: 'global' | 'project';
  readonly repoRoot?: string | null;
}

export interface HarnessDiscoveryV1DetectResult {
  readonly detectedIds: string[];
  readonly harnesses: Record<string, HarnessInfo>;
  readonly updatedAt?: string | null;
}

export interface HarnessDiscoveryV1ResolveHomesResult {
  readonly homes: Record<string, string>;
  readonly updatedAt?: string | null;
}

export interface HarnessDiscoveryV1GetHarnessParams {
  readonly id: string;
}

export interface HarnessDiscoveryV1GetHarnessResult {
  readonly harness: HarnessInfo | null;
}

export interface HarnessDiscoveryV1ScanParams {
  readonly scope?: 'global' | 'project';
  readonly repoRoot?: string | null;
}

export interface HarnessDiscoveryV1ScanResult {
  readonly detectedIds: string[];
  readonly updatedAt?: string;
}

export interface HarnessDiscoveryV1InstructionChangedEvent {
  readonly scope: string;
  readonly harness: string | null;
  readonly file: string | null;
  readonly workspace?: string | null;
}

export interface HarnessDiscoveryV1PolicyChangedEvent {
  readonly scope: string;
  readonly harness: string | null;
  readonly file: string | null;
  readonly workspace?: string | null;
}

export interface HarnessDiscoveryV1HarnessInstalledEvent {
  readonly harness: string;
}

export interface HarnessDiscoveryV1HarnessRemovedEvent {
  readonly harness: string;
}

export interface HarnessDiscoveryV1CatalogUpdatedEvent {
  readonly catalogVersion?: string;
}

export interface HarnessDiscoveryV1
  extends SpiContractDef<
    'harness-discovery@1',
    'singleton',
    {
      detect: SpiOperationDef<HarnessDiscoveryV1DetectParams, HarnessDiscoveryV1DetectResult>;
      "resolve-homes": SpiOperationDef<Record<string, never>, HarnessDiscoveryV1ResolveHomesResult>;
      "get-harness": SpiOperationDef<HarnessDiscoveryV1GetHarnessParams, HarnessDiscoveryV1GetHarnessResult>;
      scan: SpiOperationDef<HarnessDiscoveryV1ScanParams, HarnessDiscoveryV1ScanResult>;
    },
    {
      "instruction.changed": HarnessDiscoveryV1InstructionChangedEvent;
      "policy.changed": HarnessDiscoveryV1PolicyChangedEvent;
      "harness.installed": HarnessDiscoveryV1HarnessInstalledEvent;
      "harness.removed": HarnessDiscoveryV1HarnessRemovedEvent;
      "catalog.updated": HarnessDiscoveryV1CatalogUpdatedEvent;
    }
  > {}

export type HarnessDiscoveryV1ErrorCode = 'INVALID_PARAMS' | 'UNSUPPORTED_OP' | 'UNAVAILABLE';

// === policy-guard@1 (v1.0.0) ===

/** Normative gating verdict returned by a policy-guard@1 stage. */
export type PolicyDecision = 'allow' | 'ask' | 'deny';
export const POLICYDECISION_VALUES: readonly PolicyDecision[] = ['allow', 'ask', 'deny'];

export interface PolicyVerdict {
  readonly decision: PolicyDecision;
  readonly reason?: string | null;
  readonly justification?: string | null;
  readonly ruleId?: string | null;
  readonly provider?: string | null;
  readonly failClosed?: boolean;
}

export interface PolicyGuardV1EvaluateCommandParams {
  readonly command: string;
  readonly cwd?: string | null;
  readonly harness?: string | null;
  readonly env?: Record<string, string>;
}

export interface PolicyGuardV1EvaluateNetworkParams {
  readonly url: string;
  readonly method?: string;
  readonly harness?: string | null;
}

export interface PolicyGuardV1EvaluateFileWriteParams {
  readonly path: string;
  readonly harness?: string | null;
}

export interface PolicyGuardV1VerdictDeniedEvent {
  readonly ruleId?: string | null;
  readonly reason?: string | null;
}

export interface PolicyGuardV1VerdictEscalatedEvent {
  readonly ruleId?: string | null;
  readonly reason?: string | null;
}

export interface PolicyGuardV1
  extends SpiContractDef<
    'policy-guard@1',
    'pipeline',
    {
      "evaluate-command": SpiOperationDef<PolicyGuardV1EvaluateCommandParams, PolicyVerdict>;
      "evaluate-network": SpiOperationDef<PolicyGuardV1EvaluateNetworkParams, PolicyVerdict>;
      "evaluate-file-write": SpiOperationDef<PolicyGuardV1EvaluateFileWriteParams, PolicyVerdict>;
    },
    {
      "verdict.denied": PolicyGuardV1VerdictDeniedEvent;
      "verdict.escalated": PolicyGuardV1VerdictEscalatedEvent;
    }
  > {}

export type PolicyGuardV1ErrorCode = 'INVALID_PARAMS' | 'PERMISSION_DENIED' | 'TIMEOUT' | 'UNAVAILABLE';

// === harness-catalog@1 (v1.0.0) ===

export interface HarnessDefinition {
  readonly id: string;
  readonly name: string;
  readonly vendor?: string;
  readonly binaries?: string[];
  readonly globalPaths?: Record<string, unknown>;
  readonly projectMarkers?: string[];
  readonly capabilities?: Record<string, unknown>;
  /** Generic harness adapter identifier (preferred over deprecated rulebookAdapter). */
  readonly adapter?: string | null;
  /** Optional harness-specific metadata map. */
  readonly metadata?: Record<string, unknown> | null;
  /** @deprecated DEPRECATED: Consumer-specific adapter name; use generic "adapter" and "metadata" instead. Retained for backward compatibility. */
  readonly rulebookAdapter?: string | null;
  readonly [key: string]: unknown;
}

export interface HarnessCatalogV1ListDefinitionsResult {
  readonly definitions: HarnessDefinition[];
}

export interface HarnessCatalogV1
  extends SpiContractDef<
    'harness-catalog@1',
    'collection',
    {
      "list-definitions": SpiOperationDef<Record<string, never>, HarnessCatalogV1ListDefinitionsResult>;
    },
    Record<string, Record<string, unknown>>
  > {}

export type HarnessCatalogV1ErrorCode = 'UNAVAILABLE';

// === context-provider@1 (v1.0.0) ===

export interface ContextItem {
  readonly id: string;
  readonly priority?: number;
  readonly tokens?: number;
  readonly markdown: string;
}

export interface ContextProviderV1CollectParams {
  readonly repoRoot?: string | null;
  readonly harness?: string | null;
  readonly maxTokens?: number;
}

export interface ContextProviderV1CollectResult {
  readonly items: ContextItem[];
}

export interface ContextProviderV1
  extends SpiContractDef<
    'context-provider@1',
    'collection',
    {
      collect: SpiOperationDef<ContextProviderV1CollectParams, ContextProviderV1CollectResult>;
    },
    Record<string, Record<string, unknown>>
  > {}

export type ContextProviderV1ErrorCode = 'INVALID_PARAMS' | 'UNAVAILABLE';

// === agent-messaging@1 (v1.1.0) ===

export interface AgentMessage {
  readonly id?: string;
  readonly from?: string;
  readonly to?: string;
  readonly room?: string | null;
  readonly body?: string;
  readonly correlationId?: string | null;
  readonly timestamp?: string;
  readonly [key: string]: unknown;
}

export interface AgentMessagingRoom {
  readonly id: string;
  readonly name?: string | null;
  readonly topic?: string | null;
  readonly memberCount?: number | null;
  readonly members?: string[];
  readonly createdAt?: string | null;
}

export type AgentMessagingPeerStatus = 'online' | 'idle' | 'offline' | 'unknown';
export const AGENTMESSAGINGPEERSTATUS_VALUES: readonly AgentMessagingPeerStatus[] = ['online', 'idle', 'offline', 'unknown'];

export interface AgentMessagingPeer {
  readonly id: string;
  readonly name?: string | null;
  readonly harness?: string | null;
  readonly status?: AgentMessagingPeerStatus;
  readonly rooms?: string[];
  readonly lastSeenAt?: string | null;
}

export interface AgentMessagingV1StatusResult {
  readonly connected: boolean;
  readonly identity?: string | null;
  readonly transport?: string;
}

export interface AgentMessagingV1SendParams {
  readonly to: string;
  readonly room?: string | null;
  readonly body: string;
  readonly correlationId?: string | null;
}

export interface AgentMessagingV1SendResult {
  readonly delivered: boolean;
  readonly messageId?: string | null;
}

export interface AgentMessagingV1InboxParams {
  readonly limit?: number;
}

export interface AgentMessagingV1InboxResult {
  readonly messages: AgentMessage[];
}

export interface AgentMessagingRoomsParams {
  readonly includeArchived?: boolean;
  readonly limit?: number;
}

export interface AgentMessagingRoomsResult {
  readonly rooms: AgentMessagingRoom[];
}

export interface AgentMessagingPeersParams {
  readonly room?: string | null;
  readonly status?: 'online' | 'idle' | 'offline' | 'all';
  readonly limit?: number;
}

export interface AgentMessagingPeersResult {
  readonly peers: AgentMessagingPeer[];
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
  /** Raw serialized webhook request body. */
  readonly payload: string;
  /** Signature header value (e.g. sha256=<hex>). */
  readonly signature: string;
  /** Optional timestamp header value for replay-skew protection. */
  readonly timestamp?: string | null;
  /** Optional normalized lowercase HTTP headers. */
  readonly headers?: Record<string, string>;
  /** Optional secret alias or endpoint key when verifying multiple webhook sources. */
  readonly secretRef?: string | null;
  readonly maxSkewSeconds?: number;
}

export interface AgentMessagingWebhookVerifyResult {
  readonly valid: boolean;
  readonly reason?: string | null;
  readonly verifiedAt?: string | null;
  readonly keyId?: string | null;
}

export interface AgentMessagingV1MessageReceivedEvent {
  readonly id: string;
  readonly from: string;
  readonly room?: string;
  readonly body?: string;
}

export interface AgentMessagingV1
  extends SpiContractDef<
    'agent-messaging@1',
    'singleton',
    {
      status: SpiOperationDef<Record<string, never>, AgentMessagingV1StatusResult>;
      send: SpiOperationDef<AgentMessagingV1SendParams, AgentMessagingV1SendResult>;
      inbox: SpiOperationDef<AgentMessagingV1InboxParams, AgentMessagingV1InboxResult>;
      rooms: SpiOperationDef<AgentMessagingRoomsParams, AgentMessagingRoomsResult>;
      peers: SpiOperationDef<AgentMessagingPeersParams, AgentMessagingPeersResult>;
      ack: SpiOperationDef<AgentMessagingAckParams, AgentMessagingAckResult>;
      "webhook-verify": SpiOperationDef<AgentMessagingWebhookVerifyParams, AgentMessagingWebhookVerifyResult>;
    },
    {
      "message.received": AgentMessagingV1MessageReceivedEvent;
    }
  > {}

export type AgentMessagingV1ErrorCode = 'INVALID_PARAMS' | 'UNAVAILABLE' | 'PERMISSION_DENIED' | 'TIMEOUT';

// === voice-profile@0.1 (v0.1.0) ===

/** Open-extensible cadence for prose output. */
export type VoicePace = 'brisk' | 'measured' | 'deliberate' | 'relaxed' | (string & {});
export const KNOWN_VOICEPACE_VALUES: readonly string[] = ['brisk', 'measured', 'deliberate', 'relaxed'];

/** Open-extensible policy governing domain jargon and controlled vocabularies. */
export type VoiceJargonPolicy = 'ban-unless-defined' | 'controlled-dictionary' | 'plain-everyday' | 'domain-precise' | (string & {});
export const KNOWN_VOICEJARGONPOLICY_VALUES: readonly string[] = ['ban-unless-defined', 'controlled-dictionary', 'plain-everyday', 'domain-precise'];

/** Severity level for voice readability audit violations. */
export type VoiceAuditSeverity = 'info' | 'warn' | 'error';
export const VOICEAUDITSEVERITY_VALUES: readonly VoiceAuditSeverity[] = ['info', 'warn', 'error'];

export interface VoiceProfileSpec {
  readonly profileId: string;
  readonly name: string;
  readonly standard: string;
  readonly version?: string;
  readonly tone: string;
  readonly pace: VoicePace;
  readonly readingGradeTarget: number;
  readonly maxSentenceWords: number;
  readonly activeVoiceRequired: boolean;
  readonly jargonPolicy: VoiceJargonPolicy;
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
  readonly severity: VoiceAuditSeverity;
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

export interface VoiceProfileV01RenderDirectivesParams {
  readonly audience?: string;
  readonly channel?: 'chat' | 'cli' | 'docs' | 'speech' | 'email';
  readonly task?: string;
  readonly intensity?: number;
}

export interface VoiceProfileV01TransformTextParams {
  readonly text: string;
  readonly audience?: string;
  readonly contentType?: 'procedural' | 'descriptive' | 'summary' | 'general';
}

export interface VoiceProfileV01AuditTextParams {
  readonly text: string;
  readonly contentType?: 'procedural' | 'descriptive' | 'summary' | 'general';
}

export interface VoiceProfileV01ProfileUpdatedEvent {
  readonly profileId: string;
  readonly standard: string;
}

export interface VoiceProfileV01
  extends SpiContractDef<
    'voice-profile@0.1',
    'singleton',
    {
      "get-profile": SpiOperationDef<Record<string, never>, VoiceProfileSpec>;
      "render-directives": SpiOperationDef<VoiceProfileV01RenderDirectivesParams, VoiceDirectivesResult>;
      "transform-text": SpiOperationDef<VoiceProfileV01TransformTextParams, VoiceTransformResult>;
      "audit-text": SpiOperationDef<VoiceProfileV01AuditTextParams, VoiceAuditResult>;
    },
    {
      "profile.updated": VoiceProfileV01ProfileUpdatedEvent;
    }
  > {}

export type VoiceProfileV01ErrorCode = 'INVALID_PARAMS' | 'UNSUPPORTED_OP';

export interface GeneratedSpiContractRegistry {
  'harness-discovery@1': HarnessDiscoveryV1;
  'policy-guard@1': PolicyGuardV1;
  'harness-catalog@1': HarnessCatalogV1;
  'context-provider@1': ContextProviderV1;
  'agent-messaging@1': AgentMessagingV1;
  'voice-profile@0.1': VoiceProfileV01;
}
