#!/usr/bin/env node
// Studio Auto-Rebuild & Antigravity MCP Server Hot-Refresh Watcher.
// Rebuilds assets/studio.html when Studio UI files change and calls Antigravity's
// RefreshMcpServers RPC when MCP server/tool files change (or on-demand via --refresh-only).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStudio, type BuildStudioResult } from './build-studio.mts';

export const DEFAULT_MCP_SERVER_NAME = 'harness-spi_harness-spi';

const UI_WATCH_PATHS: ReadonlySet<string> = new Set([
  'studio/main.ts',
  'studio/types.ts',
  'studio/styles.css',
  'studio/build-studio.mts',
]);

const SERVER_WATCH_PATHS: ReadonlySet<string> = new Set([
  'lib/mcp.mts',
  'scripts/harness-spi.mts',
  'mcp_config.json',
  'package.json',
]);

export type StudioChangeKind = 'ui' | 'server' | 'both' | 'ignore';

export interface McpRefreshTarget {
  readonly serverName: string;
  readonly address: string;
  readonly csrfToken: string;
}

export interface McpRefreshResult {
  readonly ok: boolean;
  readonly skipped?: boolean;
  readonly statusCode?: number;
  readonly serverName: string;
  readonly reason?: string;
}

export interface McpRefreshStrategy {
  refresh(serverName: string): Promise<McpRefreshResult>;
}

export interface StudioBuildStrategy {
  build(): Promise<BuildStudioResult>;
}

export interface StudioWatchEvent {
  readonly kind: StudioChangeKind;
  readonly changedPaths: readonly string[];
  readonly built?: BuildStudioResult;
  readonly refreshed?: McpRefreshResult;
  readonly error?: string;
  readonly timestamp: string;
}

export interface StudioWatcherOptions {
  readonly rootDir?: string;
  readonly serverName?: string;
  readonly debounceMs?: number;
  readonly refreshOnUiBuild?: boolean;
  readonly env?: NodeJS.ProcessEnv;
  readonly builder?: StudioBuildStrategy;
  readonly refresher?: McpRefreshStrategy;
  readonly onEvent?: (event: StudioWatchEvent) => void;
}

export interface StudioWatcherHandle {
  readonly watchedPaths: readonly string[];
  flush(changedRelPaths: readonly string[]): Promise<StudioWatchEvent>;
  close(): void;
}

export interface WatchCliOptions {
  readonly refreshOnly: boolean;
  readonly refreshOnUi: boolean;
  readonly initialBuild: boolean;
  readonly serverName: string;
  readonly debounceMs: number;
}

function normalizeRelPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function resolveAntigravityRefreshTarget(
  serverName: string = DEFAULT_MCP_SERVER_NAME,
  env: NodeJS.ProcessEnv = process.env,
): McpRefreshTarget | null {
  const csrfToken = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!csrfToken) return null;
  const address = String(env.ANTIGRAVITY_LS_ADDRESS || 'localhost:5387').trim() || 'localhost:5387';
  return { serverName, address, csrfToken };
}

export class AntigravityMcpRefreshStrategy implements McpRefreshStrategy {
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;

  constructor(env: NodeJS.ProcessEnv = process.env, timeoutMs = 5000) {
    this.env = env;
    this.timeoutMs = timeoutMs;
  }

  async refresh(serverName: string = DEFAULT_MCP_SERVER_NAME): Promise<McpRefreshResult> {
    const target = resolveAntigravityRefreshTarget(serverName, this.env);
    if (!target) {
      return {
        ok: true,
        skipped: true,
        serverName,
        reason: 'ANTIGRAVITY_CSRF_TOKEN not set',
      };
    }

    const endpoint = `http://${target.address}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-codeium-csrf-token': target.csrfToken,
        },
        body: JSON.stringify({ serverName: target.serverName }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        return {
          ok: false,
          statusCode: response.status,
          serverName: target.serverName,
          reason: body ? `HTTP ${response.status}: ${body.slice(0, 200)}` : `HTTP ${response.status}`,
        };
      }
      return {
        ok: true,
        statusCode: response.status,
        serverName: target.serverName,
      };
    } catch (err) {
      return {
        ok: false,
        serverName: target.serverName,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  }
}

export class DefaultStudioBuildStrategy implements StudioBuildStrategy {
  async build(): Promise<BuildStudioResult> {
    return buildStudio();
  }
}

export async function refreshAntigravityMcpServer(
  opts: { readonly serverName?: string; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<McpRefreshResult> {
  const strategy = new AntigravityMcpRefreshStrategy(opts.env ?? process.env);
  return strategy.refresh(opts.serverName ?? DEFAULT_MCP_SERVER_NAME);
}

// EIP Content-Based Router: routes changed repository paths to UI build, MCP refresh, both, or ignore.
export function classifyStudioChange(relPaths: readonly string[]): StudioChangeKind {
  let hasUi = false;
  let hasServer = false;
  for (const raw of relPaths) {
    const normalized = normalizeRelPath(raw);
    if (UI_WATCH_PATHS.has(normalized)) hasUi = true;
    if (SERVER_WATCH_PATHS.has(normalized)) hasServer = true;
  }
  if (hasUi && hasServer) return 'both';
  if (hasUi) return 'ui';
  if (hasServer) return 'server';
  return 'ignore';
}

export class StudioDevWatcher {
  private readonly rootDir: string;
  private readonly serverName: string;
  private readonly debounceMs: number;
  private readonly refreshOnUiBuild: boolean;
  private readonly builder: StudioBuildStrategy;
  private readonly refresher: McpRefreshStrategy;
  private readonly onEvent?: (event: StudioWatchEvent) => void;
  private queue: Promise<StudioWatchEvent> = Promise.resolve({
    kind: 'ignore',
    changedPaths: [],
    timestamp: new Date(0).toISOString(),
  });

  constructor(options: StudioWatcherOptions = {}) {
    this.rootDir = path.resolve(options.rootDir ?? path.resolve(fileURLToPath(new URL('..', import.meta.url))));
    this.serverName = options.serverName ?? DEFAULT_MCP_SERVER_NAME;
    this.debounceMs = options.debounceMs ?? 150;
    this.refreshOnUiBuild = Boolean(options.refreshOnUiBuild);
    this.builder = options.builder ?? new DefaultStudioBuildStrategy();
    this.refresher = options.refresher ?? new AntigravityMcpRefreshStrategy(options.env ?? process.env);
    this.onEvent = options.onEvent;
  }

  handleChangeBatch(relPaths: readonly string[]): Promise<StudioWatchEvent> {
    const unique = [...new Set(relPaths.map(normalizeRelPath).filter(Boolean))].sort();
    const next = this.queue.then(async (): Promise<StudioWatchEvent> => {
      const kind = classifyStudioChange(unique);
      const timestamp = new Date().toISOString();
      if (kind === 'ignore') {
        const ev: StudioWatchEvent = { kind, changedPaths: unique, timestamp };
        this.onEvent?.(ev);
        return ev;
      }

      let built: BuildStudioResult | undefined;
      let refreshed: McpRefreshResult | undefined;
      try {
        if (kind === 'ui' || kind === 'both') {
          built = await this.builder.build();
        }
        if (kind === 'server' || kind === 'both' || (kind === 'ui' && this.refreshOnUiBuild)) {
          refreshed = await this.refresher.refresh(this.serverName);
        }
        const ev: StudioWatchEvent = {
          kind,
          changedPaths: unique,
          ...(built ? { built } : {}),
          ...(refreshed ? { refreshed } : {}),
          timestamp,
        };
        this.onEvent?.(ev);
        return ev;
      } catch (err) {
        const ev: StudioWatchEvent = {
          kind,
          changedPaths: unique,
          ...(built ? { built } : {}),
          ...(refreshed ? { refreshed } : {}),
          error: err instanceof Error ? err.message : String(err),
          timestamp,
        };
        this.onEvent?.(ev);
        return ev;
      }
    });
    this.queue = next.catch(() => ({
      kind: 'ignore',
      changedPaths: [],
      timestamp: new Date().toISOString(),
    }));
    return next;
  }

  start(): StudioWatcherHandle {
    const pending = new Set<string>();
    let timer: NodeJS.Timeout | null = null;
    const watchers: fs.FSWatcher[] = [];
    const watchedPaths: string[] = [];

    const flushPending = async (): Promise<StudioWatchEvent> => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const batch = [...pending];
      pending.clear();
      return this.handleChangeBatch(batch);
    };

    const scheduleFlush = (relPath: string): void => {
      const normalized = normalizeRelPath(relPath);
      if (classifyStudioChange([normalized]) === 'ignore') return;
      pending.add(normalized);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void flushPending();
      }, this.debounceMs);
    };

    const watchDirs: readonly { readonly relDir: string; readonly prefix: string }[] = [
      { relDir: 'studio', prefix: 'studio/' },
      { relDir: 'lib', prefix: 'lib/' },
      { relDir: 'scripts', prefix: 'scripts/' },
      { relDir: '.', prefix: '' },
    ];

    for (const entry of watchDirs) {
      const absDir = path.join(this.rootDir, entry.relDir);
      if (!fs.existsSync(absDir)) continue;
      watchedPaths.push(absDir);
      const w = fs.watch(absDir, (_eventType, filename) => {
        if (!filename) return;
        const name = String(filename);
        scheduleFlush(`${entry.prefix}${name}`);
      });
      watchers.push(w);
    }

    return {
      watchedPaths,
      flush: (changedRelPaths: readonly string[]): Promise<StudioWatchEvent> =>
        this.handleChangeBatch(changedRelPaths),
      close: (): void => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        pending.clear();
        for (const w of watchers) {
          w.close();
        }
      },
    };
  }
}

export function parseWatchCliArgs(argv: readonly string[]): WatchCliOptions {
  let refreshOnly = false;
  let refreshOnUi = false;
  let initialBuild = true;
  let serverName = DEFAULT_MCP_SERVER_NAME;
  let debounceMs = 150;

  for (const arg of argv) {
    if (arg === '--refresh-only') refreshOnly = true;
    else if (arg === '--refresh-on-ui') refreshOnUi = true;
    else if (arg === '--no-initial-build') initialBuild = false;
    else if (arg.startsWith('--server=')) serverName = arg.slice('--server='.length).trim() || DEFAULT_MCP_SERVER_NAME;
    else if (arg.startsWith('--debounce=')) {
      const parsed = Number(arg.slice('--debounce='.length));
      if (Number.isFinite(parsed) && parsed >= 10) debounceMs = parsed;
    }
  }

  return { refreshOnly, refreshOnUi, initialBuild, serverName, debounceMs };
}

async function main(): Promise<void> {
  const opts = parseWatchCliArgs(process.argv.slice(2));
  if (opts.refreshOnly) {
    const res = await refreshAntigravityMcpServer({ serverName: opts.serverName });
    process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
    if (!res.ok) process.exitCode = 1;
    return;
  }

  const watcher = new StudioDevWatcher({
    serverName: opts.serverName,
    debounceMs: opts.debounceMs,
    refreshOnUiBuild: opts.refreshOnUi,
    onEvent: (event) => {
      if (event.kind === 'ignore') return;
      process.stdout.write(`${JSON.stringify(event)}\n`);
    },
  });

  if (opts.initialBuild) {
    const built = await buildStudio({ refresh: opts.refreshOnUi, serverName: opts.serverName });
    process.stdout.write(`${JSON.stringify({ kind: 'initial-build', built })}\n`);
  }

  const handle = watcher.start();
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      mode: 'watch:studio',
      serverName: opts.serverName,
      refreshOnUiBuild: opts.refreshOnUi,
      antigravityRefreshConfigured: resolveAntigravityRefreshTarget(opts.serverName) !== null,
      watchedPaths: handle.watchedPaths,
    })}\n`,
  );

  const shutdown = (): void => {
    handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
