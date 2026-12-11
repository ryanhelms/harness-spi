// Ultra-Thin Harness SPI SDK MCP Server + SEP-1865 MCP Apps Visual Studio (ui://harness-spi/studio.html).
// Strict MCP -> CLI -> HTTP contract chain: 100% of tool logic delegates to runCliAction() in cli-core.mjs.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { runCliAction } from './cli-core.mjs';

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PKG = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8'));
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const STUDIO_RESOURCE_URI = 'ui://harness-spi/studio.html';
export const MCP_APP_MIME = 'text/html;profile=mcp-app';

const INLINE_UI = { ui: { resourceUri: STUDIO_RESOURCE_URI } };
const STUDIO_PANE_UI = {
  ui: { resourceUri: STUDIO_RESOURCE_URI },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'aux_pane', title: 'Harness SPI Studio' },
      { type: 'global', title: 'Harness SPI Studio' },
    ],
  },
};
const APP_ONLY_META = { ui: { visibility: ['app'] } };

function loadStudioHtml(env = process.env) {
  const overridePath = env.HARNESS_SPI_STUDIO_HTML;
  const target = overridePath ? path.resolve(overridePath) : path.join(PLUGIN_ROOT, 'assets', 'studio.html');
  if (!fs.existsSync(target)) {
    return '<!doctype html><html><body><h2>Harness SPI Studio</h2><p>Run npm run build:studio to generate studio.html.</p></body></html>';
  }
  return fs.readFileSync(target, 'utf8');
}

function buildTools(defaultCwd, env) {
  const ctx = { env, cwd: defaultCwd };

  return [
    {
      name: 'spi_open_studio',
      title: 'Harness SPI Studio',
      description:
        'Open the interactive Harness SPI Visual Studio (Contract & Base-Object Explorer, Live IoC Graph Visualizer, Visual Plugin Constructor, and TCK Runner). All arguments are optional.',
      _meta: STUDIO_PANE_UI,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tab: { type: 'string', enum: ['explorer', 'graph', 'constructor', 'tck'], description: 'Initial Studio tab.' },
          contract: { type: 'string', description: 'Optional contract ID to focus.' },
          workspace: { type: 'string', description: 'Optional workspace path.' },
        },
      },
      handler: async (a) => {
        const [catalog, providers] = await Promise.all([
          runCliAction('catalog.discover', {}, ctx),
          runCliAction('providers.list', { workspace: a.workspace }, ctx),
        ]);
        const explain = await runCliAction('explain', { contract: a.contract || null, workspace: a.workspace }, ctx);
        return {
          view: a.tab || 'explorer',
          focusContract: a.contract || catalog.contracts?.[0]?.id || 'harness-discovery@1',
          catalog,
          providers,
          explain,
        };
      },
    },
    {
      name: 'spi_catalog_discover',
      title: 'Discover Harness SPI Catalog',
      description:
        'Discover configured HTTP and/or local Harness SPI framework catalogs (/.well-known/harness-spi.json), listing available contracts, base objects, design patterns, and SHA-256 integrity status.',
      _meta: INLINE_UI,
      inputSchema: { type: 'object', additionalProperties: false, properties: {} },
      handler: async () => ({
        view: 'explorer',
        catalog: await runCliAction('catalog.discover', {}, ctx),
      }),
    },
    {
      name: 'spi_search',
      title: 'Search Harness SPI Framework',
      description:
        'AI-optimized faceted BM25 search across contracts, polyglot base objects, design patterns, schemas, templates, and TCK suites (uses HTTP /v0.1/search with automatic offline BM25 cache fallback).',
      _meta: INLINE_UI,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          q: { type: 'string', description: 'Search query (e.g. "harness discovery", "policy guard pipeline", "python exec provider").' },
          kind: { type: 'string', enum: ['contract', 'base-object', 'pattern', 'schema', 'tck', 'template'] },
          cardinality: { type: 'string', enum: ['singleton', 'collection', 'pipeline', 'pubsub'] },
          transport: { type: 'string', enum: ['static', 'state', 'exec', 'ipc', 'hybrid', 'injected'] },
          lang: { type: 'string', enum: ['esm', 'ts', 'python', 'go', 'bash', 'json'] },
          feature: { type: 'string' },
          max_tokens: { type: 'integer' },
          limit: { type: 'integer' },
        },
      },
      handler: async (a) => ({
        view: 'explorer',
        search: await runCliAction(
          'search',
          {
            q: a.q || '',
            kind: a.kind,
            cardinality: a.cardinality,
            transport: a.transport,
            lang: a.lang,
            feature: a.feature,
            maxTokens: a.max_tokens,
            limit: a.limit,
          },
          ctx,
        ),
      }),
    },
    {
      name: 'spi_contract_get',
      title: 'Get Harness SPI Contract',
      description:
        'Fetch a normative Harness SPI contract specification (operations, JSON schemas, features, state layout, events, and AI hints) over HTTP or cached mirror. Supports compatibility-epoch channel IDs ("harness-discovery@1", "acme.com/memory@0.2"), exact SemVer ("1.2.0"), or SemVer ranges ("^1.1.0"), plus selective field projection.',
      _meta: INLINE_UI,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string', description: 'Contract channel or versioned ref (e.g. "harness-discovery@1", "harness-discovery@1.0.0", "acme.com/memory@0.2").' },
          version: { type: 'string', description: 'Optional exact immutable SemVer revision (e.g. "1.0.0").' },
          range: { type: 'string', description: 'Optional SemVer range to resolve highest compatible revision (e.g. "^1.0.0").' },
          fields: { type: 'string', description: 'Optional comma-separated field projection (e.g. "operations,features,aiHints").' },
        },
      },
      handler: async (a) => ({
        view: 'explorer',
        focusContract: a.contract,
        ...(await runCliAction('contract.get', { contract: a.contract, version: a.version, range: a.range, fields: a.fields }, ctx)),
      }),
    },
    {
      name: 'spi_contract_versions',
      title: 'List Contract SemVer Revisions',
      description:
        'List all published immutable SemVer revisions for a compatibility-epoch contract channel (/v0.1/contracts/<slug>/versions.json).',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string', description: 'Contract channel ID (e.g. "harness-discovery@1").' },
        },
      },
      handler: async (a) => runCliAction('contract.versions', { contract: a.contract }, ctx),
    },
    {
      name: 'spi_base_objects',
      title: 'Get Harness SPI Base Objects',
      description:
        'Fetch canonical reusable base objects (spi-container-lite, spi-container-full, singleton-consumer, singleton-provider, collection-extension, pipeline-middleware, event-pubsub, wire-codec) filtered by language.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string', description: 'Base object ID (e.g. "spi-container-lite", "singleton-provider", "wire-codec").' },
          lang: { type: 'string', description: 'Optional language filter (esm, ts, python, go, bash, json).' },
          fields: { type: 'string' },
        },
      },
      handler: async (a) => runCliAction('baseObjects.get', { id: a.id, lang: a.lang, fields: a.fields }, ctx),
    },
    {
      name: 'spi_construct_plan',
      title: 'Construct Plugin From Contract',
      description:
        'Synthesize a complete, contract-grounded plugin construction blueprint (capabilities.json, provider descriptor, base object source code, file layout, and TCK verification command) hydrated from HTTP /v0.1/bundle.',
      _meta: INLINE_UI,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string', description: 'Target contract channel or versioned ref (e.g. "harness-discovery@1", "harness-discovery@1.0.0").' },
          version: { type: 'string', description: 'Optional exact SemVer revision to pin.' },
          role: { type: 'string', enum: ['provider', 'consumer', 'extension-contributor', 'pipeline-guard'], description: 'Default "provider".' },
          plugin_name: { type: 'string' },
          provider_id: { type: 'string' },
          lang: { type: 'string', enum: ['esm', 'ts', 'python', 'go', 'bash', 'json'], description: 'Default "esm".' },
          transport: { type: 'string', enum: ['static', 'state', 'exec', 'ipc', 'hybrid'], description: 'Default "exec".' },
          features: { type: 'array', items: { type: 'string' } },
        },
      },
      handler: async (a) => ({
        view: 'constructor',
        ...(await runCliAction('construct.plan', a, ctx)),
      }),
    },
    {
      name: 'spi_providers_list',
      title: 'List Live SPI Providers',
      description: 'Inspect all registered providers, transports, features, health, permissions, and bindings in ~/.config/harness-spi/.',
      _meta: INLINE_UI,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          contract: { type: 'string' },
          workspace: { type: 'string' },
        },
      },
      handler: async (a) => ({
        view: 'graph',
        providers: await runCliAction('providers.list', a, ctx),
      }),
    },
    {
      name: 'spi_explain',
      title: 'Explain IoC Resolution',
      description: 'Show and visualize the 6-tier Harness SPI IoC resolution trace explaining which provider won and why every candidate was selected or skipped.',
      _meta: INLINE_UI,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          contract: { type: 'string' },
          contract_range: { type: 'string', description: 'Optional SemVer range constraint (e.g. "^1.1.0", "~0.2.1").' },
          include_prerelease: { type: 'boolean' },
          cardinality: { type: 'string', enum: ['singleton', 'collection', 'pipeline'] },
          workspace: { type: 'string' },
        },
      },
      handler: async (a) => ({
        view: 'graph',
        explain: await runCliAction('explain', a, ctx),
      }),
    },
    {
      name: 'spi_bind',
      title: 'Bind SPI Contract Provider',
      description: 'Pin, reorder, or disable providers for a contract in user bindings (~/.config/harness-spi/bindings.json) or ID-only workspace bindings (.harness-spi.json).',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string' },
          provider: { type: 'string', description: 'Provider ID, "builtin", "disabled", or "auto" to unpin.' },
          contract_range: { type: 'string', description: 'Optional SemVer range constraint (e.g. "^1.1.0") or "auto" to clear.' },
          order: { type: 'array', items: { type: 'string' } },
          disabled: { type: 'array', items: { type: 'string' } },
          scope: { type: 'string', enum: ['user', 'workspace'] },
          workspace: { type: 'string' },
        },
      },
      handler: async (a) => runCliAction('bind', a, ctx),
    },
    {
      name: 'spi_tck_verify',
      title: 'Verify Provider Against TCK',
      description: 'Fetch the live conformance suite (.tck.json) over HTTP and execute all assertions against a registered provider or descriptor file.',
      _meta: INLINE_UI,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string' },
          provider: { type: 'string' },
          contract_version: { type: 'string', description: 'Optional exact SemVer TCK revision override (defaults to provider descriptor contractVersion).' },
          descriptor_path: { type: 'string' },
          workspace: { type: 'string' },
        },
      },
      handler: async (a) => ({
        view: 'tck',
        tck: await runCliAction('verify', a, ctx),
      }),
    },
    {
      name: 'spi_doctor',
      title: 'Harness SPI Registry Doctor',
      description: 'Audit permissions (0700/0600), stale provider descriptors, IPC sockets, and HTTP catalog cache health.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { prune: { type: 'boolean' } },
      },
      handler: async (a) => runCliAction('doctor', a, ctx),
    },
    {
      name: 'spi_contract_init',
      title: 'Scaffold Custom SPI Contract',
      description: 'Initialize a new custom Harness SPI contract (core, @org/name@1, domain/name@1, or local/name@1) with contract.json, companion tck.json, and README.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string', description: 'Contract channel ID (e.g. "@acme/ticket-context@1", "acme.com/memory@0.1", "local/draft@0.1").' },
          version: { type: 'string', description: 'Optional explicit SemVer version matching the channel epoch (e.g. "1.0.0", "0.1.0-alpha.1").' },
          name: { type: 'string' },
          cardinality: { type: 'string', enum: ['singleton', 'collection', 'pipeline'] },
          fail_mode: { type: 'string', enum: ['fail-open', 'fail-closed'] },
          summary: { type: 'string' },
          dir: { type: 'string' },
        },
      },
      handler: async (a) => runCliAction('contract.init', a, ctx),
    },
    {
      name: 'spi_contract_lint',
      title: 'Lint Custom SPI Contract',
      description: 'Validate a custom contract directory (contract.json + tck.json) against Harness SPI namespace, SemVer, schema, security fail-mode, and TCK coverage rules.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['path'],
        properties: { path: { type: 'string' } },
      },
      handler: async (a) => runCliAction('contract.lint', a, ctx),
    },
    {
      name: 'spi_contract_diff',
      title: 'SemVer Compatibility Diff',
      description: 'Run automated breaking-change detection between an existing contract (local file or live registry contract ID) and a new draft contract.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['old_path', 'new_path'],
        properties: {
          old_path: { type: 'string', description: 'Path to old contract.json OR existing contract ID (e.g. "harness-discovery@1").' },
          new_path: { type: 'string', description: 'Path to new contract directory or contract.json.' },
        },
      },
      handler: async (a) => runCliAction('contract.diff', { oldPath: a.old_path, newPath: a.new_path }, ctx),
    },
    {
      name: 'spi_contract_publish',
      title: 'Publish Contract to Registry',
      description: 'Lint, SemVer-verify, and publish a community/org/domain contract revision to the Harness SPI Registry (defaults to https://harness-spi.helms.ai).',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['dir'],
        properties: {
          dir: { type: 'string' },
          registry: { type: 'string' },
          token_env: { type: 'string' },
        },
      },
      handler: async (a) => runCliAction('contract.publish', a, ctx),
    },
    {
      name: 'spi_federate_register',
      title: 'Register Federated Catalog Domain',
      description: 'Register and verify a self-hosted /.well-known/harness-spi.json domain with the central Harness SPI federated search index.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['url'],
        properties: {
          url: { type: 'string', description: 'HTTPS URL to /.well-known/harness-spi.json.' },
          registry: { type: 'string' },
        },
      },
      handler: async (a) => runCliAction('federate.register', { wellKnownUrl: a.url, registry: a.registry }, ctx),
    },
    {
      name: 'spi_feed',
      title: 'Harness SPI Registry Feed',
      description: 'Fetch the live What’s New changelog feed (/v0.1/feed.json) of newly added and updated Core, Community, and Federated contracts.',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: { registry: { type: 'string' } },
      },
      handler: async (a) => runCliAction('feed', a, ctx),
    },

    // --- App-Only Tools (visibility: ["app"]) for eager MCP App Studio interactions ---
    {
      name: 'spi_app_state',
      description: 'App-only state hydration for Harness SPI Studio.',
      _meta: APP_ONLY_META,
      inputSchema: { type: 'object', additionalProperties: false, properties: { contract: { type: 'string' } } },
      handler: async (a) => {
        const [catalog, providers, explain] = await Promise.all([
          runCliAction('catalog.discover', {}, ctx),
          runCliAction('providers.list', {}, ctx),
          runCliAction('explain', { contract: a.contract || null }, ctx),
        ]);
        return { ok: true, catalog, providers, explain };
      },
    },
    {
      name: 'spi_app_save_binding',
      description: 'App-only eager persistence for DI bindings from Harness SPI Studio.',
      _meta: APP_ONLY_META,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string' },
          provider: { type: 'string' },
          order: { type: 'array', items: { type: 'string' } },
          disabled: { type: 'array', items: { type: 'string' } },
          scope: { type: 'string', enum: ['user', 'workspace'] },
        },
      },
      handler: async (a) => runCliAction('bind', a, ctx),
    },
    {
      name: 'spi_app_event_test',
      description: 'App-only synthetic contract event dispatch test.',
      _meta: APP_ONLY_META,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['contract'],
        properties: {
          contract: { type: 'string' },
          type: { type: 'string' },
          subject: { type: 'string' },
        },
      },
      handler: async (a) => runCliAction('events.test', a, ctx),
    },
  ];
}

export async function handleRpc(request, { defaultCwd = process.cwd(), env = process.env } = {}) {
  const { method, id, params = {} } = request ?? {};
  if (id === undefined) return null;

  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const err = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (request.jsonrpc !== '2.0') return err(-32600, 'Invalid JSON-RPC request');

  if (method === 'initialize') {
    const version = PROTOCOL_VERSIONS.includes(params.protocolVersion)
      ? params.protocolVersion
      : PROTOCOL_VERSIONS[0];
    return ok({
      protocolVersion: version,
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: 'harness-spi', version: PKG.version },
    });
  }

  if (method === 'ping') return ok({});

  if (method === 'resources/list') {
    return ok({
      resources: [
        {
          uri: STUDIO_RESOURCE_URI,
          name: 'Harness SPI Studio',
          description: 'Interactive SEP-1865 MCP App for exploring contracts & base objects, visualizing IoC graphs, constructing plugins, and running TCK verification.',
          mimeType: MCP_APP_MIME,
          _meta: { ui: { prefersBorder: false } },
        },
        {
          uri: 'spi://catalog/discovery',
          name: 'Harness SPI Framework Catalog Summary',
          description: 'Live HTTP/local Harness SPI catalog contracts, base objects, and design patterns.',
          mimeType: 'application/json',
        },
        {
          uri: 'spi://registry/providers',
          name: 'Local Harness SPI Provider Registry',
          description: 'Live providers and DI bindings registered under ~/.config/harness-spi/.',
          mimeType: 'application/json',
        },
      ],
    });
  }

  if (method === 'resources/templates/list') {
    return ok({
      resourceTemplates: [
        { uriTemplate: 'spi://catalog/contracts/{id}', name: 'Contract Specification', mimeType: 'application/json' },
        { uriTemplate: 'spi://catalog/base-objects/{id}', name: 'Base Object', mimeType: 'application/json' },
      ],
    });
  }

  if (method === 'resources/read') {
    const uri = String(params.uri || '');
    if (uri === STUDIO_RESOURCE_URI) {
      return ok({
        contents: [
          {
            uri: STUDIO_RESOURCE_URI,
            mimeType: MCP_APP_MIME,
            text: loadStudioHtml(env),
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      });
    }
    if (uri === 'spi://catalog/discovery') {
      const data = await runCliAction('catalog.discover', {}, { env, cwd: defaultCwd });
      return ok({ contents: [{ uri, mimeType: 'application/json', text: `${JSON.stringify(data, null, 2)}\n` }] });
    }
    if (uri === 'spi://registry/providers') {
      const data = await runCliAction('providers.list', {}, { env, cwd: defaultCwd });
      return ok({ contents: [{ uri, mimeType: 'application/json', text: `${JSON.stringify(data, null, 2)}\n` }] });
    }
    if (uri.startsWith('spi://catalog/contracts/')) {
      const cid = uri.slice('spi://catalog/contracts/'.length);
      const data = await runCliAction('contract.get', { contract: cid }, { env, cwd: defaultCwd });
      return ok({ contents: [{ uri, mimeType: 'application/json', text: `${JSON.stringify(data, null, 2)}\n` }] });
    }
    if (uri.startsWith('spi://catalog/base-objects/')) {
      const bid = uri.slice('spi://catalog/base-objects/'.length);
      const data = await runCliAction('baseObjects.get', { id: bid }, { env, cwd: defaultCwd });
      return ok({ contents: [{ uri, mimeType: 'application/json', text: `${JSON.stringify(data, null, 2)}\n` }] });
    }
    return err(-32002, `Unknown resource URI: ${uri}`);
  }

  const tools = buildTools(defaultCwd, env);

  if (method === 'tools/list') {
    return ok({
      tools: tools.map(({ name, title, description, inputSchema, _meta }) => ({
        name,
        ...(title ? { title } : {}),
        description,
        inputSchema,
        ...(_meta ? { _meta } : {}),
      })),
    });
  }

  if (method !== 'tools/call') return err(-32601, `Unknown MCP method: ${method}`);

  const tool = tools.find((t) => t.name === params.name);
  if (!tool) return err(-32602, `Unknown tool: ${params.name}`);

  try {
    const structured = await tool.handler(params.arguments ?? {});
    const isErr = structured?.ok === false;
    return ok({
      content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
      structuredContent: structured,
      ...(isErr ? { isError: true } : {}),
    });
  } catch (e) {
    return ok({
      content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }, null, 2) }],
      structuredContent: { ok: false, error: e.message },
      isError: true,
    });
  }
}

export function startMcpStdioServer({ defaultCwd = process.cwd(), env = process.env } = {}) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      return;
    }
    const resp = await handleRpc(req, { defaultCwd, env });
    if (resp !== null) {
      process.stdout.write(`${JSON.stringify(resp)}\n`);
    }
  });
}
