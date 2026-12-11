// Canonical JSON Schemas for Harness SPI v0.2 (backward-compatible with v0.1).
const EPOCH_CONTRACT_PATTERN =
  '^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|local|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)/)?[a-z][a-z0-9-]{1,62}@(?:[1-9][0-9]*|0\\.(?:0|[1-9][0-9]*))$';
const SEMVER_PATTERN =
  '^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-((?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9]\\d*|\\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?$';

export interface JsonSchemaEntry {
  readonly $schema: string;
  readonly $id: string;
  readonly title: string;
  readonly type: string;
  readonly required?: readonly string[];
  readonly properties: Record<string, unknown>;
}

export const SCHEMAS: Record<string, JsonSchemaEntry> = {
  'provider-descriptor': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/provider-descriptor.schema.json',
    title: 'Harness SPI Provider Descriptor',
    type: 'object',
    required: ['spiVersion', 'contract', 'id', 'transport'],
    properties: {
      spiVersion: { enum: ['0.1', '0.2'] },
      contract: { type: 'string', pattern: EPOCH_CONTRACT_PATTERN },
      contractVersion: {
        type: 'string',
        pattern: SEMVER_PATTERN,
        description:
          'Exact SemVer contract revision implemented by this provider (defaults to <major>.0.0 or 0.<minor>.0 on legacy v0.1 descriptors).',
      },
      contractUri: {
        type: 'string',
        description: 'Optional explicit authoritative Contract URI (https://, file://, or spi://) overriding default channel resolution.',
      },
      id: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' },
      name: { type: 'string' },
      version: { type: 'string' },
      enabled: { type: 'boolean', default: true },
      priority: { type: 'number', default: 100 },
      stage: { type: 'string', default: 'default' },
      features: { type: 'array', items: { type: 'string' } },
      transport: { enum: ['static', 'state', 'exec', 'ipc', 'hybrid'] },
      static: { type: 'object' },
      state: { type: 'object' },
      exec: {
        type: 'object',
        required: ['command'],
        properties: {
          command: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } },
          timeoutMs: { type: 'integer', minimum: 100 },
          env: { type: 'object' },
        },
      },
      ipc: {
        type: 'object',
        required: ['protocol'],
        properties: {
          protocol: { enum: ['unix', 'pipe', 'http', 'https', 'mcp-bridge'] },
          socketPath: { type: 'string' },
          pipeName: { type: 'string' },
          endpoint: { type: 'string' },
          tokenFile: { type: 'string' },
          allowRemoteHttps: { type: 'boolean' },
          command: { type: 'string' },
          args: { type: 'array', items: { type: 'string' } },
          opToolMap: { type: 'object' },
          timeoutMs: { type: 'integer', minimum: 100 },
        },
      },
      transports: { type: 'object' },
      opRouting: { type: 'object' },
      health: { type: 'object' },
      metadata: { type: 'object' },
    },
  },
  bindings: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/bindings.schema.json',
    title: 'Harness SPI User Global Bindings',
    type: 'object',
    required: ['spiVersion', 'contracts'],
    properties: {
      spiVersion: { enum: ['0.1', '0.2'] },
      contracts: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          properties: {
            mode: { enum: ['singleton', 'collection', 'pipeline'] },
            provider: { type: 'string' },
            contractRange: { type: 'string', description: 'Optional SemVer range constraint (e.g. "^1.1.0", "~0.2.1").' },
            order: { type: 'array', items: { type: 'string' } },
            disabled: { type: 'array', items: { type: 'string' } },
            failMode: { enum: ['fail-open', 'fail-closed'] },
          },
        },
      },
    },
  },
  'workspace-bindings': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/workspace-bindings.schema.json',
    title: 'Harness SPI Workspace Bindings (ID-Only Untrusted Repo Safe)',
    type: 'object',
    required: ['spiVersion'],
    properties: {
      spiVersion: { enum: ['0.1', '0.2'] },
      bindings: {
        type: 'object',
        additionalProperties: {
          type: 'object',
          additionalProperties: false,
          properties: {
            preferred: { type: 'array', items: { type: 'string' } },
            provider: { type: 'string' },
            contractRange: { type: 'string', description: 'Optional SemVer range constraint for workspace provider resolution.' },
            order: { type: 'array', items: { type: 'string' } },
            disabled: { type: 'array', items: { type: 'string' } },
            require: { type: 'array', items: { type: 'string' } },
            allowFallback: { type: 'boolean' },
          },
        },
      },
      recommendedProviders: {
        type: 'array',
        items: {
          type: 'object',
          required: ['contract', 'id'],
          properties: {
            contract: { type: 'string' },
            contractRange: { type: 'string' },
            id: { type: 'string' },
            installHint: { type: 'string' },
          },
        },
      },
    },
  },
  capabilities: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/capabilities.schema.json',
    title: 'Harness SPI Plugin capabilities.json Manifest',
    type: 'object',
    required: ['spiVersion', 'plugin', 'version'],
    properties: {
      spiVersion: { enum: ['0.1', '0.2'] },
      plugin: { type: 'string' },
      version: { type: 'string' },
      catalog: { type: 'string' },
      provides: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            contract: { type: 'string', pattern: EPOCH_CONTRACT_PATTERN },
            contractVersion: { type: 'string', pattern: SEMVER_PATTERN },
            contractUri: { type: 'string' },
            id: { type: 'string' },
          },
        },
      },
      consumes: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            contract: { type: 'string', pattern: EPOCH_CONTRACT_PATTERN },
            contractRange: { type: 'string' },
            contractUri: { type: 'string' },
          },
        },
      },
      subscribes: { type: 'array', items: { type: 'object' } },
    },
  },
  'wire-envelope': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/wire-envelope.schema.json',
    title: 'Harness SPI Wire Request & Response Envelope',
    type: 'object',
    properties: {
      request: {
        type: 'object',
        required: ['spi', 'id', 'contract', 'op'],
        properties: {
          spi: { enum: ['0.1', '0.2'] },
          id: { type: 'string' },
          contract: { type: 'string', pattern: EPOCH_CONTRACT_PATTERN },
          contractVersion: { type: 'string', pattern: SEMVER_PATTERN },
          op: { type: 'string' },
          params: { type: 'object' },
          context: { type: 'object' },
        },
      },
      response: {
        type: 'object',
        required: ['spi', 'id', 'ok', 'provider'],
        properties: {
          spi: { enum: ['0.1', '0.2'] },
          id: { type: 'string' },
          ok: { type: 'boolean' },
          provider: { type: 'string' },
          result: {},
          error: {
            type: 'object',
            required: ['code', 'message'],
            properties: {
              code: {
                enum: [
                  'INVALID_REQUEST',
                  'INVALID_PARAMS',
                  'UNSUPPORTED_OP',
                  'TIMEOUT',
                  'UNAVAILABLE',
                  'PERMISSION_DENIED',
                  'SCHEMA_MISMATCH',
                  'INTERNAL',
                ],
              },
              message: { type: 'string' },
              retryable: { type: 'boolean' },
            },
          },
          meta: { type: 'object' },
        },
      },
    },
  },
  'event-envelope': {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/event-envelope.schema.json',
    title: 'Harness SPI CloudEvents-Shaped Capability Event',
    type: 'object',
    required: ['spi', 'id', 'contract', 'type', 'source', 'time'],
    properties: {
      spi: { enum: ['0.1', '0.2'] },
      id: { type: 'string' },
      contract: { type: 'string', pattern: EPOCH_CONTRACT_PATTERN },
      contractVersion: { type: 'string', pattern: SEMVER_PATTERN },
      type: { type: 'string' },
      source: { type: 'string' },
      time: { type: 'string' },
      subject: { type: ['string', 'null'] },
      correlationId: { type: ['string', 'null'] },
      data: { type: 'object' },
    },
  },
  subscription: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/subscription.schema.json',
    title: 'Harness SPI Contract Event Subscription',
    type: 'object',
    required: ['spiVersion', 'id', 'contract', 'events', 'delivery'],
    properties: {
      spiVersion: { enum: ['0.1', '0.2'] },
      id: { type: 'string' },
      contract: { type: 'string', pattern: EPOCH_CONTRACT_PATTERN },
      enabled: { type: 'boolean' },
      events: { type: 'array', items: { type: 'string' } },
      filter: { type: 'object' },
      delivery: { type: 'object' },
      debounceMs: { type: 'integer' },
      cooldownMs: { type: 'integer' },
    },
  },
  suppression: {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: '/v0.1/schemas/suppression.schema.json',
    title: 'Harness SPI Echo-Loop Suppression Token',
    type: 'object',
    required: ['spiVersion', 'contract', 'owner', 'expiresAt', 'subjects'],
    properties: {
      spiVersion: { enum: ['0.1', '0.2'] },
      contract: { type: 'string', pattern: EPOCH_CONTRACT_PATTERN },
      owner: { type: 'string' },
      createdAt: { type: 'integer' },
      expiresAt: { type: 'integer' },
      eventTypes: { type: 'array', items: { type: 'string' } },
      subjects: { type: 'array', items: { type: 'string' } },
    },
  },
};
