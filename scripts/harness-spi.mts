#!/usr/bin/env node
// Contract-Bound CLI entrypoint for Harness SPI (`MCP -> CLI -> Resolved Contract URI`).
// Every MCP tool and resource executes this CLI binary directly.
import fs from 'node:fs';
import path from 'node:path';
import { runCliAction } from '../lib/cli-core.mts';
import { startMcpStdioServer } from '../lib/mcp.mts';
import { startCatalogServer } from '../server/node-server.mts';

function parseFlags(argv: readonly string[]): { readonly positional: string[]; readonly flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i]!;
    if (tok.startsWith('--')) {
      const eq = tok.indexOf('=');
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags };
}

function parseJsonFlag(raw: string, name: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON for --${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function usage(): string {
  return `harness-spi — Contract-Bound SDK, URI Resolver, Validator, IoC Inspector & TCK Runner

Usage:
  harness-spi catalog discover [--json]
  harness-spi search <query> [--kind ...] [--cardinality ...] [--lang ...] [--transport ...] [--feature ...] [--tag ...] [--max-tokens N] [--limit N] [--json]
  harness-spi schemas list [--json]
  harness-spi schemas get <id> [--json]
  harness-spi patterns list [--json]
  harness-spi patterns get <id> [--json]
  harness-spi templates list [--json]
  harness-spi templates get <id> [--json]
  harness-spi base-objects list [--json]
  harness-spi base-objects get <id> [--lang ...] [--fields ...] [--json]
  harness-spi contract resolve <contract-id|uri> [--version <semver>] [--range <range>] [--json]
  harness-spi contract get <contract-id|uri> [--version <semver>] [--range <range>] [--fields ...] [--json]
  harness-spi contract versions <contract-id|uri> [--json]
  harness-spi contract init <contract-id> [--version <semver>] [--name ...] [--summary ...] [--cardinality singleton|collection|pipeline] [--fail-mode fail-open|fail-closed] [--dir <dir>] [--json]
  harness-spi contract lint <dir|file|uri> [--json]
  harness-spi contract validate <dir|file|contract-id|uri> [--version <semver>] [--json]
  harness-spi contract diff <old-path-or-uri> <new-path-or-uri> [--json]
  harness-spi contract install-local <dir|contract.json> [--scope user|workspace] [--workspace <dir>] [--json]
  harness-spi contract publish <dir> [--registry <url>] [--token-env HARNESS_SPI_TOKEN] [--json]
  harness-spi validate contract <target> [--version <semver>] [--json]
  harness-spi validate descriptor [file] [--json-input '<json>'] [--no-contract-check] [--json]
  harness-spi validate capabilities [file-or-dir] [--no-contract-check] [--json]
  harness-spi validate envelope [file] [--json-input '<json>'] [--kind auto|request|response|event] [--contract <id|uri>] [--op <op>] [--json]
  harness-spi validate bindings [file] [--scope auto|user|workspace] [--workspace <dir>] [--json]
  harness-spi validate plugin [dir] [--run-tck] [--json]
  harness-spi semver check <version> [range] [--channel <contract-id>] [--compare-to <semver>] [--ref <ref>] [--include-prerelease] [--json]
  harness-spi federate register <https://domain/.well-known/harness-spi.json> [--registry <url>] [--json]
  harness-spi feed [--registry <url>] [--json]
  harness-spi construct plan --contract <id|uri> [--version <semver>] [--role provider|consumer|extension-contributor|pipeline-guard] [--plugin-name ...] [--provider-id ...] [--lang esm|ts|python|go|bash] [--transport static|state|exec|ipc|hybrid] [--features a,b] [--json]
  harness-spi providers list [--contract <id>] [--workspace <dir>] [--json]
  harness-spi providers register --file <descriptor.json> [--json]
  harness-spi providers unregister <contract-id> <provider-id> [--json]
  harness-spi explain [contract-id] [--range <semver-range>] [--include-prerelease] [--cardinality singleton|collection|pipeline] [--workspace <dir>] [--json]
  harness-spi bind <contract-id> [provider-id|builtin|disabled|auto] [--range <semver-range>] [--order a,b] [--disabled a,b] [--mode ...] [--fail-mode ...] [--scope user|workspace] [--workspace <dir>] [--json]
  harness-spi invoke <contract-id|uri> <op> [--provider <id|auto|inline-mock>] [--params '<json>'] [--mock-json '<json>'] [--cardinality singleton|collection|pipeline] [--range <semver>] [--policy ...] [--fail-mode ...] [--no-validate-output] [--workspace <dir>] [--json]
  harness-spi compare <contract-id|uri> <op> [--providers a,b,...] [--params '<json>'] [--mock-json '<json>'] [--range <semver>] [--no-validate-output] [--workspace <dir>] [--json]
  harness-spi verify <contract-id|uri> [provider-id] [--contract-version <semver>] [--descriptor <file>] [--workspace <dir>] [--json]
  harness-spi events test <contract-id> [--type <event-type>] [--subject <path>] [--data '<json>'] [--json]
  harness-spi config get [--json]
  harness-spi config catalog-add --id <id> --source <url-or-file> [--priority N] [--domains a,b] [--auth-token-env ENV] [--json]
  harness-spi config catalog-remove <id> [--json]
  harness-spi config mode <http-with-cache|http-only|local-only> [--json]
  harness-spi config cache-clear [--json]
  harness-spi doctor [--prune] [--json]
  harness-spi serve [--port 4173] [--host 127.0.0.1] [--catalog-dir <dir>]
  harness-spi mcp
`;
}

async function main(): Promise<void> {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const [cmd, sub, arg1, arg2] = positional;

  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(usage());
    return;
  }

  if (cmd === 'mcp') {
    startMcpStdioServer();
    return;
  }

  if (cmd === 'serve') {
    const port = flags.port ? Number(flags.port) : 4173;
    const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
    const srv = await startCatalogServer({
      host,
      port,
      ...(typeof flags['catalog-dir'] === 'string' ? { catalogDir: path.resolve(flags['catalog-dir']) } : {}),
    });
    process.stdout.write(
      `${JSON.stringify({ ok: true, listening: srv.baseUrl, wellKnown: srv.wellKnownUrl }, null, 2)}\n`,
    );
    return;
  }

  let res: any;
  if (cmd === 'catalog' && (sub === 'discover' || !sub)) {
    res = await runCliAction('catalog.discover', {});
  } else if (cmd === 'search') {
    res = await runCliAction('search', {
      q: typeof flags.q === 'string' ? flags.q : positional.slice(1).join(' '),
      kind: flags.kind,
      cardinality: flags.cardinality,
      transport: flags.transport,
      lang: flags.lang,
      feature: flags.feature,
      tag: flags.tag,
      maxTokens: flags['max-tokens'],
      limit: flags.limit,
    });
  } else if (cmd === 'schemas' && (sub === 'list' || !sub)) {
    res = await runCliAction('schemas.list', {});
  } else if (cmd === 'schemas' && sub === 'get') {
    res = await runCliAction('schemas.get', { id: arg1 || flags.id });
  } else if (cmd === 'patterns' && (sub === 'list' || !sub)) {
    res = await runCliAction('patterns.list', {});
  } else if (cmd === 'patterns' && sub === 'get') {
    res = await runCliAction('patterns.get', { id: arg1 || flags.id });
  } else if (cmd === 'templates' && (sub === 'list' || !sub)) {
    res = await runCliAction('templates.list', {});
  } else if (cmd === 'templates' && sub === 'get') {
    res = await runCliAction('templates.get', { id: arg1 || flags.id });
  } else if (cmd === 'base-objects' && (sub === 'list' || !sub)) {
    res = await runCliAction('baseObjects.list', {});
  } else if (cmd === 'base-objects' && sub === 'get') {
    res = await runCliAction('baseObjects.get', { id: arg1 || flags.id, lang: flags.lang, fields: flags.fields });
  } else if (cmd === 'contract' && sub === 'resolve') {
    res = await runCliAction('contract.resolve', {
      contract: arg1 || flags.contract || flags.uri,
      version: flags.version || null,
      range: flags.range || null,
    });
  } else if (cmd === 'contract' && sub === 'get') {
    res = await runCliAction('contract.get', {
      contract: arg1 || flags.contract || flags.uri,
      version: flags.version || null,
      range: flags.range || null,
      fields: flags.fields,
    });
  } else if (cmd === 'contract' && sub === 'versions') {
    res = await runCliAction('contract.versions', { contract: arg1 || flags.contract || flags.uri });
  } else if (cmd === 'contract' && sub === 'init') {
    res = await runCliAction('contract.init', {
      contract: arg1 || flags.contract,
      version: flags.version || null,
      name: flags.name,
      cardinality: flags.cardinality || 'singleton',
      failMode: flags['fail-mode'],
      summary: flags.summary || '',
      dir: flags.dir || process.cwd(),
    });
  } else if (cmd === 'contract' && sub === 'lint') {
    res = await runCliAction('contract.lint', { path: arg1 || flags.dir || flags.file || flags.target });
  } else if ((cmd === 'contract' && sub === 'validate') || (cmd === 'validate' && sub === 'contract')) {
    res = await runCliAction('contract.validate', {
      target: arg1 || flags.target || flags.contract || flags.uri || flags.dir || flags.file,
      version: flags.version || null,
    });
  } else if (cmd === 'contract' && sub === 'install-local') {
    res = await runCliAction('contract.installLocal', {
      dir: arg1 || flags.dir || flags.file,
      scope: flags.scope || 'user',
      workspace: flags.workspace,
    });
  } else if (cmd === 'contract' && sub === 'diff') {
    res = await runCliAction('contract.diff', { oldPath: arg1 || flags.old, newPath: arg2 || flags.new });
  } else if (cmd === 'contract' && sub === 'publish') {
    res = await runCliAction('contract.publish', {
      dir: arg1 || flags.dir,
      registry: flags.registry,
      tokenEnv: flags['token-env'],
    });
  } else if (cmd === 'validate' && sub === 'descriptor') {
    res = await runCliAction('validate.descriptor', {
      file: arg1 || flags.file,
      descriptorObj: typeof flags['json-input'] === 'string' ? parseJsonFlag(flags['json-input'], 'json-input') : null,
      checkContract: !flags['no-contract-check'],
    });
  } else if (cmd === 'validate' && sub === 'capabilities') {
    res = await runCliAction('validate.capabilities', {
      path: arg1 || flags.path || flags.dir || flags.file || process.cwd(),
      checkContracts: !flags['no-contract-check'],
    });
  } else if (cmd === 'validate' && sub === 'envelope') {
    res = await runCliAction('validate.envelope', {
      file: arg1 || flags.file,
      envelopeObj: typeof flags['json-input'] === 'string' ? parseJsonFlag(flags['json-input'], 'json-input') : null,
      kind: flags.kind || 'auto',
      contract: flags.contract || null,
      op: flags.op || null,
    });
  } else if (cmd === 'validate' && sub === 'bindings') {
    res = await runCliAction('validate.bindings', {
      file: arg1 || flags.file || null,
      scope: flags.scope || 'auto',
      workspace: flags.workspace,
    });
  } else if (cmd === 'validate' && sub === 'plugin') {
    res = await runCliAction('validate.plugin', {
      dir: arg1 || flags.dir || process.cwd(),
      runTck: Boolean(flags['run-tck']),
    });
  } else if (cmd === 'semver' && (sub === 'check' || !sub)) {
    res = await runCliAction('semver.check', {
      version: arg1 || flags.version,
      range: arg2 || flags.range || null,
      channel: flags.channel || null,
      compareTo: flags['compare-to'] || null,
      ref: flags.ref || null,
      includePrerelease: Boolean(flags['include-prerelease']),
    });
  } else if (cmd === 'federate' && (sub === 'register' || !sub)) {
    res = await runCliAction('federate.register', {
      wellKnownUrl: arg1 || sub || flags.url,
      registry: flags.registry,
      tokenEnv: flags['token-env'],
    });
  } else if (cmd === 'feed') {
    res = await runCliAction('feed', { registry: flags.registry });
  } else if (cmd === 'construct' && sub === 'plan') {
    res = await runCliAction('construct.plan', {
      contract: flags.contract || arg1,
      version: flags.version || null,
      role: flags.role || 'provider',
      pluginName: flags['plugin-name'],
      providerId: flags['provider-id'],
      lang: flags.lang || 'esm',
      transport: flags.transport || 'exec',
      features: typeof flags.features === 'string' ? flags.features.split(',').map((s) => s.trim()).filter(Boolean) : null,
    });
  } else if (cmd === 'providers' && (sub === 'list' || !sub)) {
    res = await runCliAction('providers.list', { contract: flags.contract || arg1, workspace: flags.workspace });
  } else if (cmd === 'providers' && sub === 'register') {
    const descriptor =
      typeof flags['json-input'] === 'string'
        ? parseJsonFlag(flags['json-input'], 'json-input')
        : (() => {
            const file = typeof flags.file === 'string' ? flags.file : arg1;
            if (!file) throw new Error('Missing --file <descriptor.json> or --json-input');
            return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
          })();
    res = await runCliAction('providers.register', { descriptor });
  } else if (cmd === 'providers' && sub === 'unregister') {
    res = await runCliAction('providers.unregister', { contract: arg1 || flags.contract, provider: arg2 || flags.provider });
  } else if (cmd === 'explain') {
    res = await runCliAction('explain', {
      contract: sub || flags.contract || null,
      contractRange: flags.range || flags['contract-range'] || null,
      includePrerelease: Boolean(flags['include-prerelease']),
      cardinality: flags.cardinality || 'singleton',
      workspace: flags.workspace,
    });
  } else if (cmd === 'bind') {
    res = await runCliAction('bind', {
      contract: sub || flags.contract,
      provider: arg1 || flags.provider || null,
      contractRange: flags.range ?? flags['contract-range'] ?? null,
      order: typeof flags.order === 'string' ? flags.order.split(',').map((s) => s.trim()).filter(Boolean) : null,
      disabled: typeof flags.disabled === 'string' ? flags.disabled.split(',').map((s) => s.trim()).filter(Boolean) : null,
      mode: flags.mode ?? null,
      failMode: flags['fail-mode'] ?? null,
      scope: flags.scope || 'user',
      workspace: flags.workspace,
    });
  } else if (cmd === 'invoke') {
    res = await runCliAction('invoke', {
      contract: sub || flags.contract,
      op: arg1 || flags.op,
      provider: flags.provider || 'auto',
      params: typeof flags.params === 'string' ? parseJsonFlag(flags.params, 'params') : {},
      mockResult: typeof flags['mock-json'] === 'string' ? parseJsonFlag(flags['mock-json'], 'mock-json') : undefined,
      cardinality: flags.cardinality || null,
      contractRange: flags.range || flags['contract-range'] || null,
      policy: flags.policy || null,
      failMode: flags['fail-mode'] || null,
      validateOutput: !flags['no-validate-output'],
      workspace: flags.workspace,
    });
  } else if (cmd === 'compare') {
    res = await runCliAction('compare', {
      contract: sub || flags.contract,
      op: arg1 || flags.op,
      providers:
        typeof flags.providers === 'string'
          ? flags.providers
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
          : null,
      params: typeof flags.params === 'string' ? parseJsonFlag(flags.params, 'params') : {},
      mockResult: typeof flags['mock-json'] === 'string' ? parseJsonFlag(flags['mock-json'], 'mock-json') : undefined,
      contractRange: flags.range || flags['contract-range'] || null,
      validateOutput: !flags['no-validate-output'],
      workspace: flags.workspace,
    });
  } else if (cmd === 'verify') {
    res = await runCliAction('verify', {
      contract: sub || flags.contract,
      provider: arg1 || flags.provider || null,
      contractVersion: flags['contract-version'] || flags.version || null,
      descriptorPath: flags.descriptor || null,
      workspace: flags.workspace,
    });
  } else if (cmd === 'events' && sub === 'test') {
    res = await runCliAction('events.test', {
      contract: arg1 || flags.contract,
      type: flags.type,
      subject: flags.subject,
      data: typeof flags.data === 'string' ? parseJsonFlag(flags.data, 'data') : undefined,
    });
  } else if (cmd === 'config' && (sub === 'get' || !sub)) {
    res = await runCliAction('config.get', {});
  } else if (cmd === 'config' && sub === 'catalog-add') {
    res = await runCliAction('config.catalogAdd', {
      id: flags.id || arg1,
      source: flags.source || arg2,
      priority: flags.priority ? Number(flags.priority) : 200,
      domains: typeof flags.domains === 'string' ? flags.domains.split(',').map((s) => s.trim()).filter(Boolean) : [],
      authTokenEnv: flags['auth-token-env'] || null,
      verifyIntegrity: !flags['no-verify-integrity'],
    });
  } else if (cmd === 'config' && sub === 'catalog-remove') {
    res = await runCliAction('config.catalogRemove', { id: arg1 || flags.id });
  } else if (cmd === 'config' && sub === 'mode') {
    res = await runCliAction('config.mode', { mode: arg1 || flags.mode });
  } else if (cmd === 'config' && sub === 'cache-clear') {
    res = await runCliAction('config.cacheClear', {});
  } else if (cmd === 'doctor') {
    res = await runCliAction('doctor', { prune: Boolean(flags.prune) });
  } else {
    throw new Error(`Unknown command: ${positional.join(' ')}`);
  }

  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  if (res && res.ok === false) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`);
  process.exit(1);
});
