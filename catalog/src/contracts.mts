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
                  configDir: { type: 'string', description: 'Absolute or tilde-expanded configuration directory path.' },
                  adapter: {
                    type: 'string',
                    description: 'Generic harness adapter identifier (preferred over deprecated rulebookAdapter).',
                  },
                  metadata: {
                    type: 'object',
                    description: 'Optional provider or harness-specific metadata map.',
                  },
                  rulebookAdapter: {
                    type: ['string', 'null'],
                    deprecated: true,
                    description:
                      'DEPRECATED: Consumer-specific adapter name; use generic "adapter" and "metadata" instead. Retained for backward compatibility.',
                  },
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
                  adapter: {
                    type: 'string',
                    description: 'Generic harness adapter identifier (preferred over deprecated rulebookAdapter).',
                  },
                  metadata: {
                    type: 'object',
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
      rooms: {
        required: false,
        feature: 'rooms',
        summary: 'List active messaging rooms/channels and their membership metadata.',
        inputSchema: {
          type: 'object',
          properties: {
            includeArchived: { type: 'boolean', default: false },
            limit: { type: 'integer', minimum: 1, default: 50 },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['rooms'],
          properties: {
            rooms: {
              type: 'array',
              items: {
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
            },
          },
        },
      },
      peers: {
        required: false,
        feature: 'peers',
        summary: 'Discover active peer agents/sessions registered on the messaging transport.',
        inputSchema: {
          type: 'object',
          properties: {
            room: { type: ['string', 'null'] },
            status: { enum: ['online', 'idle', 'offline', 'all'], default: 'online' },
            limit: { type: 'integer', minimum: 1, default: 100 },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['peers'],
          properties: {
            peers: {
              type: 'array',
              items: {
                type: 'object',
                required: ['id'],
                properties: {
                  id: { type: 'string' },
                  name: { type: ['string', 'null'] },
                  harness: { type: ['string', 'null'] },
                  status: { enum: ['online', 'idle', 'offline', 'unknown'] },
                  rooms: { type: 'array', items: { type: 'string' } },
                  lastSeenAt: { type: ['string', 'null'] },
                },
              },
            },
          },
        },
      },
      ack: {
        required: false,
        feature: 'ack',
        summary: 'Acknowledge or mark a received message as handled so it is not redelivered.',
        inputSchema: {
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
        inputSchema: {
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
    events: [{ type: 'message.received', summary: 'A new inbound message arrived for a subscribed agent.' }],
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
    operations: {
      'get-profile': {
        required: true,
        summary: 'Return structured metadata, tone, pace, reading-grade target, and normative principles for this voice profile.',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: {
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
            pace: { type: 'string' },
            readingGradeTarget: { type: 'number' },
            maxSentenceWords: { type: 'integer' },
            activeVoiceRequired: { type: 'boolean' },
            jargonPolicy: { type: 'string' },
            formattingRules: { type: 'array', items: { type: 'string' } },
            principles: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      'render-directives': {
        required: true,
        summary: 'Generate ready-to-inject AI system prompt instructions, do/don’t rules, and review checklist tailored to audience and channel.',
        inputSchema: {
          type: 'object',
          properties: {
            audience: { type: 'string', default: 'general' },
            channel: { enum: ['chat', 'cli', 'docs', 'speech', 'email'], default: 'chat' },
            task: { type: 'string' },
            intensity: { type: 'number', default: 1.0 },
          },
        },
        outputSchema: {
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
      },
      'transform-text': {
        required: false,
        feature: 'transform-text',
        summary: 'Deterministically rewrite and structure input prose into this voice profile and return before/after readability metrics.',
        inputSchema: {
          type: 'object',
          required: ['text'],
          properties: {
            text: { type: 'string' },
            audience: { type: 'string', default: 'general' },
            contentType: { enum: ['procedural', 'descriptive', 'summary', 'general'], default: 'general' },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['profileId', 'standard', 'originalText', 'transformedText', 'appliedRules', 'metrics'],
          properties: {
            profileId: { type: 'string' },
            standard: { type: 'string' },
            originalText: { type: 'string' },
            transformedText: { type: 'string' },
            appliedRules: { type: 'array', items: { type: 'string' } },
            metrics: { type: 'object' },
          },
        },
      },
      'audit-text': {
        required: false,
        feature: 'audit-text',
        summary: 'Score prose conformance against this voice standard and report concrete rule violations with replacement suggestions.',
        inputSchema: {
          type: 'object',
          required: ['text'],
          properties: {
            text: { type: 'string' },
            contentType: { enum: ['procedural', 'descriptive', 'summary', 'general'], default: 'general' },
          },
        },
        outputSchema: {
          type: 'object',
          required: ['profileId', 'standard', 'score', 'passed', 'violations', 'metrics'],
          properties: {
            profileId: { type: 'string' },
            standard: { type: 'string' },
            score: { type: 'number' },
            passed: { type: 'boolean' },
            violations: { type: 'array', items: { type: 'object' } },
            metrics: { type: 'object' },
          },
        },
      },
    },
    events: [{ type: 'profile.updated', summary: 'Active voice profile rules or glossary definitions changed.' }],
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
