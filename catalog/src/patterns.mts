// Pluggability design pattern blueprints mapped from programming languages to Harness SPI.
export interface PatternSpec {
  readonly id: string;
  readonly name: string;
  readonly cardinality: string;
  readonly languageAnalogue: string;
  readonly summary: string;
  readonly whenToUse: string;
  readonly tags: readonly string[];
  readonly recommendedBaseObjects: readonly string[];
  readonly aiHints: { readonly pitfalls: readonly string[] };
}

export const PATTERNS: readonly PatternSpec[] = [
  {
    id: 'singleton-di',
    name: 'Singleton Service & Inversion of Control (DI)',
    cardinality: 'singleton',
    languageAnalogue: 'Java SPI ServiceLoader / OSGi Service / Strategy + Null Object',
    summary:
      'Depend on a versioned contract interface rather than a concrete plugin. Resolve via 6-tier DI precedence (injected -> env -> workspace ID -> user binding -> auto-priority -> built-in fallback).',
    whenToUse: 'Exactly one active implementation should answer requests (e.g., harness-discovery@1, agent-messaging@1, secrets-provider@1).',
    tags: ['ioc', 'di', 'singleton', 'fallback', 'null-object', 'strategy'],
    recommendedBaseObjects: ['spi-container-lite', 'spi-container-full', 'singleton-consumer', 'singleton-provider'],
    aiHints: {
      pitfalls: [
        'Never hardcode another plugin home directory or env var inside a consumer.',
        'Always provide a deterministic built-in fallback for fail-open contracts so the plugin works standalone.',
      ],
    },
  },
  {
    id: 'collection-extension-point',
    name: 'Collection Extension Point (Contributions)',
    cardinality: 'collection',
    languageAnalogue: 'VS Code contributes / Eclipse Extension Registry',
    summary:
      'Expose a contract where 0..N independent plugins contribute records or checks that are gathered with per-provider error isolation and merged in deterministic priority order.',
    whenToUse: 'Multiple plugins enrich a host independently (e.g., harness-catalog@1, context-provider@1, audit-check@1).',
    tags: ['extension-point', 'collection', 'contributes', 'fan-out', 'merge'],
    recommendedBaseObjects: ['spi-container-full', 'collection-extension'],
    aiHints: {
      pitfalls: ['Always isolate errors per contributor so one faulty plugin never breaks healthy contributors.'],
    },
  },
  {
    id: 'pipeline-middleware',
    name: 'Ordered Pipeline / Middleware Chain',
    cardinality: 'pipeline',
    languageAnalogue: 'Express Middleware / Envoy Filters / Chain of Responsibility',
    summary:
      'Execute ordered interceptor stages sequentially with contract-defined aggregation (fail-fast-deny, transform-chain, or first-match) and explicit fail-closed/fail-open semantics.',
    whenToUse: 'Security hooks, DLP redaction, or ordered request/output transformations (e.g., policy-guard@1).',
    tags: ['pipeline', 'middleware', 'chain', 'interceptor', 'fail-closed', 'security'],
    recommendedBaseObjects: ['spi-container-full', 'pipeline-middleware'],
    aiHints: {
      pitfalls: ['Security pipelines MUST default to fail-closed and fail-fast-deny.'],
    },
  },
  {
    id: 'typed-pubsub-suppression',
    name: 'Contract-Scoped Pub/Sub & Echo Suppression',
    cardinality: 'pubsub',
    languageAnalogue: 'CloudEvents / D-Bus Signals / Observer Pattern',
    summary:
      'Register event subscriptions and short-lived echo-suppression tokens directly under the neutral contract directory so swapping event emitters preserves all consumer listeners and loop protection.',
    whenToUse: 'Reactive synchronization across files or plugins without polling (e.g., harness-discovery@1/instruction.changed).',
    tags: ['events', 'pubsub', 'cloudevents', 'suppression', 'observer', 'watcher'],
    recommendedBaseObjects: ['event-pubsub'],
    aiHints: {
      pitfalls: ['Always write suppression tokens BEFORE mutating files that could re-trigger watchers.'],
    },
  },
  {
    id: 'hybrid-state-exec-ipc',
    name: 'Hybrid Multi-Transport Routing (State + Exec / IPC)',
    cardinality: 'singleton',
    languageAnalogue: 'CQRS Read Projection + Command Handler / Tiered Cache',
    summary:
      'Route hot read operations to <1ms atomic state files (zero spawn, CI/hook safe) while routing live mutations or heavy scans to exec or warm Unix-socket IPC daemons via opRouting.',
    whenToUse: 'Providers serving both latency-critical hooks and rich on-demand operations (e.g., harness-detection).',
    tags: ['hybrid', 'state', 'exec', 'ipc', 'unix-socket', 'performance', 'low-latency'],
    recommendedBaseObjects: ['spi-container-lite', 'spi-container-full', 'wire-codec'],
    aiHints: {
      pitfalls: ['Configure maxStalenessMs on state transport when opRouting includes a fresher exec/ipc fallback.'],
    },
  },
];
