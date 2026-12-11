// Inaugural v0.1 Standard Capability Contracts — AI-optimized with aiHints, synonyms, schemas, features & events.
import type { ContractSpecification } from '../../lib/types.mts';

export const CONTRACTS: readonly ContractSpecification[] = [
  {
    id: 'harness-discovery@1',
    name: 'Harness Discovery',
    version: '1.0.0',
    spiVersion: '0.1',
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
    operations: {
      detect: {
        required: true,
        summary: 'Return detected harness IDs and per-harness config/adapter summaries for global or project scope.',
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
                type: 'object',
                properties: {
                  configDir: { type: 'string' },
                  adapter: { type: 'string' },
                  rulebookAdapter: { type: 'string' },
                  binaryVersion: { type: ['string', 'null'] },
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
        inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
        outputSchema: { type: 'object', required: ['harness'], properties: { harness: { type: ['object', 'null'] } } },
      },
      scan: {
        required: false,
        feature: 'scan',
        summary: 'Trigger a fresh live scan of global and/or workspace harnesses.',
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
    },
    events: [
      { type: 'instruction.changed', summary: 'A native harness instruction or modular rule file was created, modified, or deleted.' },
      { type: 'policy.changed', summary: 'A native harness executable policy file (e.g. .codex/rules/*.rules) changed.' },
      { type: 'harness.installed', summary: 'A new AI coding harness was detected on the machine.' },
      { type: 'harness.removed', summary: 'A previously detected harness is no longer present.' },
      { type: 'catalog.updated', summary: 'The provider updated its harness catalog.' },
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
    spiVersion: '0.1',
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
    operations: {
      'evaluate-command': {
        required: true,
        summary: 'Evaluate a shell command and return allow, ask, or deny verdict.',
        inputSchema: {
          type: 'object',
          required: ['command'],
          properties: {
            command: { type: 'string' },
            cwd: { type: ['string', 'null'] },
            harness: { type: ['string', 'null'] },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['decision'],
          properties: {
            decision: { enum: ['allow', 'ask', 'deny'] },
            reason: { type: ['string', 'null'] },
            ruleId: { type: ['string', 'null'] },
          },
        },
      },
      'evaluate-network': {
        required: false,
        feature: 'evaluate-network',
        summary: 'Evaluate an outbound URL or host access request.',
        inputSchema: {
          type: 'object',
          required: ['url'],
          properties: { url: { type: 'string' }, method: { type: 'string' }, harness: { type: ['string', 'null'] } },
        },
        outputSchema: {
          type: 'object',
          required: ['decision'],
          properties: { decision: { enum: ['allow', 'ask', 'deny'] }, reason: { type: ['string', 'null'] }, ruleId: { type: ['string', 'null'] } },
        },
      },
      'evaluate-file-write': {
        required: false,
        feature: 'evaluate-file-write',
        summary: 'Evaluate a file write/edit target path before execution.',
        inputSchema: {
          type: 'object',
          required: ['path'],
          properties: { path: { type: 'string' }, harness: { type: ['string', 'null'] } },
        },
        outputSchema: {
          type: 'object',
          required: ['decision'],
          properties: { decision: { enum: ['allow', 'ask', 'deny'] }, reason: { type: ['string', 'null'] }, ruleId: { type: ['string', 'null'] } },
        },
      },
    },
    events: [
      { type: 'verdict.denied', summary: 'A guard stage blocked an action.' },
      { type: 'verdict.escalated', summary: 'A guard stage escalated an action to user confirmation (ask).' },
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
    spiVersion: '0.1',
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
    operations: {
      'list-definitions': {
        required: true,
        summary: 'Return one or more HarnessDefinition records contributed by this provider.',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: {
          type: 'object',
          required: ['definitions'],
          properties: {
            definitions: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id', 'name'],
                properties: {
                  id: { type: 'string' },
                  name: { type: 'string' },
                  vendor: { type: 'string' },
                  binaries: { type: 'array', items: { type: 'string' } },
                  globalPaths: { type: 'object' },
                  projectMarkers: { type: 'array', items: { type: 'string' } },
                  capabilities: { type: 'object' },
                  rulebookAdapter: { type: ['string', 'null'] },
                },
              },
            },
          },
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
    spiVersion: '0.1',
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
    operations: {
      collect: {
        required: true,
        summary: 'Collect ranked markdown context snippets within an optional token budget.',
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
              items: {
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
          },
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
    version: '1.0.0',
    spiVersion: '0.1',
    cardinality: 'singleton',
    failMode: 'fail-open',
    allowWorkspaceStatic: false,
    summary:
      'Decoupled inter-agent messaging interface bridging local IPC daemons (e.g., agent-bus / NATS), webhooks, or custom queues without coupling orchestrators to a specific bus.',
    tags: ['messaging', 'ipc', 'unix-socket', 'agent-bus', 'nats', 'swarm', 'events'],
    synonyms: ['send agent message', 'inter-agent communication', 'inbox', 'room bus'],
    supportedTransports: ['ipc', 'exec', 'hybrid', 'injected'],
    features: {
      required: ['status', 'send'],
      optional: ['inbox', 'watch-events'],
    },
    operations: {
      status: {
        required: true,
        summary: 'Check messaging transport connectivity and active identity.',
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
        inputSchema: { type: 'object', properties: { limit: { type: 'integer', default: 20 } } },
        outputSchema: { type: 'object', required: ['messages'], properties: { messages: { type: 'array', items: { type: 'object' } } } },
      },
    },
    events: [{ type: 'message.received', summary: 'A new inbound message arrived for a subscribed agent.' }],
    referenceImplementations: { providers: ['ryanhelms/agent-bus'], consumers: ['ryanhelms/northstar'] },
    related: ['singleton-di', 'hybrid-state-exec-ipc', 'typed-pubsub-suppression'],
    aiHints: {
      constructorRecipe:
        'Prefer Unix domain socket IPC (or mcp-bridge) for sub-10ms daemon delivery, falling back to exec when resident daemon is inactive.',
      invariants: ['Use correlationId to pair request/reply flows across asynchronous deliveries.'],
    },
  },
];
