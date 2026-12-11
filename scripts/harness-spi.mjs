#!/usr/bin/env node
// Contract-Bound CLI entrypoint for Harness SPI (`MCP -> CLI -> HTTP`).
import fs from 'node:fs';
import path from 'node:path';
import { runCliAction } from '../lib/cli-core.mjs';
import { startMcpStdioServer } from '../lib/mcp.mjs';
import { startCatalogServer } from '../server/node-server.mjs';

function parseFlags(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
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

function usage() {
  return `harness-spi — Contract-Bound SDK, IoC Inspector, TCK Runner & Local HTTP Catalog Server

Usage:
  harness-spi catalog discover [--json]
  harness-spi search <query> [--kind ...] [--cardinality ...] [--lang ...] [--transport ...] [--max-tokens N] [--json]
  harness-spi contract get <contract-id|id@semver|id@range> [--version <semver>] [--range <range>] [--fields ...] [--json]
  harness-spi contract versions <contract-id> [--json]
  harness-spi contract init <contract-id> [--version <semver>] [--cardinality singleton|collection|pipeline] [--fail-mode fail-open|fail-closed] [--dir <dir>] [--json]
  harness-spi contract lint <dir|contract.json> [--json]
  harness-spi contract diff <old-file|contract-id> <new-dir|contract.json> [--json]
  harness-spi contract publish <dir> [--registry <url>] [--token-env HARNESS_SPI_TOKEN] [--json]
  harness-spi federate register <https://domain/.well-known/harness-spi.json> [--registry <url>] [--json]
  harness-spi feed [--registry <url>] [--json]
  harness-spi base-objects get <id> [--lang ...] [--fields ...] [--json]
  harness-spi construct plan --contract <id> [--version <semver>] [--role provider|consumer|extension-contributor|pipeline-guard] [--lang esm|ts|python|go|bash] [--transport static|state|exec|ipc|hybrid] [--json]
  harness-spi providers list [--contract <id>] [--json]
  harness-spi providers register --file <descriptor.json> [--json]
  harness-spi providers unregister <contract-id> <provider-id> [--json]
  harness-spi explain [contract-id] [--range <semver-range>] [--include-prerelease] [--cardinality singleton|collection|pipeline] [--workspace <dir>] [--json]
  harness-spi bind <contract-id> [provider-id|builtin|disabled|auto] [--range <semver-range>] [--scope user|workspace] [--workspace <dir>] [--json]
  harness-spi verify <contract-id> [provider-id] [--contract-version <semver>] [--descriptor <file>] [--json]
  harness-spi events test <contract-id> [--type <event-type>] [--subject <path>] [--json]
  harness-spi doctor [--prune] [--json]
  harness-spi serve [--port 4173] [--host 127.0.0.1] [--catalog-dir <dir>]
  harness-spi mcp
`;
}

async function main() {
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
    const opts = { host, port };
    if (typeof flags['catalog-dir'] === 'string') opts.catalogDir = path.resolve(flags['catalog-dir']);
    const srv = await startCatalogServer(opts);
    process.stdout.write(
      `${JSON.stringify({ ok: true, listening: srv.baseUrl, wellKnown: srv.wellKnownUrl }, null, 2)}\n`,
    );
    return;
  }

  let res;
  if (cmd === 'catalog' && (sub === 'discover' || !sub)) {
    res = await runCliAction('catalog.discover', {});
  } else if (cmd === 'search') {
    res = await runCliAction('search', {
      q: positional.slice(1).join(' '),
      kind: flags.kind,
      cardinality: flags.cardinality,
      transport: flags.transport,
      lang: flags.lang,
      feature: flags.feature,
      tag: flags.tag,
      maxTokens: flags['max-tokens'],
      limit: flags.limit,
    });
  } else if (cmd === 'contract' && sub === 'get') {
    res = await runCliAction('contract.get', {
      contract: arg1 || flags.contract,
      version: flags.version || null,
      range: flags.range || null,
      fields: flags.fields,
    });
  } else if (cmd === 'contract' && sub === 'versions') {
    res = await runCliAction('contract.versions', { contract: arg1 || flags.contract });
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
    res = await runCliAction('contract.lint', { path: arg1 || flags.dir || flags.file });
  } else if (cmd === 'contract' && sub === 'diff') {
    res = await runCliAction('contract.diff', { oldPath: arg1, newPath: arg2 });
  } else if (cmd === 'contract' && sub === 'publish') {
    res = await runCliAction('contract.publish', {
      dir: arg1 || flags.dir,
      registry: flags.registry,
      tokenEnv: flags['token-env'],
    });
  } else if (cmd === 'federate' && (sub === 'register' || !sub)) {
    res = await runCliAction('federate.register', {
      wellKnownUrl: arg1 || sub || flags.url,
      registry: flags.registry,
      tokenEnv: flags['token-env'],
    });
  } else if (cmd === 'feed') {
    res = await runCliAction('feed', { registry: flags.registry });
  } else if (cmd === 'base-objects' && sub === 'get') {
    res = await runCliAction('baseObjects.get', { id: arg1 || flags.id, lang: flags.lang, fields: flags.fields });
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
    const file = flags.file || arg1;
    if (!file) throw new Error('Missing --file <descriptor.json>');
    const descriptor = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    res = await runCliAction('providers.register', { descriptor });
  } else if (cmd === 'providers' && sub === 'unregister') {
    res = await runCliAction('providers.unregister', { contract: arg1, provider: arg2 });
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
      scope: flags.scope || 'user',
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
    });
  } else if (cmd === 'doctor') {
    res = await runCliAction('doctor', { prune: Boolean(flags.prune) });
  } else {
    throw new Error(`Unknown command: ${positional.join(' ')}`);
  }

  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  if (res && res.ok === false) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${JSON.stringify({ ok: false, error: err.message })}\n`);
  process.exit(1);
});
