#!/usr/bin/env node
// Contract-Bound CLI entrypoint for Harness SPI (`MCP -> CLI -> Resolved Contract URI`).
// Every MCP tool and resource executes this CLI binary directly.
import fs from 'node:fs';
import path from 'node:path';
import { runCliAction, type CliActionResultUnion } from '../lib/cli-core.mts';
import { startMcpStdioServer } from '../lib/mcp.mts';
import type { ProviderDescriptor } from '../lib/types.mts';
import { startCatalogServer } from '../server/node-server.mts';

interface ParsedCliArgs {
  readonly positional: string[];
  readonly flags: Record<string, string | boolean>;
}

function parseFlags(argv: readonly string[]): ParsedCliArgs {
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

function flagStr(flags: Record<string, string | boolean>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = flags[key];
    if (typeof val === 'string') return val;
  }
  return undefined;
}

function flagCsv(flags: Record<string, string | boolean>, key: string): string[] | null {
  const raw = flagStr(flags, key);
  return raw !== undefined ? raw.split(',').map((s) => s.trim()).filter(Boolean) : null;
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
  harness-spi codegen <contract-id|uri> [--lang ts|py|go|bridge] [--out <dir>] [--version <semver>] [--range <range>] [--package-name <name>] [--provider-id <id>] [--plugin-name <name>] [--transport exec|static|state|ipc|hybrid] [--no-spi] [--json]
  harness-spi codegen add-target <lang> [--out <dir>] [--json]
  harness-spi codegen verify-target <lang> [--out <dir>] [--json]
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
    const portRaw = flagStr(flags, 'port');
    const port = portRaw ? Number(portRaw) : 4173;
    const host = flagStr(flags, 'host') ?? '127.0.0.1';
    const catalogDirFlag = flagStr(flags, 'catalog-dir');
    const srv = await startCatalogServer({
      host,
      port,
      ...(catalogDirFlag ? { catalogDir: path.resolve(catalogDirFlag) } : {}),
    });
    process.stdout.write(
      `${JSON.stringify({ ok: true, listening: srv.baseUrl, wellKnown: srv.wellKnownUrl }, null, 2)}\n`,
    );
    return;
  }

  let res: CliActionResultUnion;
  if (cmd === 'catalog' && (sub === 'discover' || !sub)) {
    res = await runCliAction('catalog.discover', {});
  } else if (cmd === 'search') {
    res = await runCliAction('search', {
      q: flagStr(flags, 'q') ?? positional.slice(1).join(' '),
      kind: flagStr(flags, 'kind'),
      cardinality: flagStr(flags, 'cardinality'),
      transport: flagStr(flags, 'transport'),
      lang: flagStr(flags, 'lang'),
      feature: flagStr(flags, 'feature'),
      tag: flagStr(flags, 'tag'),
      maxTokens: flagStr(flags, 'max-tokens'),
      limit: flagStr(flags, 'limit'),
    });
  } else if (cmd === 'schemas' && (sub === 'list' || !sub)) {
    res = await runCliAction('schemas.list', {});
  } else if (cmd === 'schemas' && sub === 'get') {
    res = await runCliAction('schemas.get', { id: arg1 || flagStr(flags, 'id') });
  } else if (cmd === 'patterns' && (sub === 'list' || !sub)) {
    res = await runCliAction('patterns.list', {});
  } else if (cmd === 'patterns' && sub === 'get') {
    res = await runCliAction('patterns.get', { id: arg1 || flagStr(flags, 'id') });
  } else if (cmd === 'templates' && (sub === 'list' || !sub)) {
    res = await runCliAction('templates.list', {});
  } else if (cmd === 'templates' && sub === 'get') {
    res = await runCliAction('templates.get', { id: arg1 || flagStr(flags, 'id') });
  } else if (cmd === 'base-objects' && (sub === 'list' || !sub)) {
    res = await runCliAction('baseObjects.list', {});
  } else if (cmd === 'base-objects' && sub === 'get') {
    res = await runCliAction('baseObjects.get', {
      id: arg1 || flagStr(flags, 'id'),
      lang: flagStr(flags, 'lang'),
      fields: flagStr(flags, 'fields'),
    });
  } else if (cmd === 'contract' && sub === 'resolve') {
    res = await runCliAction('contract.resolve', {
      contract: arg1 || flagStr(flags, 'contract', 'uri'),
      version: flagStr(flags, 'version') || null,
      range: flagStr(flags, 'range') || null,
    });
  } else if (cmd === 'contract' && sub === 'get') {
    res = await runCliAction('contract.get', {
      contract: arg1 || flagStr(flags, 'contract', 'uri'),
      version: flagStr(flags, 'version') || null,
      range: flagStr(flags, 'range') || null,
      fields: flagStr(flags, 'fields'),
    });
  } else if (cmd === 'contract' && sub === 'versions') {
    res = await runCliAction('contract.versions', { contract: arg1 || flagStr(flags, 'contract', 'uri') });
  } else if (cmd === 'contract' && sub === 'init') {
    res = await runCliAction('contract.init', {
      contract: arg1 || flagStr(flags, 'contract'),
      version: flagStr(flags, 'version') || null,
      name: flagStr(flags, 'name'),
      cardinality: flagStr(flags, 'cardinality') || 'singleton',
      failMode: flagStr(flags, 'fail-mode'),
      summary: flagStr(flags, 'summary') || '',
      dir: flagStr(flags, 'dir') || process.cwd(),
    });
  } else if (cmd === 'contract' && sub === 'lint') {
    res = await runCliAction('contract.lint', { path: arg1 || flagStr(flags, 'dir', 'file', 'target') });
  } else if ((cmd === 'contract' && sub === 'validate') || (cmd === 'validate' && sub === 'contract')) {
    res = await runCliAction('contract.validate', {
      target: arg1 || flagStr(flags, 'target', 'contract', 'uri', 'dir', 'file'),
      version: flagStr(flags, 'version') || null,
    });
  } else if (cmd === 'contract' && sub === 'install-local') {
    res = await runCliAction('contract.installLocal', {
      dir: arg1 || flagStr(flags, 'dir', 'file'),
      scope: flagStr(flags, 'scope') || 'user',
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'contract' && sub === 'diff') {
    res = await runCliAction('contract.diff', {
      oldPath: arg1 || flagStr(flags, 'old'),
      newPath: arg2 || flagStr(flags, 'new'),
    });
  } else if (cmd === 'contract' && sub === 'publish') {
    res = await runCliAction('contract.publish', {
      dir: arg1 || flagStr(flags, 'dir'),
      registry: flagStr(flags, 'registry'),
      tokenEnv: flagStr(flags, 'token-env'),
    });
  } else if (cmd === 'validate' && sub === 'descriptor') {
    const jsonInput = flagStr(flags, 'json-input');
    res = await runCliAction('validate.descriptor', {
      file: arg1 || flagStr(flags, 'file'),
      descriptorObj: jsonInput ? (parseJsonFlag(jsonInput, 'json-input') as ProviderDescriptor) : null,
      checkContract: !flags['no-contract-check'],
    });
  } else if (cmd === 'validate' && sub === 'capabilities') {
    res = await runCliAction('validate.capabilities', {
      path: arg1 || flagStr(flags, 'path', 'dir', 'file') || process.cwd(),
      checkContracts: !flags['no-contract-check'],
    });
  } else if (cmd === 'validate' && sub === 'envelope') {
    const jsonInput = flagStr(flags, 'json-input');
    res = await runCliAction('validate.envelope', {
      file: arg1 || flagStr(flags, 'file'),
      envelopeObj: jsonInput ? (parseJsonFlag(jsonInput, 'json-input') as Record<string, unknown>) : null,
      kind: flagStr(flags, 'kind') || 'auto',
      contract: flagStr(flags, 'contract') || null,
      op: flagStr(flags, 'op') || null,
    });
  } else if (cmd === 'validate' && sub === 'bindings') {
    res = await runCliAction('validate.bindings', {
      file: arg1 || flagStr(flags, 'file') || null,
      scope: flagStr(flags, 'scope') || 'auto',
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'validate' && sub === 'plugin') {
    res = await runCliAction('validate.plugin', {
      dir: arg1 || flagStr(flags, 'dir') || process.cwd(),
      runTck: Boolean(flags['run-tck']),
    });
  } else if (cmd === 'semver' && (sub === 'check' || !sub)) {
    res = await runCliAction('semver.check', {
      version: arg1 || flagStr(flags, 'version'),
      range: arg2 || flagStr(flags, 'range') || null,
      channel: flagStr(flags, 'channel') || null,
      compareTo: flagStr(flags, 'compare-to') || null,
      ref: flagStr(flags, 'ref') || null,
      includePrerelease: Boolean(flags['include-prerelease']),
    });
  } else if (cmd === 'federate' && (sub === 'register' || !sub)) {
    res = await runCliAction('federate.register', {
      wellKnownUrl: arg1 || sub || flagStr(flags, 'url'),
      registry: flagStr(flags, 'registry'),
      tokenEnv: flagStr(flags, 'token-env'),
    });
  } else if (cmd === 'feed') {
    res = await runCliAction('feed', { registry: flagStr(flags, 'registry') });
  } else if (cmd === 'construct' && sub === 'plan') {
    res = await runCliAction('construct.plan', {
      contract: flagStr(flags, 'contract') || arg1,
      version: flagStr(flags, 'version') || null,
      role: flagStr(flags, 'role') || 'provider',
      pluginName: flagStr(flags, 'plugin-name'),
      providerId: flagStr(flags, 'provider-id'),
      lang: flagStr(flags, 'lang') || 'esm',
      transport: flagStr(flags, 'transport') || 'exec',
      features: flagCsv(flags, 'features'),
    });
  } else if (cmd === 'providers' && (sub === 'list' || !sub)) {
    res = await runCliAction('providers.list', {
      contract: flagStr(flags, 'contract') || arg1,
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'providers' && sub === 'register') {
    const jsonInput = flagStr(flags, 'json-input');
    const descriptor: ProviderDescriptor = jsonInput
      ? (parseJsonFlag(jsonInput, 'json-input') as ProviderDescriptor)
      : (() => {
          const file = flagStr(flags, 'file') || arg1;
          if (!file) throw new Error('Missing --file <descriptor.json> or --json-input');
          return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')) as ProviderDescriptor;
        })();
    res = await runCliAction('providers.register', { descriptor });
  } else if (cmd === 'providers' && sub === 'unregister') {
    res = await runCliAction('providers.unregister', {
      contract: arg1 || flagStr(flags, 'contract'),
      provider: arg2 || flagStr(flags, 'provider'),
    });
  } else if (cmd === 'explain') {
    res = await runCliAction('explain', {
      contract: sub || flagStr(flags, 'contract') || null,
      contractRange: flagStr(flags, 'range', 'contract-range') || null,
      includePrerelease: Boolean(flags['include-prerelease']),
      cardinality: flagStr(flags, 'cardinality') || 'singleton',
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'bind') {
    res = await runCliAction('bind', {
      contract: sub || flagStr(flags, 'contract'),
      provider: arg1 || flagStr(flags, 'provider') || null,
      contractRange: flagStr(flags, 'range', 'contract-range') ?? null,
      order: flagCsv(flags, 'order'),
      disabled: flagCsv(flags, 'disabled'),
      mode: flagStr(flags, 'mode') ?? null,
      failMode: flagStr(flags, 'fail-mode') ?? null,
      scope: flagStr(flags, 'scope') || 'user',
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'invoke') {
    const paramsRaw = flagStr(flags, 'params');
    const mockRaw = flagStr(flags, 'mock-json');
    res = await runCliAction('invoke', {
      contract: sub || flagStr(flags, 'contract'),
      op: arg1 || flagStr(flags, 'op'),
      provider: flagStr(flags, 'provider') || 'auto',
      params: paramsRaw ? (parseJsonFlag(paramsRaw, 'params') as Record<string, unknown>) : {},
      mockResult: mockRaw ? parseJsonFlag(mockRaw, 'mock-json') : undefined,
      cardinality: flagStr(flags, 'cardinality') || null,
      contractRange: flagStr(flags, 'range', 'contract-range') || null,
      policy: flagStr(flags, 'policy') || null,
      failMode: flagStr(flags, 'fail-mode') || null,
      validateOutput: !flags['no-validate-output'],
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'compare') {
    const paramsRaw = flagStr(flags, 'params');
    const mockRaw = flagStr(flags, 'mock-json');
    res = await runCliAction('compare', {
      contract: sub || flagStr(flags, 'contract'),
      op: arg1 || flagStr(flags, 'op'),
      providers: flagCsv(flags, 'providers'),
      params: paramsRaw ? (parseJsonFlag(paramsRaw, 'params') as Record<string, unknown>) : {},
      mockResult: mockRaw ? parseJsonFlag(mockRaw, 'mock-json') : undefined,
      contractRange: flagStr(flags, 'range', 'contract-range') || null,
      validateOutput: !flags['no-validate-output'],
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'verify') {
    res = await runCliAction('verify', {
      contract: sub || flagStr(flags, 'contract'),
      provider: arg1 || flagStr(flags, 'provider') || null,
      contractVersion: flagStr(flags, 'contract-version', 'version') || null,
      descriptorPath: flagStr(flags, 'descriptor') || null,
      workspace: flagStr(flags, 'workspace'),
    });
  } else if (cmd === 'events' && sub === 'test') {
    const dataRaw = flagStr(flags, 'data');
    res = await runCliAction('events.test', {
      contract: arg1 || flagStr(flags, 'contract'),
      type: flagStr(flags, 'type'),
      subject: flagStr(flags, 'subject'),
      data: dataRaw ? (parseJsonFlag(dataRaw, 'data') as Record<string, unknown>) : undefined,
    });
  } else if (cmd === 'config' && (sub === 'get' || !sub)) {
    res = await runCliAction('config.get', {});
  } else if (cmd === 'config' && sub === 'catalog-add') {
    const priorityRaw = flagStr(flags, 'priority');
    res = await runCliAction('config.catalogAdd', {
      id: flagStr(flags, 'id') || arg1,
      source: flagStr(flags, 'source') || arg2,
      priority: priorityRaw ? Number(priorityRaw) : 200,
      domains: flagCsv(flags, 'domains') ?? [],
      authTokenEnv: flagStr(flags, 'auth-token-env') || null,
      verifyIntegrity: !flags['no-verify-integrity'],
    });
  } else if (cmd === 'config' && sub === 'catalog-remove') {
    res = await runCliAction('config.catalogRemove', { id: arg1 || flagStr(flags, 'id') });
  } else if (cmd === 'config' && sub === 'mode') {
    res = await runCliAction('config.mode', { mode: arg1 || flagStr(flags, 'mode') });
  } else if (cmd === 'config' && sub === 'cache-clear') {
    res = await runCliAction('config.cacheClear', {});
  } else if (cmd === 'codegen' && sub === 'add-target') {
    res = await runCliAction('codegen.addTarget', {
      lang: arg1 || flagStr(flags, 'lang'),
      out: flagStr(flags, 'out', 'dir'),
    });
  } else if (cmd === 'codegen' && sub === 'verify-target') {
    res = await runCliAction('codegen.verifyTarget', {
      lang: arg1 || flagStr(flags, 'lang'),
      out: flagStr(flags, 'out', 'dir') || null,
    });
  } else if (cmd === 'codegen') {
    res = await runCliAction('codegen', {
      contract: sub || flagStr(flags, 'contract', 'uri'),
      lang: flagStr(flags, 'lang') || 'ts',
      out: flagStr(flags, 'out', 'dir'),
      version: flagStr(flags, 'version') || null,
      range: flagStr(flags, 'range') || null,
      packageName: flagStr(flags, 'package-name') || null,
      providerId: flagStr(flags, 'provider-id') || null,
      pluginName: flagStr(flags, 'plugin-name') || null,
      transport: (flagStr(flags, 'transport') as 'exec' | 'static' | 'state' | 'ipc' | 'hybrid' | undefined) ?? undefined,
      spi: !flags['no-spi'],
    });
  } else if (cmd === 'doctor') {
    res = await runCliAction('doctor', { prune: Boolean(flags.prune) });
  } else {
    throw new Error(`Unknown command: ${positional.join(' ')}`);
  }

  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  if (res && 'ok' in res && res.ok === false) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) })}\n`);
  process.exit(1);
});
