// Pluggable Transport SPI Hierarchy (`abstract class SpiTransport<TConfig>`) + Concrete Drivers & Registry.
// Consumers and extensions can register custom transports (e.g. NATS, gRPC, WASM) via container.useTransport(...).
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {
  SPI_VERSION,
  deepExpandTilde,
  expandTilde,
  readJsonSafe,
  workspaceHash,
} from './paths.mts';
import { resolveProviderContractVersion } from './semver.mts';
import type {
  ExecTransportConfig,
  HealthCheckResult,
  IpcTransportConfig,
  ProviderDescriptor,
  StateTransportConfig,
  TransportInvokeResult,
  WireRequestContext,
  WireRequestEnvelope,
} from './types.mts';

export interface TransportInvokeContext<TConfig = unknown> {
  readonly descriptor: ProviderDescriptor;
  readonly config: TConfig;
  readonly op: string;
  readonly params: Record<string, unknown>;
  readonly context: WireRequestContext;
  readonly env: NodeJS.ProcessEnv;
  readonly defaultTimeoutMs: number;
}

export abstract class SpiTransport<TConfig = unknown> {
  abstract readonly kind: string;
  readonly requiresStrictPermissions: boolean = false;

  extractConfig(descriptor: ProviderDescriptor): TConfig | null {
    const direct = (descriptor as unknown as Record<string, unknown>)[this.kind];
    if (descriptor.transport === this.kind && direct !== undefined) {
      return direct as TConfig;
    }
    const hybrid = descriptor.transports?.[this.kind];
    if (hybrid !== undefined) {
      return hybrid as TConfig;
    }
    return null;
  }

  checkHealth(_config: TConfig, _env: NodeJS.ProcessEnv): HealthCheckResult {
    return { ok: true, status: 'healthy' };
  }

  abstract invoke<TResult = unknown>(ctx: TransportInvokeContext<TConfig>): Promise<TransportInvokeResult<TResult>>;
}

export class StaticTransport extends SpiTransport<Record<string, unknown>> {
  override readonly kind = 'static';

  override async invoke<TResult = unknown>(
    ctx: TransportInvokeContext<Record<string, unknown>>,
  ): Promise<TransportInvokeResult<TResult>> {
    const expanded = deepExpandTilde(ctx.config, ctx.env);
    if (Object.prototype.hasOwnProperty.call(expanded, ctx.op)) {
      return { ok: true, result: expanded[ctx.op] as TResult, transport: 'static' };
    }
    if (ctx.descriptor.contract === 'harness-discovery@1') {
      const detectBlock = expanded.detect as { harnesses?: Record<string, { configDir?: string }>; updatedAt?: string } | undefined;
      if (ctx.op === 'resolve-homes' && detectBlock?.harnesses) {
        const homes: Record<string, string> = {};
        for (const [k, v] of Object.entries(detectBlock.harnesses)) {
          if (v?.configDir) homes[k] = v.configDir;
        }
        return {
          ok: true,
          result: { homes, updatedAt: detectBlock.updatedAt || null } as TResult,
          transport: 'static',
        };
      }
      if (ctx.op === 'get-harness' && detectBlock?.harnesses) {
        const targetId = String(ctx.params.id ?? '');
        return {
          ok: true,
          result: { harness: detectBlock.harnesses[targetId] ?? null } as TResult,
          transport: 'static',
        };
      }
    }
    return {
      ok: false,
      transport: 'static',
      error: { code: 'UNSUPPORTED_OP', message: `Static provider "${ctx.descriptor.id}" has no entry for op "${ctx.op}"` },
    };
  }
}

export class StateTransport extends SpiTransport<StateTransportConfig> {
  override readonly kind = 'state';

  override checkHealth(config: StateTransportConfig, env: NodeJS.ProcessEnv): HealthCheckResult {
    if (config.registryFile) {
      const p = expandTilde(config.registryFile, env);
      if (!fs.existsSync(p)) {
        return { ok: false, status: 'stale', reason: `state file missing: ${p}` };
      }
    }
    return { ok: true, status: 'healthy' };
  }

  override async invoke<TResult = unknown>(
    ctx: TransportInvokeContext<StateTransportConfig>,
  ): Promise<TransportInvokeResult<TResult>> {
    const regFile = ctx.config.registryFile ? expandTilde(ctx.config.registryFile, ctx.env) : null;
    if (!regFile || !fs.existsSync(regFile)) {
      return { ok: false, transport: 'state', error: { code: 'UNAVAILABLE', message: `State file missing: ${String(regFile)}` } };
    }

    let stale = false;
    if (ctx.config.maxStalenessMs) {
      try {
        const age = Date.now() - fs.statSync(regFile).mtimeMs;
        if (age > Number(ctx.config.maxStalenessMs)) stale = true;
      } catch {
        // ignore stat errors
      }
    }

    const reg = readJsonSafe<Record<string, unknown> | null>(regFile, null);
    if (!reg) {
      return { ok: false, transport: 'state', error: { code: 'INTERNAL', message: `Unreadable JSON state file: ${regFile}` } };
    }

    if (ctx.descriptor.contract === 'harness-discovery@1') {
      const harnesses = deepExpandTilde((reg.harnesses as Record<string, Record<string, unknown>>) || {}, ctx.env);
      if (ctx.op === 'detect') {
        const detected = new Set<string>(Array.isArray(reg.detectedIds) ? (reg.detectedIds as string[]) : []);
        const repoRoot = typeof ctx.params.repoRoot === 'string' ? ctx.params.repoRoot : null;
        if (ctx.params.scope === 'project' && repoRoot && ctx.config.workspacesDir) {
          const wsFile = path.join(expandTilde(ctx.config.workspacesDir, ctx.env), `${workspaceHash(repoRoot)}.json`);
          const ws = readJsonSafe<{ detectedIds?: string[]; harnesses?: Record<string, Record<string, unknown>> } | null>(wsFile, null);
          if (ws && Array.isArray(ws.detectedIds)) {
            for (const id of ws.detectedIds) detected.add(id);
            if (ws.harnesses && typeof ws.harnesses === 'object') {
              for (const [k, v] of Object.entries(ws.harnesses)) {
                harnesses[k] = { ...(harnesses[k] || {}), ...deepExpandTilde(v, ctx.env) };
              }
            }
          }
        }
        return {
          ok: true,
          transport: 'state',
          meta: { stale },
          result: { detectedIds: [...detected], harnesses, updatedAt: (reg.updatedAt as string) || null } as TResult,
        };
      }
      if (ctx.op === 'resolve-homes') {
        const homes: Record<string, string> = {};
        for (const [id, h] of Object.entries(harnesses)) {
          if (typeof h?.configDir === 'string') homes[id] = h.configDir;
        }
        return {
          ok: true,
          transport: 'state',
          meta: { stale },
          result: { homes, updatedAt: (reg.updatedAt as string) || null } as TResult,
        };
      }
      if (ctx.op === 'get-harness') {
        const targetId = typeof ctx.params.id === 'string' ? ctx.params.id : '';
        const detailDir = ctx.config.harnessesDir ? expandTilde(ctx.config.harnessesDir, ctx.env) : null;
        const detail = detailDir && targetId ? readJsonSafe<Record<string, unknown> | null>(path.join(detailDir, `${targetId}.json`), null) : null;
        return {
          ok: true,
          transport: 'state',
          meta: { stale },
          result: { harness: deepExpandTilde(detail || harnesses[targetId] || null, ctx.env) } as TResult,
        };
      }
    }

    if (Object.prototype.hasOwnProperty.call(reg, ctx.op)) {
      return { ok: true, transport: 'state', meta: { stale }, result: deepExpandTilde(reg[ctx.op], ctx.env) as TResult };
    }
    return {
      ok: false,
      transport: 'state',
      error: { code: 'UNSUPPORTED_OP', message: `State transport cannot satisfy op "${ctx.op}"` },
    };
  }
}

export class ExecTransport extends SpiTransport<ExecTransportConfig> {
  override readonly kind = 'exec';
  override readonly requiresStrictPermissions = true;

  override checkHealth(config: ExecTransportConfig): HealthCheckResult {
    if (config.command && path.isAbsolute(config.command) && !fs.existsSync(config.command)) {
      return { ok: false, status: 'stale', reason: `executable missing: ${config.command}` };
    }
    const scriptArg = config.args?.[0];
    if (scriptArg && path.isAbsolute(scriptArg) && !fs.existsSync(scriptArg)) {
      return { ok: false, status: 'stale', reason: `script missing: ${scriptArg}` };
    }
    return { ok: true, status: 'healthy' };
  }

  override invoke<TResult = unknown>(ctx: TransportInvokeContext<ExecTransportConfig>): Promise<TransportInvokeResult<TResult>> {
    if (!ctx.config.command) {
      return Promise.resolve({ ok: false, transport: 'exec', error: { code: 'UNAVAILABLE', message: 'exec transport not configured' } });
    }
    const timeoutMs = Math.max(100, Number(ctx.config.timeoutMs) || ctx.defaultTimeoutMs);
    const reqEnvelope: WireRequestEnvelope = {
      spi: SPI_VERSION,
      id: `req_${crypto.randomBytes(6).toString('hex')}`,
      contract: ctx.descriptor.contract,
      contractVersion: resolveProviderContractVersion(ctx.descriptor) ?? undefined,
      op: ctx.op,
      params: ctx.params || {},
      context: { ...ctx.context, deadlineMs: timeoutMs },
    };
    const started = Date.now();

    return new Promise((resolve) => {
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (val: TransportInvokeResult<TResult>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(val);
      };

      const child = spawn(ctx.config.command, Array.isArray(ctx.config.args) ? [...ctx.config.args] : [], {
        env: { ...ctx.env, ...(ctx.config.env || {}), HARNESS_SPI_VERSION: SPI_VERSION },
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });

      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        finish({
          ok: false,
          transport: 'exec',
          error: { code: 'TIMEOUT', message: `Provider "${ctx.descriptor.id}" timed out after ${timeoutMs}ms`, retryable: true },
        });
      }, timeoutMs);

      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString('utf8');
      });
      child.on('error', (err) => {
        finish({
          ok: false,
          transport: 'exec',
          error: { code: 'UNAVAILABLE', message: err.message, retryable: true },
        });
      });
      child.on('close', (code) => {
        const durationMs = Date.now() - started;
        const trimmed = stdout.trim();
        if (!trimmed) {
          finish({
            ok: false,
            transport: 'exec',
            error: {
              code: 'INTERNAL',
              message: `Provider "${ctx.descriptor.id}" exited (${code}) with empty stdout${stderr ? `: ${stderr.trim()}` : ''}`,
            },
          });
          return;
        }
        let parsed: Record<string, unknown>;
        try {
          const lines = trimmed.split('\n').filter(Boolean);
          parsed = JSON.parse(lines[lines.length - 1] ?? '') as Record<string, unknown>;
        } catch (err) {
          finish({
            ok: false,
            transport: 'exec',
            error: {
              code: 'SCHEMA_MISMATCH',
              message: `Invalid JSON response from "${ctx.descriptor.id}": ${err instanceof Error ? err.message : String(err)}`,
            },
          });
          return;
        }
        if (parsed.ok === false) {
          finish({
            ok: false,
            transport: 'exec',
            error: (parsed.error as TransportInvokeResult['error']) || { code: 'INTERNAL', message: 'Provider returned ok:false' },
            meta: { durationMs },
          });
          return;
        }
        if (parsed.ok !== true) {
          finish({
            ok: false,
            transport: 'exec',
            error: { code: 'SCHEMA_MISMATCH', message: 'Response envelope missing boolean "ok"' },
          });
          return;
        }
        finish({
          ok: true,
          transport: 'exec',
          result: parsed.result as TResult,
          meta: { ...((parsed.meta as Record<string, unknown>) || {}), durationMs },
        });
      });

      child.stdin.end(`${JSON.stringify(reqEnvelope)}\n`);
    });
  }
}

export class IpcTransport extends SpiTransport<IpcTransportConfig> {
  override readonly kind = 'ipc';
  override readonly requiresStrictPermissions = true;

  override checkHealth(config: IpcTransportConfig, env: NodeJS.ProcessEnv): HealthCheckResult {
    if (config.protocol === 'unix' && config.socketPath) {
      const sp = expandTilde(config.socketPath, env);
      if (!fs.existsSync(sp)) {
        return { ok: false, status: 'stale', reason: `unix socket missing: ${sp}` };
      }
    }
    return { ok: true, status: 'healthy' };
  }

  override invoke<TResult = unknown>(ctx: TransportInvokeContext<IpcTransportConfig>): Promise<TransportInvokeResult<TResult>> {
    const timeoutMs = Math.max(100, Number(ctx.config.timeoutMs) || ctx.defaultTimeoutMs);
    if (ctx.config.protocol === 'unix' && ctx.config.socketPath) {
      return this.invokeSocket<TResult>(expandTilde(ctx.config.socketPath, ctx.env), ctx, timeoutMs);
    }
    if (ctx.config.protocol === 'pipe' && ctx.config.pipeName) {
      return this.invokeSocket<TResult>(ctx.config.pipeName, ctx, timeoutMs);
    }
    if (ctx.config.protocol === 'http' || ctx.config.protocol === 'https') {
      return this.invokeHttp<TResult>(ctx, timeoutMs);
    }
    if (ctx.config.protocol === 'mcp-bridge') {
      return this.invokeMcpBridge<TResult>(ctx, timeoutMs);
    }
    return Promise.resolve({
      ok: false,
      transport: 'ipc',
      error: { code: 'INVALID_REQUEST', message: `Unsupported IPC protocol: ${String(ctx.config.protocol)}` },
    });
  }

  private invokeSocket<TResult>(
    socketTarget: string,
    ctx: TransportInvokeContext<IpcTransportConfig>,
    timeoutMs: number,
  ): Promise<TransportInvokeResult<TResult>> {
    const reqEnvelope: WireRequestEnvelope = {
      spi: SPI_VERSION,
      id: `req_${crypto.randomBytes(6).toString('hex')}`,
      contract: ctx.descriptor.contract,
      contractVersion: resolveProviderContractVersion(ctx.descriptor) ?? undefined,
      op: ctx.op,
      params: ctx.params || {},
      context: { ...ctx.context, deadlineMs: timeoutMs },
    };
    const started = Date.now();

    return new Promise((resolve) => {
      let buf = '';
      let settled = false;
      const finish = (val: TransportInvokeResult<TResult>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          sock.destroy();
        } catch {
          // ignore
        }
        resolve(val);
      };

      const sock = net.createConnection(socketTarget);
      const timer = setTimeout(() => {
        finish({
          ok: false,
          transport: 'ipc',
          error: { code: 'TIMEOUT', message: `IPC socket timed out after ${timeoutMs}ms`, retryable: true },
        });
      }, timeoutMs);

      sock.on('connect', () => {
        sock.write(`${JSON.stringify(reqEnvelope)}\n`);
      });
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const idx = buf.indexOf('\n');
        if (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            if (parsed.ok === true) {
              finish({ ok: true, transport: 'ipc', result: parsed.result as TResult, meta: { durationMs: Date.now() - started } });
            } else {
              finish({
                ok: false,
                transport: 'ipc',
                error: (parsed.error as TransportInvokeResult['error']) || { code: 'INTERNAL', message: 'IPC error' },
              });
            }
          } catch (err) {
            finish({ ok: false, transport: 'ipc', error: { code: 'SCHEMA_MISMATCH', message: err instanceof Error ? err.message : String(err) } });
          }
        }
      });
      sock.on('error', (err) => {
        finish({ ok: false, transport: 'ipc', error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
      });
    });
  }

  private invokeHttp<TResult>(
    ctx: TransportInvokeContext<IpcTransportConfig>,
    timeoutMs: number,
  ): Promise<TransportInvokeResult<TResult>> {
    let url: URL;
    try {
      url = new URL(ctx.config.endpoint ?? '');
    } catch {
      return Promise.resolve({ ok: false, transport: 'ipc', error: { code: 'INVALID_REQUEST', message: 'Invalid IPC URL' } });
    }
    const isLoopback = ['127.0.0.1', '::1', '[::1]', 'localhost'].includes(url.hostname);
    if (url.protocol === 'http:' && !isLoopback) {
      return Promise.resolve({
        ok: false,
        transport: 'ipc',
        error: { code: 'PERMISSION_DENIED', message: 'Plaintext HTTP IPC is restricted strictly to loopback hosts' },
      });
    }
    if (url.protocol === 'https:' && !isLoopback && !ctx.config.allowRemoteHttps) {
      return Promise.resolve({
        ok: false,
        transport: 'ipc',
        error: { code: 'PERMISSION_DENIED', message: 'Remote HTTPS IPC requires explicit allowRemoteHttps: true' },
      });
    }

    let token = '';
    if (ctx.config.tokenFile) {
      const tf = expandTilde(ctx.config.tokenFile, ctx.env);
      if (fs.existsSync(tf)) token = fs.readFileSync(tf, 'utf8').trim();
    } else if (ctx.config.tokenEnv && ctx.env[ctx.config.tokenEnv]) {
      token = String(ctx.env[ctx.config.tokenEnv]).trim();
    }

    const reqBody = JSON.stringify({
      spi: SPI_VERSION,
      id: `req_${crypto.randomBytes(6).toString('hex')}`,
      contract: ctx.descriptor.contract,
      contractVersion: resolveProviderContractVersion(ctx.descriptor) ?? undefined,
      op: ctx.op,
      params: ctx.params || {},
      context: { ...ctx.context, deadlineMs: timeoutMs },
    });
    const started = Date.now();
    const client = url.protocol === 'https:' ? https : http;

    return new Promise((resolve) => {
      const req = client.request(
        url,
        {
          method: 'POST',
          timeout: timeoutMs,
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(reqBody),
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
        },
        (res) => {
          let body = '';
          res.on('data', (d: Buffer) => {
            body += d.toString('utf8');
          });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(body) as Record<string, unknown>;
              if (parsed.ok === true) {
                resolve({ ok: true, transport: 'ipc', result: parsed.result as TResult, meta: { durationMs: Date.now() - started } });
              } else {
                resolve({
                  ok: false,
                  transport: 'ipc',
                  error: (parsed.error as TransportInvokeResult['error']) || { code: 'INTERNAL', message: `HTTP ${res.statusCode}` },
                });
              }
            } catch (err) {
              resolve({ ok: false, transport: 'ipc', error: { code: 'SCHEMA_MISMATCH', message: err instanceof Error ? err.message : String(err) } });
            }
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        resolve({ ok: false, transport: 'ipc', error: { code: 'TIMEOUT', message: `HTTP IPC timed out after ${timeoutMs}ms`, retryable: true } });
      });
      req.on('error', (err) => {
        resolve({ ok: false, transport: 'ipc', error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
      });
      req.end(reqBody);
    });
  }

  private invokeMcpBridge<TResult>(
    ctx: TransportInvokeContext<IpcTransportConfig>,
    timeoutMs: number,
  ): Promise<TransportInvokeResult<TResult>> {
    const toolName = ctx.config.opToolMap?.[ctx.op];
    if (!toolName || !ctx.config.command) {
      return Promise.resolve({
        ok: false,
        transport: 'ipc',
        error: { code: 'UNSUPPORTED_OP', message: `mcp-bridge has no tool mapping for op "${ctx.op}"` },
      });
    }
    const started = Date.now();
    return new Promise((resolve) => {
      let buf = '';
      let settled = false;
      const finish = (val: TransportInvokeResult<TResult>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve(val);
      };
      const child = spawn(ctx.config.command ?? '', Array.isArray(ctx.config.args) ? [...ctx.config.args] : [], {
        env: { ...ctx.env, ...(ctx.config.env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });
      const timer = setTimeout(() => {
        finish({ ok: false, transport: 'ipc', error: { code: 'TIMEOUT', message: `mcp-bridge timed out after ${timeoutMs}ms`, retryable: true } });
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        let idx: number;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as {
              id?: number;
              error?: { message: string };
              result?: { structuredContent?: unknown; content?: Array<{ text?: string }> };
            };
            if (msg.id === 2) {
              if (msg.error) {
                finish({ ok: false, transport: 'ipc', error: { code: 'INTERNAL', message: msg.error.message } });
              } else {
                const sc = msg.result?.structuredContent;
                const txt = msg.result?.content?.[0]?.text;
                let result: unknown = sc;
                if (result === undefined && typeof txt === 'string') {
                  try {
                    result = JSON.parse(txt);
                  } catch {
                    result = { text: txt };
                  }
                }
                finish({
                  ok: true,
                  transport: 'ipc',
                  result: result as TResult,
                  meta: { durationMs: Date.now() - started, bridgedTool: toolName },
                });
              }
            }
          } catch {
            // ignore non-json line
          }
        }
      });
      child.on('error', (err) => {
        finish({ ok: false, transport: 'ipc', error: { code: 'UNAVAILABLE', message: err.message } });
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: toolName, arguments: ctx.params || {} } })}\n`);
      child.stdin.end();
    });
  }
}

export interface RegisteredSpiTransport {
  readonly kind: string;
  readonly requiresStrictPermissions: boolean;
  extractConfig(descriptor: ProviderDescriptor): unknown;
  checkHealth(config: unknown, env: NodeJS.ProcessEnv): HealthCheckResult;
  invoke<TResult = unknown>(ctx: TransportInvokeContext<unknown>): Promise<TransportInvokeResult<TResult>>;
}

function adaptTransport<TConfig>(transport: SpiTransport<TConfig> | RegisteredSpiTransport): RegisteredSpiTransport {
  if (!(transport instanceof SpiTransport)) {
    return transport;
  }
  return {
    kind: transport.kind,
    requiresStrictPermissions: transport.requiresStrictPermissions,
    extractConfig(descriptor: ProviderDescriptor): unknown {
      return transport.extractConfig(descriptor);
    },
    checkHealth(config: unknown, env: NodeJS.ProcessEnv): HealthCheckResult {
      return transport.checkHealth(config as TConfig, env);
    },
    invoke<TResult = unknown>(ctx: TransportInvokeContext<unknown>): Promise<TransportInvokeResult<TResult>> {
      return transport.invoke<TResult>(ctx as TransportInvokeContext<TConfig>);
    },
  };
}

export class TransportRegistry {
  private readonly transports = new Map<string, RegisteredSpiTransport>();

  constructor(initial: readonly RegisteredSpiTransport[] = []) {
    for (const t of initial) this.register(t);
  }

  static createDefault(): TransportRegistry {
    return new TransportRegistry()
      .register(new StaticTransport())
      .register(new StateTransport())
      .register(new ExecTransport())
      .register(new IpcTransport());
  }

  register<TConfig>(transport: SpiTransport<TConfig> | RegisteredSpiTransport): this {
    this.transports.set(transport.kind, adaptTransport(transport));
    return this;
  }

  get(kind: string): RegisteredSpiTransport | undefined {
    return this.transports.get(kind);
  }

  has(kind: string): boolean {
    return this.transports.has(kind);
  }

  kinds(): string[] {
    return [...this.transports.keys()];
  }

  clone(): TransportRegistry {
    return new TransportRegistry([...this.transports.values()]);
  }
}
