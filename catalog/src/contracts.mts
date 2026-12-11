// Standard Capability Contracts — Single Source of Truth with models ($defs), typed events[].payload, errors, stateProjection, and AI hints.
import type { ContractSpecification } from '../../lib/types.mts';

export const CONTRACTS: readonly ContractSpecification[] = [
  {
    id: 'harness-discovery@1',
    name: 'Harness Discovery',
    version: '1.0.0',
    spiVersion: '0.2',
    cardinality: 'singleton',
    failMode: 'fail-open',
    allowWorkspaceStatic: false,
    summary:
      'Discover installed AI coding harnesses, their config/rule/policy paths, capabilities, and workspace markers, and emit typed change events when native instruction or policy files change.',
    tags: ['harness', 'discovery', 'detection', 'claude', 'codex', 'antigravity', 'cursor', 'copilot', 'windsurf', 'events', 'watcher'],
    synonyms: ['detect ai tools', 'installed coding agents', 'harness paths', 'config directories', 'rule watcher'],
    supportedTransports: ['static', 'state', 'exec', 'ipc', 'hybrid', 'injected'],
    features: {
      required: ['detect', 'resolve-homes'],
      optional: ['get-harness', 'workspace-scan', 'watch-events', 'echo-suppression', 'scan', 'discover-unknown'],
    },
    models: {
      HarnessInfo: {
        kind: 'struct',
        type: 'object',
        description: 'Detected AI coding harness inventory record.',
        additionalProperties: true,
        properties: {
          id: { type: 'string' },
          configDir: {
            type: ['string', 'null'],
            description: 'Absolute or tilde-expanded configuration directory path.',
          },
          adapter: {
            type: ['string', 'null'],
            description: 'Generic harness adapter identifier (preferred over deprecated rulebookAdapter).',
          },
          metadata: {
            type: ['object', 'null'],
            description: 'Optional provider or harness-specific metadata map.',
          },
          rulebookAdapter: {
            type: ['string', 'null'],
            deprecated: true,
            description:
              'DEPRECATED: Consumer-specific adapter name; use generic "adapter" and "metadata" instead. Retained for backward compatibility.',
          },
          binaryVersion: { type: ['string', 'null'] },
          version: { type: ['string', 'null'] },
          detected: { type: 'boolean' },
        },
      },
    },
    errors: [
      { code: 'INVALID_PARAMS', summary: 'Invalid detect/get-harness parameters.', retryable: false },
      { code: 'UNSUPPORTED_OP', summary: 'Operation or optional feature is not supported by this provider.', retryable: false },
      { code: 'UNAVAILABLE', summary: 'Discovery state file or provider process is unavailable.', retryable: true },
    ],
    operations: {
      detect: {
        required: true,
        summary: 'Return detected harness IDs and per-harness config/adapter summaries for global or project scope.',
        errors: ['INVALID_PARAMS', 'UNAVAILABLE'],
        inputSchema: {
          type: 'object',
          properties: {
            scope: { enum: ['global', 'project'], default: 'global' },
            repoRoot: { type: ['string', 'null'] },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['detectedIds', 'harnesses'],
          properties: {
            detectedIds: { type: 'array', items: { type: 'string' } },
            harnesses: {
              type: 'object',
              additionalProperties: {
                title: 'HarnessInfo',
                type: 'object',
                additionalProperties: true,
                properties: {
                  id: { type: 'string' },
                  configDir: {
                    type: ['string', 'null'],
                    description: 'Absolute or tilde-expanded configuration directory path.',
                  },
                  adapter: {
                    type: ['string', 'null'],
                    description: 'Generic harness adapter identifier (preferred over deprecated rulebookAdapter).',
                  },
                  metadata: {
                    type: ['object', 'null'],
                    description: 'Optional provider or harness-specific metadata map.',
                  },
                  rulebookAdapter: {
                    type: ['string', 'null'],
                    deprecated: true,
                    description:
                      'DEPRECATED: Consumer-specific adapter name; use generic "adapter" and "metadata" instead. Retained for backward compatibility.',
                  },
                  binaryVersion: { type: ['string', 'null'] },
                  version: { type: ['string', 'null'] },
                  detected: { type: 'boolean' },
                },
              },
            },
            updatedAt: { type: ['string', 'null'] },
          },
        },
      },
      'resolve-homes': {
        required: true,
        summary: 'Resolve absolute home/config directories keyed by harness ID.',
        errors: ['UNAVAILABLE'],
        inputSchema: { type: 'object', properties: {} },
        outputSchema: {
          type: 'object',
          required: ['homes'],
          properties: {
            homes: { type: 'object', additionalProperties: { type: 'string' } },
            updatedAt: { type: ['string', 'null'] },
          },
        },
      },
      'get-harness': {
        required: false,
        feature: 'get-harness',
        summary: 'Retrieve detailed metadata for a single harness ID.',
        errors: ['INVALID_PARAMS', 'UNSUPPORTED_OP'],
        inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
        outputSchema: {
          type: 'object',
          required: ['harness'],
          properties: {
            harness: {
              oneOf: [{ $ref: '#/models/HarnessInfo' }, { type: 'null' }],
            },
          },
        },
      },
      scan: {
        required: false,
        feature: 'scan',
        summary: 'Trigger a fresh live scan of global and/or workspace harnesses.',
        errors: ['INVALID_PARAMS', 'UNSUPPORTED_OP', 'TIMEOUT'],
        inputSchema: {
          type: 'object',
          properties: { scope: { enum: ['global', 'project'] }, repoRoot: { type: ['string', 'null'] } },
        },
        outputSchema: {
          type: 'object',
          required: ['detectedIds'],
          properties: { detectedIds: { type: 'array', items: { type: 'string' } }, updatedAt: { type: 'string' } },
        },
      },
    },
    stateProjection: {
      description: 'Atomic JSON files readable in <1ms without spawning a subprocess (supports spi-container-lite).',
      fields: {
        registryFile: 'Path to registry.json containing { detectedIds, harnesses, updatedAt }',
        workspacesDir: 'Directory containing <sha256(absRepoRoot).slice(0,12)>.json workspace snapshots',
        harnessesDir: 'Optional directory containing <id>.json detailed harness records',
      },
      operations: {
        detect: {
          source: 'registryFile',
          strategy: 'merge-workspace',
          scopeParam: 'scope',
          scopeValue: 'project',
          rootKey: 'harnesses',
          mergeFields: ['detectedIds', 'harnesses'],
          expandTilde: true,
        },
        'resolve-homes': {
          source: 'registryFile',
          strategy: 'project-map',
          rootKey: 'harnesses',
          extractField: 'configDir',
          resultField: 'homes',
          expandTilde: true,
        },
        'get-harness': {
          source: 'harnessesDir',
          strategy: 'lookup-by-id',
          keyParam: 'id',
          rootKey: 'harnesses',
          resultField: 'harness',
          expandTilde: true,
        },
      },
    },
    events: [
      {
        type: 'instruction.changed',
        summary: 'A native harness instruction or modular rule file was created, modified, or deleted.',
        payload: {
          type: 'object',
          required: ['scope', 'harness', 'file'],
          properties: {
            scope: { type: 'string' },
            harness: { type: ['string', 'null'] },
            file: { type: ['string', 'null'] },
            workspace: { type: ['string', 'null'] },
          },
        },
      },
      {
        type: 'policy.changed',
        summary: 'A native harness executable policy file (e.g. .codex/rules/*.rules) changed.',
        payload: {
          type: 'object',
          required: ['scope', 'harness', 'file'],
          properties: {
            scope: { type: 'string' },
            harness: { type: ['string', 'null'] },
            file: { type: ['string', 'null'] },
            workspace: { type: ['string', 'null'] },
          },
        },
      },
      {
        type: 'harness.installed',
        summary: 'A new AI coding harness was detected on the machine.',
        payload: {
          type: 'object',
          required: ['harness'],
          properties: { harness: { type: 'string' } },
        },
      },
      {
        type: 'harness.removed',
        summary: 'A previously detected harness is no longer present.',
        payload: {
          type: 'object',
          required: ['harness'],
          properties: { harness: { type: 'string' } },
        },
      },
      {
        type: 'catalog.updated',
        summary: 'The provider updated its harness catalog.',
        payload: {
          type: 'object',
          properties: { catalogVersion: { type: 'string' } },
        },
      },
    ],
    referenceImplementations: {
      providers: ['ryanhelms/harness-detection'],
      consumers: ['ryanhelms/rulebook'],
    },
    related: ['harness-catalog@1', 'policy-guard@1', 'singleton-di', 'hybrid-state-exec-ipc'],
    aiHints: {
      constructorRecipe:
        'Consumers should use spi-container-lite for hot-path/CI reads and full container for live ops, always supplying a built-in directory/marker fallback. Providers should register a hybrid state+exec (or pure static/exec) descriptor under ~/.config/harness-spi/contracts/harness-discovery@1/providers/.',
      invariants: [
        'Never hardcode ~/.config/harness-detection or concrete provider env vars in consumers.',
        'Return UNSUPPORTED_OP for unimplemented optional ops instead of throwing or crashing.',
        'Always write suppression tokens to ~/.config/harness-spi/contracts/harness-discovery@1/suppressions/ before projecting native files.',
      ],
    },
  },
  {
    id: 'policy-guard@1',
    name: 'Policy Guard Pipeline',
    version: '1.0.0',
    spiVersion: '0.2',
    cardinality: 'pipeline',
    pipelinePolicy: 'fail-fast-deny',
    failMode: 'fail-closed',
    allowWorkspaceStatic: false,
    summary:
      'Ordered security and compliance middleware chain for PreToolUse / command / network / file-write gating across multiple independent guard plugins.',
    tags: ['security', 'policy', 'guard', 'pretooluse', 'execpolicy', 'pipeline', 'middleware', 'dlp', 'secrets'],
    synonyms: ['command firewall', 'tool interceptor', 'security hook', 'block dangerous commands', 'execpolicy'],
    supportedTransports: ['exec', 'ipc', 'hybrid', 'injected'],
    features: {
      required: ['evaluate-command'],
      optional: ['evaluate-network', 'evaluate-file-write', 'compound-shell'],
    },
    models: {
      PolicyDecision: {
        kind: 'closed-enum',
        type: 'string',
        enum: ['allow', 'ask', 'deny'],
        description: 'Normative gating verdict returned by a policy-guard@1 stage.',
      },
      PolicyVerdict: {
        kind: 'struct',
        type: 'object',
        required: ['decision'],
        properties: {
          decision: { $ref: '#/models/PolicyDecision' },
          reason: { type: ['string', 'null'] },
          justification: { type: ['string', 'null'] },
          ruleId: { type: ['string', 'null'] },
          provider: { type: ['string', 'null'] },
          failClosed: { type: 'boolean' },
        },
      },
    },
    errors: [
      { code: 'INVALID_PARAMS', summary: 'Missing or invalid command/url/path parameter.', retryable: false },
      { code: 'PERMISSION_DENIED', summary: 'Action denied by policy rule.', retryable: false },
      { code: 'TIMEOUT', summary: 'Policy guard evaluation exceeded deadline; fail-closed triggers deny.', retryable: true },
      { code: 'UNAVAILABLE', summary: 'Policy guard provider unavailable; fail-closed triggers deny.', retryable: true },
    ],
    operations: {
      'evaluate-command': {
        required: true,
        summary: 'Evaluate a shell command and return allow, ask, or deny verdict.',
        errors: ['INVALID_PARAMS', 'TIMEOUT', 'UNAVAILABLE'],
        inputSchema: {
          type: 'object',
          required: ['command'],
          properties: {
            command: { type: 'string' },
            cwd: { type: ['string', 'null'] },
            harness: { type: ['string', 'null'] },
            env: { type: 'object', additionalProperties: { type: 'string' } },
          },
        },
        outputSchema: { $ref: '#/models/PolicyVerdict' },
      },
      'evaluate-network': {
        required: false,
        feature: 'evaluate-network',
        summary: 'Evaluate an outbound URL or host access request.',
        errors: ['INVALID_PARAMS', 'UNSUPPORTED_OP', 'TIMEOUT'],
        inputSchema: {
          type: 'object',
          required: ['url'],
          properties: { url: { type: 'string' }, method: { type: 'string' }, harness: { type: ['string', 'null'] } },
        },
        outputSchema: { $ref: '#/models/PolicyVerdict' },
      },
      'evaluate-file-write': {
        required: false,
        feature: 'evaluate-file-write',
        summary: 'Evaluate a file write/edit target path before execution.',
        errors: ['INVALID_PARAMS', 'UNSUPPORTED_OP', 'TIMEOUT'],
        inputSchema: {
          type: 'object',
          required: ['path'],
          properties: { path: { type: 'string' }, harness: { type: ['string', 'null'] } },
        },
        outputSchema: { $ref: '#/models/PolicyVerdict' },
      },
    },
    stateProjection: {
      description: 'Security guard pipelines require live exec/ipc/hybrid/injected evaluation; static projection is disallowed for fail-closed gating.',
      fields: {},
      operations: {},
    },
    events: [
      {
        type: 'verdict.denied',
        summary: 'A guard stage blocked an action.',
        payload: {
          type: 'object',
          properties: {
            ruleId: { type: ['string', 'null'] },
            reason: { type: ['string', 'null'] },
          },
        },
      },
      {
        type: 'verdict.escalated',
        summary: 'A guard stage escalated an action to user confirmation (ask).',
        payload: {
          type: 'object',
          properties: {
            ruleId: { type: ['string', 'null'] },
            reason: { type: ['string', 'null'] },
          },
        },
      },
    ],
    referenceImplementations: {
      providers: ['ryanhelms/rulebook'],
      consumers: ['ryanhelms/rulebook'],
    },
    related: ['pipeline-middleware', 'harness-discovery@1'],
    aiHints: {
      constructorRecipe:
        'Use invokePipeline("policy-guard@1", "evaluate-command", { command, cwd, harness }, { policy: "fail-fast-deny", failMode: "fail-closed" }). First deny short-circuits immediately; ask escalates over allow.',
      invariants: [
        'Default failMode MUST be fail-closed so a crashed or timed-out security guard never silently allows a command.',
        'Split compound shell expressions (&&, ||, ;, |, subshells) before prefix evaluation.',
      ],
    },
  },
  {
    id: 'harness-catalog@1',
    name: 'Harness Catalog Extension Point',
    version: '1.0.0',
    spiVersion: '0.2',
    cardinality: 'collection',
    failMode: 'fail-open',
    allowWorkspaceStatic: true,
    summary:
      'Collection extension point allowing any AI harness vendor, plugin, or user to contribute new harness definitions declaratively via static JSON or exec without upstream PRs.',
    tags: ['catalog', 'extension-point', 'collection', 'contributes', 'harness-definition', 'extensible'],
    synonyms: ['add custom harness', 'register new ai ide', 'contribute harness metadata'],
    supportedTransports: ['static', 'state', 'exec', 'injected'],
    features: {
      required: ['list-definitions'],
      optional: [],
    },
    models: {
      HarnessDefinition: {
        kind: 'struct',
        type: 'object',
        required: ['id', 'name'],
        additionalProperties: true,
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          vendor: { type: 'string' },
          binaries: { type: 'array', items: { type: 'string' } },
          globalPaths: { type: 'object' },
          projectMarkers: { type: 'array', items: { type: 'string' } },
          capabilities: { type: 'object' },
          adapter: {
            type: ['string', 'null'],
            description: 'Generic harness adapter identifier (preferred over deprecated rulebookAdapter).',
          },
          metadata: {
            type: ['object', 'null'],
            description: 'Optional harness-specific metadata map.',
          },
          rulebookAdapter: {
            type: ['string', 'null'],
            deprecated: true,
            description:
              'DEPRECATED: Consumer-specific adapter name; use generic "adapter" and "metadata" instead. Retained for backward compatibility.',
          },
        },
      },
    },
    errors: [
      { code: 'UNAVAILABLE', summary: 'Catalog contributor unavailable; healthy contributors continue.', retryable: true },
    ],
    operations: {
      'list-definitions': {
        required: true,
        summary: 'Return one or more HarnessDefinition records contributed by this provider.',
        errors: ['UNAVAILABLE'],
        inputSchema: { type: 'object', properties: {} },
        outputSchema: {
          type: 'object',
          required: ['definitions'],
          properties: {
            definitions: {
              type: 'array',
              items: {
                title: 'HarnessDefinition',
                type: 'object',
                required: ['id', 'name'],
                additionalProperties: true,
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  vendor: { type: 'string' },
                  binaries: { type: 'array', items: { type: 'string' } },
                  globalPaths: { type: 'object' },
                  projectMarkers: { type: 'array', items: { type: 'string' } },
                  capabilities: { type: 'object' },
                  adapter: {
                    type: ['string', 'null'],
                    description: 'Generic harness adapter identifier (preferred over deprecated rulebookAdapter).',
                  },
                  metadata: {
                    type: ['object', 'null'],
                    description: 'Optional harness-specific metadata map.',
                  },
                  rulebookAdapter: {
                    type: ['string', 'null'],
                    deprecated: true,
                    description:
                      'DEPRECATED: Consumer-specific adapter name; use generic "adapter" and "metadata" instead. Retained for backward compatibility.',
                  },
                },
              },
            },
          },
        },
      },
    },
    stateProjection: {
      description: 'Static JSON contributors expose definitions directly under static["list-definitions"].definitions[].',
      fields: {
        staticDefinitions: 'Static JSON array under static["list-definitions"].definitions',
      },
      operations: {
        'list-definitions': {
          source: 'static',
          strategy: 'direct',
          resultField: 'definitions',
        },
      },
    },
    events: [],
    referenceImplementations: {
      providers: ['community static contributors'],
      consumers: ['ryanhelms/harness-detection'],
    },
    related: ['harness-discovery@1', 'collection-extension-point'],
    aiHints: {
      constructorRecipe:
        'Contributors drop a zero-code static descriptor under ~/.config/harness-spi/contracts/harness-catalog@1/providers/<id>.json with static["list-definitions"].definitions[]. Consumers invoke invokeCollection("harness-catalog@1", "list-definitions") and merge deterministically.',
      invariants: [
        'Each contributed definition MUST have a unique kebab-case id and human-readable name.',
        'Consumers MUST isolate malformed contributors without failing healthy contributors.',
      ],
    },
  },
  {
    id: 'context-provider@1',
    name: 'Session Context Provider',
    version: '1.0.0',
    spiVersion: '0.2',
    cardinality: 'collection',
    failMode: 'fail-open',
    allowWorkspaceStatic: true,
    summary:
      'Multi-plugin extension point for contributing token-budgeted workspace and domain context blocks on SessionStart.',
    tags: ['context', 'session-start', 'collection', 'tokens', 'enrichment', 'rag'],
    synonyms: ['inject session context', 'startup context', 'workspace facts', 'memory enrichment'],
    supportedTransports: ['static', 'state', 'exec', 'ipc', 'injected'],
    features: {
      required: ['collect'],
      optional: ['budget-aware'],
    },
    models: {
      ContextItem: {
        kind: 'struct',
        type: 'object',
        required: ['id', 'markdown'],
        properties: {
          id: { type: 'string' },
          priority: { type: 'number' },
          tokens: { type: 'integer' },
          markdown: { type: 'string' },
        },
      },
    },
    errors: [
      { code: 'INVALID_PARAMS', summary: 'Invalid maxTokens or workspace root parameter.', retryable: false },
      { code: 'UNAVAILABLE', summary: 'Context contributor unavailable; healthy contributors continue.', retryable: true },
    ],
    operations: {
      collect: {
        required: true,
        summary: 'Collect ranked markdown context snippets within an optional token budget.',
        errors: ['INVALID_PARAMS', 'UNAVAILABLE'],
        inputSchema: {
          type: 'object',
          properties: {
            repoRoot: { type: ['string', 'null'] },
            harness: { type: ['string', 'null'] },
            maxTokens: { type: 'integer', default: 2000 },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['items'],
          properties: {
            items: {
              type: 'array',
              items: { $ref: '#/models/ContextItem' },
            },
          },
        },
      },
    },
    stateProjection: {
      description: 'Static/state contributors can project precomputed context items directly via static["collect"].items[].',
      fields: {
        staticItems: 'Precomputed array under static["collect"].items',
      },
      operations: {
        collect: {
          source: 'static',
          strategy: 'direct',
          resultField: 'items',
        },
      },
    },
    events: [],
    referenceImplementations: { providers: [], consumers: [] },
    related: ['collection-extension-point'],
    aiHints: {
      constructorRecipe:
        'Invoke via invokeCollection("context-provider@1", "collect", { repoRoot, harness, maxTokens }), sort merged items by priority descending, and truncate cleanly to maxTokens.',
      invariants: ['Never include secrets or credentials in context markdown blocks.'],
    },
  },
  {
    id: 'agent-messaging@1',
    name: 'Agent Messaging Transport',
    version: '1.1.0',
    spiVersion: '0.2',
    cardinality: 'singleton',
    failMode: 'fail-open',
    allowWorkspaceStatic: false,
    summary:
      'Decoupled inter-agent messaging interface bridging local IPC daemons (e.g., agent-bus / NATS), webhooks, or custom queues without coupling orchestrators to a specific bus.',
    tags: ['messaging', 'ipc', 'unix-socket', 'agent-bus', 'nats', 'swarm', 'events', 'rooms', 'peers', 'ack', 'webhook'],
    synonyms: ['send agent message', 'inter-agent communication', 'inbox', 'room bus', 'rooms', 'peers', 'ack', 'webhook verify'],
    supportedTransports: ['ipc', 'exec', 'hybrid', 'injected'],
    features: {
      required: ['status', 'send'],
      optional: ['inbox', 'watch-events', 'rooms', 'peers', 'ack', 'webhook-verify'],
    },
    models: {
      AgentMessage: {
        kind: 'struct',
        type: 'object',
        additionalProperties: true,
        properties: {
          id: { type: 'string' },
          from: { type: 'string' },
          to: { type: 'string' },
          room: { type: ['string', 'null'] },
          body: { type: 'string' },
          correlationId: { type: ['string', 'null'] },
          timestamp: { type: 'string' },
        },
      },
      AgentMessagingRoom: {
        kind: 'struct',
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string' },
          name: { type: ['string', 'null'] },
          topic: { type: ['string', 'null'] },
          memberCount: { type: ['integer', 'null'] },
          members: { type: 'array', items: { type: 'string' } },
          createdAt: { type: ['string', 'null'] },
        },
      },
      AgentMessagingPeerStatus: {
        kind: 'closed-enum',
        type: 'string',
        enum: ['online', 'idle', 'offline', 'unknown'],
      },
      AgentMessagingPeer: {
        kind: 'struct',
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string' },
          name: { type: ['string', 'null'] },
          harness: { type: ['string', 'null'] },
          status: { $ref: '#/models/AgentMessagingPeerStatus' },
          rooms: { type: 'array', items: { type: 'string' } },
          lastSeenAt: { type: ['string', 'null'] },
        },
      },
    },
    errors: [
      { code: 'INVALID_PARAMS', summary: 'Invalid recipient, messageId, or webhook signature payload.', retryable: false },
      { code: 'UNAVAILABLE', summary: 'Messaging bus daemon or IPC socket is unreachable.', retryable: true },
      { code: 'PERMISSION_DENIED', summary: 'Caller is not authorized to access the target room or verify secret.', retryable: false },
      { code: 'TIMEOUT', summary: 'Messaging bus round-trip timed out.', retryable: true },
    ],
    operations: {
      status: {
        required: true,
        summary: 'Check messaging transport connectivity and active identity.',
        errors: ['UNAVAILABLE'],
        inputSchema: { type: 'object', properties: {} },
        outputSchema: {
          type: 'object',
          required: ['connected'],
          properties: { connected: { type: 'boolean' }, identity: { type: ['string', 'null'] }, transport: { type: 'string' } },
        },
      },
      send: {
        required: true,
        summary: 'Deliver a structured message to a recipient agent or room.',
        errors: ['INVALID_PARAMS', 'UNAVAILABLE', 'TIMEOUT'],
        inputSchema: {
          type: 'object',
          required: ['to', 'body'],
          properties: {
            to: { type: 'string' },
            room: { type: ['string', 'null'] },
            body: { type: 'string' },
            correlationId: { type: ['string', 'null'] },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['delivered'],
          properties: { delivered: { type: 'boolean' }, messageId: { type: ['string', 'null'] } },
        },
      },
      inbox: {
        required: false,
        feature: 'inbox',
        summary: 'Read pending messages for the current identity.',
        errors: ['UNSUPPORTED_OP', 'UNAVAILABLE'],
        inputSchema: { type: 'object', properties: { limit: { type: 'integer', default: 20 } } },
        outputSchema: {
          type: 'object',
          required: ['messages'],
          properties: { messages: { type: 'array', items: { $ref: '#/models/AgentMessage' } } },
        },
      },
      rooms: {
        required: false,
        feature: 'rooms',
        summary: 'List active messaging rooms/channels and their membership metadata.',
        errors: ['UNSUPPORTED_OP', 'UNAVAILABLE'],
        inputSchema: {
          title: 'AgentMessagingRoomsParams',
          type: 'object',
          properties: {
            includeArchived: { type: 'boolean', default: false },
            limit: { type: 'integer', minimum: 1, default: 50 },
          },
        },
        outputSchema: {
          title: 'AgentMessagingRoomsResult',
          type: 'object',
          required: ['rooms'],
          properties: {
            rooms: {
              type: 'array',
              items: { $ref: '#/models/AgentMessagingRoom' },
            },
          },
        },
      },
      peers: {
        required: false,
        feature: 'peers',
        summary: 'Discover active peer agents/sessions registered on the messaging transport.',
        errors: ['UNSUPPORTED_OP', 'UNAVAILABLE'],
        inputSchema: {
          title: 'AgentMessagingPeersParams',
          type: 'object',
          properties: {
            room: { type: ['string', 'null'] },
            status: { enum: ['online', 'idle', 'offline', 'all'], default: 'online' },
            limit: { type: 'integer', minimum: 1, default: 100 },
          },
        },
        outputSchema: {
          title: 'AgentMessagingPeersResult',
          type: 'object',
          required: ['peers'],
          properties: {
            peers: {
              type: 'array',
              items: { $ref: '#/models/AgentMessagingPeer' },
            },
          },
        },
      },
      ack: {
        required: false,
        feature: 'ack',
        summary: 'Acknowledge or mark a received message as handled so it is not redelivered.',
        errors: ['INVALID_PARAMS', 'UNSUPPORTED_OP', 'UNAVAILABLE'],
        inputSchema: {
          title: 'AgentMessagingAckParams',
          type: 'object',
          required: ['messageId'],
          properties: {
            messageId: { type: 'string', minLength: 1 },
            identity: { type: ['string', 'null'] },
            status: { enum: ['handled', 'rejected', 'deferred'], default: 'handled' },
            note: { type: ['string', 'null'] },
          },
        },
        outputSchema: {
          title: 'AgentMessagingAckResult',
          type: 'object',
          required: ['acknowledged', 'messageId'],
          properties: {
            acknowledged: { type: 'boolean' },
            messageId: { type: 'string' },
            acknowledgedAt: { type: ['string', 'null'] },
          },
        },
      },
      'webhook-verify': {
        required: false,
        feature: 'webhook-verify',
        summary: 'Verify an inbound messaging webhook payload signature and replay timestamp window.',
        errors: ['INVALID_PARAMS', 'PERMISSION_DENIED', 'UNSUPPORTED_OP'],
        inputSchema: {
          title: 'AgentMessagingWebhookVerifyParams',
          type: 'object',
          required: ['payload', 'signature'],
          properties: {
            payload: { type: 'string', description: 'Raw serialized webhook request body.' },
            signature: { type: 'string', description: 'Signature header value (e.g. sha256=<hex>).' },
            timestamp: { type: ['string', 'null'], description: 'Optional timestamp header value for replay-skew protection.' },
            headers: {
              type: 'object',
              additionalProperties: { type: 'string' },
              description: 'Optional normalized lowercase HTTP headers.',
            },
            secretRef: {
              type: ['string', 'null'],
              description: 'Optional secret alias or endpoint key when verifying multiple webhook sources.',
            },
            maxSkewSeconds: { type: 'integer', minimum: 0, default: 300 },
          },
        },
        outputSchema: {
          title: 'AgentMessagingWebhookVerifyResult',
          type: 'object',
          required: ['valid'],
          properties: {
            valid: { type: 'boolean' },
            reason: { type: ['string', 'null'] },
            verifiedAt: { type: ['string', 'null'] },
            keyId: { type: ['string', 'null'] },
          },
        },
      },
    },
    stateProjection: {
      description: 'Status and cached inbox projections may optionally be served via atomic state files when daemon IPC is paired with hybrid transport.',
      fields: {
        registryFile: 'Optional path to status/identity snapshot JSON',
      },
      operations: {
        status: {
          source: 'registryFile',
          strategy: 'direct',
        },
      },
    },
    events: [
      {
        type: 'message.received',
        summary: 'A new inbound message arrived for a subscribed agent.',
        payload: {
          type: 'object',
          required: ['id', 'from'],
          properties: {
            id: { type: 'string' },
            from: { type: 'string' },
            room: { type: 'string' },
            body: { type: 'string' },
          },
        },
      },
    ],
    referenceImplementations: { providers: ['ryanhelms/agent-bus'], consumers: ['ryanhelms/northstar'] },
    related: ['singleton-di', 'hybrid-state-exec-ipc', 'typed-pubsub-suppression'],
    aiHints: {
      constructorRecipe:
        'Prefer Unix domain socket IPC (or mcp-bridge) for sub-10ms daemon delivery, falling back to exec when resident daemon is inactive.',
      invariants: ['Use correlationId to pair request/reply flows across asynchronous deliveries.'],
    },
  },
  {
    id: 'voice-profile@0.1',
    name: 'AI Voice & Style Profile',
    version: '0.1.0',
    spiVersion: '0.2',
    status: 'experimental',
    cardinality: 'singleton',
    failMode: 'fail-open',
    allowWorkspaceStatic: true,
    summary:
      'Pluggable AI communication voice, tone, pace, and readability contract enabling hot-swappable writing standards such as ISO 24495-1 Plain Language, ASD-STE100 Simplified Technical English, Executive BLUF, and W3C COGA Clear Language.',
    tags: [
      'voice',
      'tone',
      'pace',
      'plain-language',
      'iso-24495',
      'asd-ste100',
      'bluf',
      'w3c-coga',
      'style',
      'readability',
      'accessibility',
    ],
    synonyms: [
      'ai voice',
      'writing standard',
      'plain english',
      'simplified technical english',
      'asdste100',
      'output style',
      'tone and pace',
      'clear language',
    ],
    supportedTransports: ['static', 'exec', 'ipc', 'hybrid', 'injected'],
    features: {
      required: ['get-profile', 'render-directives'],
      optional: ['transform-text', 'audit-text'],
    },
    models: {
      VoicePace: {
        kind: 'open-enum',
        enumKind: 'open',
        type: 'string',
        enum: ['brisk', 'measured', 'deliberate', 'relaxed'],
        description: 'Open-extensible cadence for prose output.',
      },
      VoiceJargonPolicy: {
        kind: 'open-enum',
        enumKind: 'open',
        type: 'string',
        enum: ['ban-unless-defined', 'controlled-dictionary', 'plain-everyday', 'domain-precise'],
        description: 'Open-extensible policy governing domain jargon and controlled vocabularies.',
      },
      VoiceAuditSeverity: {
        kind: 'closed-enum',
        type: 'string',
        enum: ['info', 'warn', 'error'],
        description: 'Severity level for voice readability audit violations.',
      },
      VoiceProfileSpec: {
        kind: 'struct',
        type: 'object',
        required: [
          'profileId',
          'name',
          'standard',
          'tone',
          'pace',
          'readingGradeTarget',
          'maxSentenceWords',
          'activeVoiceRequired',
          'jargonPolicy',
          'formattingRules',
          'principles',
        ],
        properties: {
          profileId: { type: 'string' },
          name: { type: 'string' },
          standard: { type: 'string' },
          version: { type: 'string' },
          tone: { type: 'string' },
          pace: { $ref: '#/models/VoicePace' },
          readingGradeTarget: { type: 'number' },
          maxSentenceWords: { type: 'integer' },
          activeVoiceRequired: { type: 'boolean' },
          jargonPolicy: { $ref: '#/models/VoiceJargonPolicy' },
          formattingRules: { type: 'array', items: { type: 'string' } },
          principles: { type: 'array', items: { type: 'string' } },
        },
      },
      VoiceDirectivesResult: {
        kind: 'struct',
        type: 'object',
        required: ['profileId', 'standard', 'systemPrompt', 'doRules', 'dontRules', 'checklist'],
        properties: {
          profileId: { type: 'string' },
          standard: { type: 'string' },
          systemPrompt: { type: 'string' },
          doRules: { type: 'array', items: { type: 'string' } },
          dontRules: { type: 'array', items: { type: 'string' } },
          checklist: { type: 'array', items: { type: 'string' } },
        },
      },
      VoiceTextMetrics: {
        kind: 'struct',
        type: 'object',
        required: [
          'wordCountBefore',
          'wordCountAfter',
          'sentenceCountBefore',
          'sentenceCountAfter',
          'avgSentenceWordsBefore',
          'avgSentenceWordsAfter',
          'estimatedGradeBefore',
          'estimatedGradeAfter',
          'readingTimeSecAfter',
        ],
        properties: {
          wordCountBefore: { type: 'integer' },
          wordCountAfter: { type: 'integer' },
          sentenceCountBefore: { type: 'integer' },
          sentenceCountAfter: { type: 'integer' },
          avgSentenceWordsBefore: { type: 'number' },
          avgSentenceWordsAfter: { type: 'number' },
          estimatedGradeBefore: { type: 'number' },
          estimatedGradeAfter: { type: 'number' },
          readingTimeSecAfter: { type: 'number' },
        },
      },
      VoiceTransformResult: {
        kind: 'struct',
        type: 'object',
        required: ['profileId', 'standard', 'originalText', 'transformedText', 'appliedRules', 'metrics'],
        properties: {
          profileId: { type: 'string' },
          standard: { type: 'string' },
          originalText: { type: 'string' },
          transformedText: { type: 'string' },
          appliedRules: { type: 'array', items: { type: 'string' } },
          metrics: { $ref: '#/models/VoiceTextMetrics' },
        },
      },
      VoiceAuditViolation: {
        kind: 'struct',
        type: 'object',
        required: ['ruleId', 'severity', 'message'],
        properties: {
          ruleId: { type: 'string' },
          severity: { $ref: '#/models/VoiceAuditSeverity' },
          message: { type: 'string' },
          excerpt: { type: 'string' },
          suggestion: { type: 'string' },
        },
      },
      VoiceAuditMetrics: {
        kind: 'struct',
        type: 'object',
        required: ['wordCount', 'sentenceCount', 'avgSentenceWords', 'maxSentenceWordsFound', 'estimatedGrade'],
        properties: {
          wordCount: { type: 'integer' },
          sentenceCount: { type: 'integer' },
          avgSentenceWords: { type: 'number' },
          maxSentenceWordsFound: { type: 'integer' },
          estimatedGrade: { type: 'number' },
        },
      },
      VoiceAuditResult: {
        kind: 'struct',
        type: 'object',
        required: ['profileId', 'standard', 'score', 'passed', 'violations', 'metrics'],
        properties: {
          profileId: { type: 'string' },
          standard: { type: 'string' },
          score: { type: 'number' },
          passed: { type: 'boolean' },
          violations: { type: 'array', items: { $ref: '#/models/VoiceAuditViolation' } },
          metrics: { $ref: '#/models/VoiceAuditMetrics' },
        },
      },
    },
    errors: [
      { code: 'INVALID_PARAMS', summary: 'Missing or invalid text parameter for transform-text/audit-text.', retryable: false },
      { code: 'UNSUPPORTED_OP', summary: 'Optional transform-text or audit-text operation is not implemented.', retryable: false },
    ],
    operations: {
      'get-profile': {
        required: true,
        summary: 'Return structured metadata, tone, pace, reading-grade target, and normative principles for this voice profile.',
        errors: ['UNAVAILABLE'],
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { $ref: '#/models/VoiceProfileSpec' },
      },
      'render-directives': {
        required: true,
        summary: 'Generate ready-to-inject AI system prompt instructions, do/don’t rules, and review checklist tailored to audience and channel.',
        errors: ['INVALID_PARAMS'],
        inputSchema: {
          type: 'object',
          properties: {
            audience: { type: 'string', default: 'general' },
            channel: { enum: ['chat', 'cli', 'docs', 'speech', 'email'], default: 'chat' },
            task: { type: 'string' },
            intensity: { type: 'number', default: 1.0 },
          },
        },
        outputSchema: { $ref: '#/models/VoiceDirectivesResult' },
      },
      'transform-text': {
        required: false,
        feature: 'transform-text',
        summary: 'Deterministically rewrite and structure input prose into this voice profile and return before/after readability metrics.',
        errors: ['INVALID_PARAMS', 'UNSUPPORTED_OP'],
        inputSchema: {
          type: 'object',
          required: ['text'],
          properties: {
            text: { type: 'string' },
            audience: { type: 'string', default: 'general' },
            contentType: { enum: ['procedural', 'descriptive', 'summary', 'general'], default: 'general' },
          },
        },
        outputSchema: { $ref: '#/models/VoiceTransformResult' },
      },
      'audit-text': {
        required: false,
        feature: 'audit-text',
        summary: 'Score prose conformance against this voice standard and report concrete rule violations with replacement suggestions.',
        errors: ['INVALID_PARAMS', 'UNSUPPORTED_OP'],
        inputSchema: {
          type: 'object',
          required: ['text'],
          properties: {
            text: { type: 'string' },
            contentType: { enum: ['procedural', 'descriptive', 'summary', 'general'], default: 'general' },
          },
        },
        outputSchema: { $ref: '#/models/VoiceAuditResult' },
      },
    },
    stateProjection: {
      description: 'Static voice profiles can serve get-profile and render-directives directly from static JSON without spawning a subprocess.',
      fields: {
        staticProfile: 'Precomputed profile JSON under static["get-profile"]',
      },
      operations: {
        'get-profile': { source: 'static', strategy: 'direct' },
        'render-directives': { source: 'static', strategy: 'direct' },
      },
    },
    events: [
      {
        type: 'profile.updated',
        summary: 'Active voice profile rules or glossary definitions changed.',
        payload: {
          type: 'object',
          required: ['profileId', 'standard'],
          properties: {
            profileId: { type: 'string' },
            standard: { type: 'string' },
          },
        },
      },
    ],
    referenceImplementations: {
      providers: [
        'ryanhelms/harness-spi (iso-24495-plain-english)',
        'ryanhelms/harness-spi (asd-ste100)',
        'ryanhelms/harness-spi (executive-bluf)',
        'ryanhelms/harness-spi (w3c-coga-clear)',
      ],
      consumers: ['Harness SPI Studio Playground', 'AI coding harnesses & prompt compilers'],
    },
    related: ['singleton-di', 'context-provider@1'],
    aiHints: {
      constructorRecipe:
        'Use HarnessSpiClient.builder().build().singleton("voice-profile@0.1") to load the active voice profile or render system prompt directives without hardcoding a specific writing standard. Swap between iso-24495-plain-english, asd-ste100, executive-bluf, and w3c-coga-clear via user bindings or Studio Playground.',
      invariants: [
        'Keep voice-profile@0.1 fail-open so harnesses continue emitting output even when no voice provider is installed.',
        'Always expose deterministic get-profile and render-directives responses; advertise transform-text and audit-text in features[] when implemented.',
      ],
    },
  },
];
