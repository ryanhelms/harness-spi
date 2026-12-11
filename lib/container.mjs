// Harness SPI Full Level 0-4 IoC / DI Container.
// Supports 6-tier precedence, static/state/exec/ipc(unix,pipe,http,mcp-bridge)/injected + hybrid opRouting,
// singleton/collection/pipeline cardinalities, circuit-breaker, fail-open/fail-closed, and full explain().
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {
  SPI_VERSION,
  assertValidContractId,
  assertValidProviderId,
  checkDescriptorPermissions,
  contractProvidersDir,
  contractToEnvVar,
  deepExpandTilde,
  expandTilde,
  readJsonSafe,
  resolveSpiHome,
  spiBindingsPath,
  spiConfigPath,
  workspaceHash,
  writeJsonAtomic,
} from './paths.mjs';
import {
  channelToDefaultVersion,
  compareSemver,
  contractVersionMatchesChannel,
  isValidSemver,
  isValidSemverRange,
  resolveProviderContractVersion,
  satisfiesSemver,
} from './semver.mjs';

const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30_000;

export function readSpiConfig({ env = process.env } = {}) {
  const data = readJsonSafe(spiConfigPath(env), null);
  return {
    spiVersion: SPI_VERSION,
    catalogMode: data?.catalogMode || 'http-with-cache',
    catalogs: Array.isArray(data?.catalogs) ? data.catalogs : [],
    timeouts: {
      stateMs: Number(data?.timeouts?.stateMs) || 200,
      ipcMs: Number(data?.timeouts?.ipcMs) || 1500,
      execMs: Number(data?.timeouts?.execMs) || 3000,
    },
    ...(data && typeof data === 'object' ? data : {}),
  };
}

export function readUserBindings({ env = process.env } = {}) {
  const data = readJsonSafe(spiBindingsPath(env), null);
  return {
    spiVersion: SPI_VERSION,
    contracts: data?.contracts && typeof data.contracts === 'object' ? data.contracts : {},
  };
}

export function writeUserBindings(bindings, { env = process.env } = {}) {
  const payload = {
    spiVersion: SPI_VERSION,
    contracts: bindings?.contracts && typeof bindings.contracts === 'object' ? bindings.contracts : {},
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(spiBindingsPath(env), payload);
  return { ok: true, file: spiBindingsPath(env), bindings: payload };
}

export function readWorkspaceBindings(workspaceRoot) {
  if (!workspaceRoot) return null;
  const file = path.join(path.resolve(workspaceRoot), '.harness-spi.json');
  const data = readJsonSafe(file, null);
  if (!data || typeof data !== 'object') return null;
  return { file, bindings: data.bindings || {}, recommendedProviders: data.recommendedProviders || [] };
}

export function bindContract(
  contractId,
  {
    provider = null,
    contractRange = null,
    order = null,
    disabled = null,
    mode = null,
    failMode = null,
    scope = 'user',
    workspaceRoot = null,
    env = process.env,
  } = {},
) {
  assertValidContractId(contractId);
  if (provider !== null && provider !== 'builtin' && provider !== 'disabled' && provider !== 'auto') {
    assertValidProviderId(provider);
  }
  if (contractRange !== null && contractRange !== '' && contractRange !== 'auto' && !isValidSemverRange(contractRange)) {
    throw new Error(`Invalid SemVer contractRange "${contractRange}"`);
  }
  if (scope === 'workspace') {
    if (!workspaceRoot) throw new Error('workspaceRoot is required when scope is "workspace"');
    const file = path.join(path.resolve(workspaceRoot), '.harness-spi.json');
    const current = readJsonSafe(file, { spiVersion: SPI_VERSION, bindings: {} });
    current.bindings = current.bindings || {};
    const prev = current.bindings[contractId] || {};
    const next = { ...prev };
    if (provider === 'auto') {
      delete next.preferred;
      delete next.provider;
    } else if (provider !== null) {
      next.preferred = [provider];
    }
    if (contractRange === '' || contractRange === 'auto') delete next.contractRange;
    else if (contractRange !== null) next.contractRange = contractRange;
    if (Array.isArray(order)) next.order = order.map((id) => assertValidProviderId(id));
    if (Array.isArray(disabled)) next.disabled = disabled.map((id) => assertValidProviderId(id));
    current.bindings[contractId] = next;
    fs.writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    return { ok: true, scope: 'workspace', file, contract: contractId, binding: next };
  }

  const current = readUserBindings({ env });
  const prev = current.contracts[contractId] || {};
  const next = { ...prev };
  if (mode) next.mode = mode;
  if (provider === 'auto') {
    delete next.provider;
  } else if (provider !== null) {
    next.provider = provider;
  }
  if (contractRange === '' || contractRange === 'auto') delete next.contractRange;
  else if (contractRange !== null) next.contractRange = contractRange;
  if (Array.isArray(order)) next.order = order.map((id) => assertValidProviderId(id));
  if (Array.isArray(disabled)) next.disabled = disabled.map((id) => assertValidProviderId(id));
  if (failMode) next.failMode = failMode;
  current.contracts[contractId] = next;
  const saved = writeUserBindings(current, { env });
  return { ok: true, scope: 'user', file: saved.file, contract: contractId, binding: next };
}

export function listRegisteredContracts({ env = process.env } = {}) {
  const dir = path.join(resolveSpiHome(env), 'contracts');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isDirectory()) continue;
    const contractId = ent.name.replace(/__/g, '/');
    out.push(contractId);
  }
  return out;
}

export function listProviders(contractId = null, { env = process.env } = {}) {
  const contracts = contractId ? [assertValidContractId(contractId)] : listRegisteredContracts({ env });
  const results = [];
  for (const cid of contracts) {
    const dir = contractProvidersDir(cid, env);
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
      const file = path.join(dir, ent.name);
      const descriptor = readJsonSafe(file, null);
      if (!descriptor || typeof descriptor !== 'object' || !descriptor.id || descriptor.contract !== cid) continue;
      const perm = checkDescriptorPermissions(file);
      const health = checkDescriptorHealth(descriptor, env);
      results.push({ contract: cid, id: descriptor.id, file, descriptor, permissions: perm, health });
    }
  }
  return results;
}

export function registerProvider(descriptor, { env = process.env } = {}) {
  if (!descriptor || typeof descriptor !== 'object') {
    throw new Error('Provider descriptor must be an object');
  }
  assertValidContractId(descriptor.contract);
  assertValidProviderId(descriptor.id);
  const validTransports = ['static', 'state', 'exec', 'ipc', 'hybrid'];
  if (!validTransports.includes(descriptor.transport)) {
    throw new Error(`Invalid provider transport "${descriptor.transport}" (valid: ${validTransports.join(', ')})`);
  }
  const contractVersion = descriptor.contractVersion
    ? String(descriptor.contractVersion).trim()
    : channelToDefaultVersion(descriptor.contract);
  if (!isValidSemver(contractVersion)) {
    throw new Error(`Invalid SemVer contractVersion "${descriptor.contractVersion}"`);
  }
  if (!contractVersionMatchesChannel(descriptor.contract, contractVersion)) {
    throw new Error(
      `Provider contractVersion "${contractVersion}" does not match compatibility-epoch channel "${descriptor.contract}"`,
    );
  }
  const normalized = {
    spiVersion: SPI_VERSION,
    contract: descriptor.contract,
    contractVersion,
    id: descriptor.id,
    name: descriptor.name || descriptor.id,
    version: descriptor.version || '0.1.0',
    enabled: descriptor.enabled !== false,
    priority: Number.isFinite(Number(descriptor.priority)) ? Number(descriptor.priority) : 100,
    stage: descriptor.stage || 'default',
    features: Array.isArray(descriptor.features) ? [...new Set(descriptor.features.map(String))] : [],
    transport: descriptor.transport,
    ...(descriptor.static ? { static: descriptor.static } : {}),
    ...(descriptor.state ? { state: descriptor.state } : {}),
    ...(descriptor.exec ? { exec: descriptor.exec } : {}),
    ...(descriptor.ipc ? { ipc: descriptor.ipc } : {}),
    ...(descriptor.transports ? { transports: descriptor.transports } : {}),
    ...(descriptor.opRouting ? { opRouting: descriptor.opRouting } : {}),
    ...(descriptor.health ? { health: descriptor.health } : {}),
    metadata: {
      ...(descriptor.metadata && typeof descriptor.metadata === 'object' ? descriptor.metadata : {}),
      registeredAt: new Date().toISOString(),
    },
  };
  const file = path.join(contractProvidersDir(normalized.contract, env), `${normalized.id}.json`);
  writeJsonAtomic(file, normalized);
  return { ok: true, file, descriptor: normalized };
}

export function unregisterProvider(contractId, providerId, { env = process.env } = {}) {
  assertValidContractId(contractId);
  assertValidProviderId(providerId);
  const file = path.join(contractProvidersDir(contractId, env), `${providerId}.json`);
  if (!fs.existsSync(file)) return { ok: false, error: `Provider "${providerId}" not found for ${contractId}` };
  fs.unlinkSync(file);
  return { ok: true, contract: contractId, id: providerId, removed: file };
}

function getTransportConfig(descriptor, kind) {
  if (descriptor.transport === kind && descriptor[kind]) return descriptor[kind];
  if (descriptor.transports && descriptor.transports[kind]) return descriptor.transports[kind];
  return null;
}

export function checkDescriptorHealth(descriptor, env = process.env) {
  if (descriptor.health?.mode === 'file-exists' && descriptor.health.path) {
    const p = expandTilde(descriptor.health.path, env);
    if (!fs.existsSync(p)) return { ok: false, status: 'stale', reason: `missing file: ${p}` };
  }
  const execCfg = getTransportConfig(descriptor, 'exec');
  const stateCfg = getTransportConfig(descriptor, 'state');
  const ipcCfg = getTransportConfig(descriptor, 'ipc');
  const staticCfg = getTransportConfig(descriptor, 'static');

  if (descriptor.transport === 'state' && stateCfg?.registryFile) {
    const p = expandTilde(stateCfg.registryFile, env);
    if (!fs.existsSync(p)) return { ok: false, status: 'stale', reason: `state file missing: ${p}` };
  }
  if (descriptor.transport === 'exec' && execCfg?.command) {
    if (path.isAbsolute(execCfg.command) && !fs.existsSync(execCfg.command)) {
      return { ok: false, status: 'stale', reason: `executable missing: ${execCfg.command}` };
    }
    const scriptArg = execCfg.args?.[0];
    if (scriptArg && path.isAbsolute(scriptArg) && !fs.existsSync(scriptArg)) {
      return { ok: false, status: 'stale', reason: `script missing: ${scriptArg}` };
    }
  }
  if (descriptor.transport === 'ipc' && ipcCfg?.protocol === 'unix' && ipcCfg.socketPath) {
    const sp = expandTilde(ipcCfg.socketPath, env);
    if (!fs.existsSync(sp)) return { ok: false, status: 'stale', reason: `unix socket missing: ${sp}` };
  }
  if (!execCfg && !stateCfg && !ipcCfg && !staticCfg) {
    return { ok: false, status: 'invalid', reason: 'no transport configuration present' };
  }
  return { ok: true, status: 'healthy' };
}

function invokeStatic(descriptor, op, params, env) {
  const cfg = getTransportConfig(descriptor, 'static');
  if (!cfg) return { ok: false, error: { code: 'UNAVAILABLE', message: 'static transport not configured' } };
  const expanded = deepExpandTilde(cfg, env);
  if (Object.prototype.hasOwnProperty.call(expanded, op)) {
    return { ok: true, result: expanded[op], transport: 'static' };
  }
  // Support convenience resolve-homes derived from detect.harnesses for harness-discovery@1
  if (descriptor.contract === 'harness-discovery@1' && op === 'resolve-homes' && expanded.detect?.harnesses) {
    const homes = {};
    for (const [k, v] of Object.entries(expanded.detect.harnesses)) {
      if (v?.configDir) homes[k] = v.configDir;
    }
    return { ok: true, result: { homes, updatedAt: expanded.detect.updatedAt || null }, transport: 'static' };
  }
  if (descriptor.contract === 'harness-discovery@1' && op === 'get-harness' && expanded.detect?.harnesses) {
    return { ok: true, result: { harness: expanded.detect.harnesses[params?.id] || null }, transport: 'static' };
  }
  return {
    ok: false,
    error: { code: 'UNSUPPORTED_OP', message: `Static provider "${descriptor.id}" has no entry for op "${op}"` },
  };
}

function invokeState(descriptor, op, params, env) {
  const cfg = getTransportConfig(descriptor, 'state');
  if (!cfg) return { ok: false, error: { code: 'UNAVAILABLE', message: 'state transport not configured' } };
  const regFile = cfg.registryFile ? expandTilde(cfg.registryFile, env) : null;
  if (!regFile || !fs.existsSync(regFile)) {
    return { ok: false, error: { code: 'UNAVAILABLE', message: `State file missing: ${regFile}` } };
  }
  let stale = false;
  if (cfg.maxStalenessMs) {
    try {
      const age = Date.now() - fs.statSync(regFile).mtimeMs;
      if (age > Number(cfg.maxStalenessMs)) stale = true;
    } catch {
      // ignore
    }
  }
  const reg = readJsonSafe(regFile, null);
  if (!reg) return { ok: false, error: { code: 'INTERNAL', message: `Unreadable JSON state file: ${regFile}` } };

  if (descriptor.contract === 'harness-discovery@1') {
    const harnesses = deepExpandTilde(reg.harnesses || {}, env);
    if (op === 'detect') {
      const detected = new Set(Array.isArray(reg.detectedIds) ? reg.detectedIds : []);
      if (params?.scope === 'project' && params?.repoRoot && cfg.workspacesDir) {
        const wsFile = path.join(expandTilde(cfg.workspacesDir, env), `${workspaceHash(params.repoRoot)}.json`);
        const ws = readJsonSafe(wsFile, null);
        if (ws && Array.isArray(ws.detectedIds)) {
          for (const id of ws.detectedIds) detected.add(id);
          if (ws.harnesses && typeof ws.harnesses === 'object') {
            for (const [k, v] of Object.entries(ws.harnesses)) {
              harnesses[k] = { ...(harnesses[k] || {}), ...deepExpandTilde(v, env) };
            }
          }
        }
      }
      return {
        ok: true,
        transport: 'state',
        meta: { stale },
        result: { detectedIds: [...detected], harnesses, updatedAt: reg.updatedAt || null },
      };
    }
    if (op === 'resolve-homes') {
      const homes = {};
      for (const [id, h] of Object.entries(harnesses)) {
        if (h?.configDir) homes[id] = h.configDir;
      }
      return { ok: true, transport: 'state', meta: { stale }, result: { homes, updatedAt: reg.updatedAt || null } };
    }
    if (op === 'get-harness') {
      const detailDir = cfg.harnessesDir ? expandTilde(cfg.harnessesDir, env) : null;
      const detail = detailDir && params?.id ? readJsonSafe(path.join(detailDir, `${params.id}.json`), null) : null;
      return {
        ok: true,
        transport: 'state',
        meta: { stale },
        result: { harness: deepExpandTilde(detail || harnesses[params?.id] || null, env) },
      };
    }
  }

  // Generic state file lookup by op key
  if (Object.prototype.hasOwnProperty.call(reg, op)) {
    return { ok: true, transport: 'state', meta: { stale }, result: deepExpandTilde(reg[op], env) };
  }
  return {
    ok: false,
    error: { code: 'UNSUPPORTED_OP', message: `State transport cannot satisfy op "${op}"` },
  };
}

function invokeExec(descriptor, op, params, context, env, defaultTimeoutMs) {
  const cfg = getTransportConfig(descriptor, 'exec');
  if (!cfg || !cfg.command) {
    return Promise.resolve({ ok: false, error: { code: 'UNAVAILABLE', message: 'exec transport not configured' } });
  }
  const timeoutMs = Math.max(100, Number(cfg.timeoutMs) || defaultTimeoutMs);
  const reqId = `req_${crypto.randomBytes(6).toString('hex')}`;
  const reqEnvelope = {
    spi: SPI_VERSION,
    id: reqId,
    contract: descriptor.contract,
    contractVersion: resolveProviderContractVersion(descriptor),
    op,
    params: params || {},
    context: { ...context, deadlineMs: timeoutMs },
  };
  const started = Date.now();

  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    const child = spawn(cfg.command, Array.isArray(cfg.args) ? cfg.args : [], {
      env: { ...env, ...(cfg.env || {}), HARNESS_SPI_VERSION: SPI_VERSION },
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
        error: { code: 'TIMEOUT', message: `Provider "${descriptor.id}" timed out after ${timeoutMs}ms`, retryable: true },
      });
    }, timeoutMs);

    child.stdout.on('data', (d) => {
      stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d) => {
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
            message: `Provider "${descriptor.id}" exited (${code}) with empty stdout${stderr ? `: ${stderr.trim()}` : ''}`,
          },
        });
        return;
      }
      let parsed;
      try {
        // Take the last JSON line if any diagnostic preceded it
        const lines = trimmed.split('\n').filter(Boolean);
        parsed = JSON.parse(lines[lines.length - 1]);
      } catch (err) {
        finish({
          ok: false,
          transport: 'exec',
          error: { code: 'SCHEMA_MISMATCH', message: `Invalid JSON response from "${descriptor.id}": ${err.message}` },
        });
        return;
      }
      if (parsed.ok === false) {
        finish({
          ok: false,
          transport: 'exec',
          error: parsed.error || { code: 'INTERNAL', message: 'Provider returned ok:false' },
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
        result: parsed.result,
        meta: { ...(parsed.meta || {}), durationMs },
      });
    });

    child.stdin.end(`${JSON.stringify(reqEnvelope)}\n`);
  });
}

function invokeIpcSocket(socketTarget, descriptor, op, params, context, timeoutMs) {
  const reqId = `req_${crypto.randomBytes(6).toString('hex')}`;
  const reqEnvelope = {
    spi: SPI_VERSION,
    id: reqId,
    contract: descriptor.contract,
    contractVersion: resolveProviderContractVersion(descriptor),
    op,
    params: params || {},
    context: { ...context, deadlineMs: timeoutMs },
  };
  const started = Date.now();

  return new Promise((resolve) => {
    let buf = '';
    let settled = false;
    const finish = (val) => {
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
          const parsed = JSON.parse(line);
          if (parsed.ok === true) {
            finish({ ok: true, transport: 'ipc', result: parsed.result, meta: { durationMs: Date.now() - started } });
          } else {
            finish({ ok: false, transport: 'ipc', error: parsed.error || { code: 'INTERNAL', message: 'IPC error' } });
          }
        } catch (err) {
          finish({ ok: false, transport: 'ipc', error: { code: 'SCHEMA_MISMATCH', message: err.message } });
        }
      }
    });
    sock.on('error', (err) => {
      finish({ ok: false, transport: 'ipc', error: { code: 'UNAVAILABLE', message: err.message, retryable: true } });
    });
  });
}

function invokeIpcHttp(ipcCfg, descriptor, op, params, context, env, timeoutMs) {
  let url;
  try {
    url = new URL(ipcCfg.endpoint);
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
  if (url.protocol === 'https:' && !isLoopback && !ipcCfg.allowRemoteHttps) {
    return Promise.resolve({
      ok: false,
      transport: 'ipc',
      error: { code: 'PERMISSION_DENIED', message: 'Remote HTTPS IPC requires explicit allowRemoteHttps: true' },
    });
  }

  let token = '';
  if (ipcCfg.tokenFile) {
    const tf = expandTilde(ipcCfg.tokenFile, env);
    if (fs.existsSync(tf)) token = fs.readFileSync(tf, 'utf8').trim();
  } else if (ipcCfg.tokenEnv && env[ipcCfg.tokenEnv]) {
    token = String(env[ipcCfg.tokenEnv]).trim();
  }

  const reqBody = JSON.stringify({
    spi: SPI_VERSION,
    id: `req_${crypto.randomBytes(6).toString('hex')}`,
    contract: descriptor.contract,
    contractVersion: resolveProviderContractVersion(descriptor),
    op,
    params: params || {},
    context: { ...context, deadlineMs: timeoutMs },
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
        res.on('data', (d) => {
          body += d.toString('utf8');
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(body);
            if (parsed.ok === true) {
              resolve({ ok: true, transport: 'ipc', result: parsed.result, meta: { durationMs: Date.now() - started } });
            } else {
              resolve({ ok: false, transport: 'ipc', error: parsed.error || { code: 'INTERNAL', message: `HTTP ${res.statusCode}` } });
            }
          } catch (err) {
            resolve({ ok: false, transport: 'ipc', error: { code: 'SCHEMA_MISMATCH', message: err.message } });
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

function invokeIpcMcpBridge(ipcCfg, descriptor, op, params, env, timeoutMs) {
  const toolName = ipcCfg.opToolMap?.[op];
  if (!toolName) {
    return Promise.resolve({
      ok: false,
      transport: 'ipc',
      error: { code: 'UNSUPPORTED_OP', message: `mcp-bridge has no tool mapping for op "${op}"` },
    });
  }
  const started = Date.now();
  return new Promise((resolve) => {
    let buf = '';
    let settled = false;
    const finish = (val) => {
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
    const child = spawn(ipcCfg.command, Array.isArray(ipcCfg.args) ? ipcCfg.args : [], {
      env: { ...env, ...(ipcCfg.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    const timer = setTimeout(() => {
      finish({ ok: false, transport: 'ipc', error: { code: 'TIMEOUT', message: `mcp-bridge timed out after ${timeoutMs}ms`, retryable: true } });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === 2) {
            if (msg.error) {
              finish({ ok: false, transport: 'ipc', error: { code: 'INTERNAL', message: msg.error.message } });
            } else {
              const sc = msg.result?.structuredContent;
              const txt = msg.result?.content?.[0]?.text;
              let result = sc;
              if (result === undefined && typeof txt === 'string') {
                try {
                  result = JSON.parse(txt);
                } catch {
                  result = { text: txt };
                }
              }
              finish({ ok: true, transport: 'ipc', result, meta: { durationMs: Date.now() - started, bridgedTool: toolName } });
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
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: toolName, arguments: params || {} } })}\n`);
    child.stdin.end();
  });
}

async function invokeIpc(descriptor, op, params, context, env, defaultTimeoutMs) {
  const cfg = getTransportConfig(descriptor, 'ipc');
  if (!cfg) return { ok: false, transport: 'ipc', error: { code: 'UNAVAILABLE', message: 'ipc transport not configured' } };
  const timeoutMs = Math.max(100, Number(cfg.timeoutMs) || defaultTimeoutMs);
  if (cfg.protocol === 'unix') {
    return invokeIpcSocket(expandTilde(cfg.socketPath, env), descriptor, op, params, context, timeoutMs);
  }
  if (cfg.protocol === 'pipe') {
    return invokeIpcSocket(cfg.pipeName, descriptor, op, params, context, timeoutMs);
  }
  if (cfg.protocol === 'http' || cfg.protocol === 'https') {
    return invokeIpcHttp(cfg, descriptor, op, params, context, env, timeoutMs);
  }
  if (cfg.protocol === 'mcp-bridge') {
    return invokeIpcMcpBridge(cfg, descriptor, op, params, env, timeoutMs);
  }
  return { ok: false, transport: 'ipc', error: { code: 'INVALID_REQUEST', message: `Unsupported IPC protocol: ${cfg.protocol}` } };
}

export function createSpiContainer({
  env = process.env,
  workspaceRoot = null,
  caller = 'harness-spi@0.2.0',
  injected = {},
} = {}) {
  const config = readSpiConfig({ env });
  const circuitState = new Map();

  function isCircuitOpen(key) {
    const st = circuitState.get(key);
    if (!st) return false;
    if (st.openUntil && Date.now() < st.openUntil) return true;
    if (st.openUntil && Date.now() >= st.openUntil) {
      circuitState.delete(key);
    }
    return false;
  }

  function recordSuccess(key) {
    circuitState.delete(key);
  }

  function recordFailure(key) {
    const prev = circuitState.get(key) || { failures: 0, openUntil: 0 };
    const failures = prev.failures + 1;
    const openUntil = failures >= CIRCUIT_FAILURE_THRESHOLD ? Date.now() + CIRCUIT_COOLDOWN_MS : 0;
    circuitState.set(key, { failures, openUntil });
  }

  async function invokeDescriptor(entry, op, params) {
    const { descriptor, file, permissions } = entry;
    const context = {
      caller,
      workspace: workspaceRoot ? path.resolve(workspaceRoot) : null,
      traceId: `tr_${crypto.randomBytes(4).toString('hex')}`,
    };

    const route =
      descriptor.transport === 'hybrid'
        ? descriptor.opRouting?.[op] || Object.keys(descriptor.transports || {})
        : [descriptor.transport];

    let lastErr = { code: 'UNAVAILABLE', message: `No usable transport for op "${op}"` };
    for (const kind of route) {
      if ((kind === 'exec' || kind === 'ipc') && file && permissions && !permissions.ok) {
        lastErr = { code: 'PERMISSION_DENIED', message: permissions.reason };
        continue;
      }
      let out;
      if (kind === 'static') out = invokeStatic(descriptor, op, params, env);
      else if (kind === 'state') out = invokeState(descriptor, op, params, env);
      else if (kind === 'exec') out = await invokeExec(descriptor, op, params, context, env, config.timeouts.execMs);
      else if (kind === 'ipc') out = await invokeIpc(descriptor, op, params, context, env, config.timeouts.ipcMs);
      else continue;

      if (out.ok) {
        if (kind === 'state' && out.meta?.stale && route.length > 1) {
          // Try fresher transport next, keeping stale as fallback
          const fresherIdx = route.indexOf(kind) + 1;
          if (fresherIdx < route.length) continue;
        }
        return out;
      }
      lastErr = out.error || lastErr;
      // Do not fall through on explicit INVALID_PARAMS
      if (lastErr.code === 'INVALID_PARAMS') break;
    }
    return { ok: false, error: lastErr };
  }

  function resolveCandidates(
    contractId,
    { requiredFeatures = [], contractRange = null, includePrerelease = false, cardinality = 'singleton' } = {},
  ) {
    assertValidContractId(contractId);
    if (contractRange && !isValidSemverRange(contractRange)) {
      throw new Error(`Invalid SemVer contractRange "${contractRange}"`);
    }
    const trace = [];
    const envVar = contractToEnvVar(contractId);
    const envRaw = env[envVar] ? String(env[envVar]).trim() : null;
    const wsData = readWorkspaceBindings(workspaceRoot);
    const wsBind = wsData?.bindings?.[contractId] || null;
    const userBindings = readUserBindings({ env });
    const userBind = userBindings.contracts?.[contractId] || null;

    const activeRanges = [
      contractRange ? { source: 'consumer', range: contractRange } : null,
      wsBind?.contractRange && isValidSemverRange(wsBind.contractRange)
        ? { source: 'workspace-binding', range: wsBind.contractRange }
        : null,
      userBind?.contractRange && isValidSemverRange(userBind.contractRange)
        ? { source: 'user-binding', range: userBind.contractRange }
        : null,
    ].filter(Boolean);

    const checkRanges = (ver) => {
      for (const r of activeRanges) {
        if (!satisfiesSemver(ver, r.range, { includePrerelease })) {
          return { ok: false, failedRange: r.range, source: r.source };
        }
      }
      return { ok: true };
    };

    // Tier 1: Programmatic injected DI
    const inj = injected?.[contractId];
    if (inj) {
      const list = Array.isArray(inj) ? inj : [inj];
      const normalized = [];
      for (let idx = 0; idx < list.length; idx += 1) {
        const p = list[idx];
        const ver = p.contractVersion || channelToDefaultVersion(contractId);
        const id = p.id || `injected-${idx}`;
        const rangeRes = checkRanges(ver);
        if (!rangeRes.ok) {
          trace.push({
            id,
            status: 'skipped',
            tier: 'injected',
            reason: 'version-mismatch',
            detail: `provider ${ver} does not satisfy ${rangeRes.failedRange} (${rangeRes.source})`,
            contractVersion: ver,
            transport: 'injected',
          });
          continue;
        }
        const item = {
          kind: 'injected',
          id,
          contractVersion: ver,
          features: Array.isArray(p.features) ? p.features : [],
          priority: Number(p.priority ?? 1000),
          stage: p.stage || 'default',
          invoke: p.invoke,
        };
        normalized.push(item);
        trace.push({
          id: item.id,
          status: 'selected',
          tier: 'injected',
          transport: 'injected',
          contractVersion: ver,
          features: item.features,
        });
      }
      return {
        contract: contractId,
        contractRange: contractRange || null,
        cardinality,
        tier: 'injected',
        directive: normalized.map((x) => x.id).join(',') || 'none',
        selected: cardinality === 'singleton' ? normalized.slice(0, 1) : normalized,
        candidates: trace,
      };
    }

    if (envRaw === 'builtin' || envRaw === 'disabled') {
      return {
        contract: contractId,
        contractRange: contractRange || null,
        cardinality,
        tier: 'env',
        directive: envRaw,
        selected: [],
        candidates: [{ id: envRaw, status: 'directive', tier: 'env', reason: `${envVar}=${envRaw}` }],
      };
    }

    const disabledSet = new Set([...(userBind?.disabled || []), ...(wsBind?.disabled || [])]);
    const discovered = listProviders(contractId, { env });
    const eligible = [];

    for (const entry of discovered) {
      const { descriptor, permissions, health } = entry;
      const key = `${contractId}:${descriptor.id}`;
      const explicitVer = descriptor.contractVersion ? String(descriptor.contractVersion).trim() : null;
      const effectiveVer = explicitVer || channelToDefaultVersion(contractId);

      if (explicitVer && (!isValidSemver(explicitVer) || !contractVersionMatchesChannel(contractId, explicitVer))) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: 'invalid-contract-version',
          detail: `contractVersion "${explicitVer}" does not match channel "${contractId}"`,
          contractVersion: explicitVer,
          transport: descriptor.transport,
        });
        continue;
      }
      if (descriptor.enabled === false) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: 'disabled-in-descriptor',
          contractVersion: effectiveVer,
          transport: descriptor.transport,
        });
        continue;
      }
      if (disabledSet.has(descriptor.id)) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: 'disabled-by-binding',
          contractVersion: effectiveVer,
          transport: descriptor.transport,
        });
        continue;
      }
      if (!permissions.ok && ['exec', 'ipc', 'hybrid'].includes(descriptor.transport)) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: permissions.reason,
          contractVersion: effectiveVer,
          transport: descriptor.transport,
        });
        continue;
      }
      if (!health.ok) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: health.status,
          detail: health.reason,
          contractVersion: effectiveVer,
          transport: descriptor.transport,
        });
        continue;
      }
      if (isCircuitOpen(key)) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: 'circuit-open',
          contractVersion: effectiveVer,
          transport: descriptor.transport,
        });
        continue;
      }
      const rangeRes = checkRanges(effectiveVer);
      if (!rangeRes.ok) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: 'version-mismatch',
          detail: `provider ${effectiveVer} does not satisfy ${rangeRes.failedRange} (${rangeRes.source})`,
          contractVersion: effectiveVer,
          transport: descriptor.transport,
        });
        continue;
      }
      const missing = requiredFeatures.filter((f) => !(descriptor.features || []).includes(f));
      if (missing.length > 0) {
        trace.push({
          id: descriptor.id,
          status: 'skipped',
          reason: 'missing-feature',
          detail: missing.join(', '),
          contractVersion: effectiveVer,
          transport: descriptor.transport,
        });
        continue;
      }
      eligible.push({ kind: 'registry', id: descriptor.id, contractVersion: effectiveVer, ...entry });
      trace.push({
        id: descriptor.id,
        status: 'eligible',
        contractVersion: effectiveVer,
        priority: descriptor.priority,
        stage: descriptor.stage,
        transport: descriptor.transport,
        features: descriptor.features || [],
      });
    }

    eligible.sort((a, b) => {
      const p = Number(b.descriptor.priority ?? 0) - Number(a.descriptor.priority ?? 0);
      if (p !== 0) return p;
      const v = compareSemver(b.contractVersion, a.contractVersion);
      if (v !== 0) return v;
      return String(a.id).localeCompare(String(b.id));
    });

    if (cardinality === 'singleton') {
      if (envRaw) {
        const hit = eligible.find((e) => e.id === envRaw);
        if (hit) {
          return { contract: contractId, contractRange: contractRange || null, cardinality, tier: 'env', directive: envRaw, selected: [hit], candidates: trace };
        }
      }
      if (wsBind) {
        const pref = Array.isArray(wsBind.preferred)
          ? wsBind.preferred
          : wsBind.provider
            ? [wsBind.provider]
            : [];
        for (const id of pref) {
          if (id === 'builtin' || id === 'disabled') {
            return { contract: contractId, contractRange: contractRange || null, cardinality, tier: 'workspace', directive: id, selected: [], candidates: trace };
          }
          const hit = eligible.find((e) => e.id === id);
          if (hit) {
            return { contract: contractId, contractRange: contractRange || null, cardinality, tier: 'workspace', directive: id, selected: [hit], candidates: trace };
          }
        }
      }
      if (userBind?.provider) {
        if (userBind.provider === 'builtin' || userBind.provider === 'disabled') {
          return { contract: contractId, contractRange: contractRange || null, cardinality, tier: 'user-binding', directive: userBind.provider, selected: [], candidates: trace };
        }
        const hit = eligible.find((e) => e.id === userBind.provider);
        if (hit) {
          return { contract: contractId, contractRange: contractRange || null, cardinality, tier: 'user-binding', directive: userBind.provider, selected: [hit], candidates: trace };
        }
      }
      if (eligible.length > 0) {
        return {
          contract: contractId,
          contractRange: contractRange || null,
          cardinality,
          tier: 'auto-priority',
          directive: eligible[0].id,
          selected: [eligible[0]],
          candidates: trace,
        };
      }
      return { contract: contractId, contractRange: contractRange || null, cardinality, tier: 'fallback', directive: 'builtin', selected: [], candidates: trace };
    }

    // Collection or Pipeline ordering (env list -> workspace order -> user order -> priority DESC)
    const explicitOrder = envRaw
      ? envRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : Array.isArray(wsBind?.order) && wsBind.order.length > 0
        ? wsBind.order
        : Array.isArray(userBind?.order) && userBind.order.length > 0
          ? userBind.order
          : null;

    let ordered = [...eligible];
    let tier = 'auto-priority';
    if (explicitOrder) {
      tier = envRaw ? 'env' : wsBind?.order?.length ? 'workspace' : 'user-binding';
      const byId = new Map(eligible.map((e) => [e.id, e]));
      const pinned = explicitOrder.map((id) => byId.get(id)).filter(Boolean);
      const pinnedIds = new Set(pinned.map((e) => e.id));
      const rest = eligible.filter((e) => !pinnedIds.has(e.id));
      ordered = [...pinned, ...rest];
    }

    return {
      contract: contractId,
      contractRange: contractRange || null,
      cardinality,
      tier: ordered.length > 0 ? tier : 'fallback',
      directive: ordered.map((e) => e.id).join(',') || 'none',
      selected: ordered,
      candidates: trace,
    };
  }

  async function runProvider(providerEntry, op, params) {
    if (providerEntry.kind === 'injected') {
      const started = Date.now();
      try {
        const result = await providerEntry.invoke(op, params);
        return { ok: true, provider: providerEntry.id, transport: 'injected', result, meta: { durationMs: Date.now() - started } };
      } catch (err) {
        return { ok: false, provider: providerEntry.id, transport: 'injected', error: { code: 'INTERNAL', message: err.message } };
      }
    }
    const key = `${providerEntry.descriptor.contract}:${providerEntry.id}`;
    const res = await invokeDescriptor(providerEntry, op, params);
    if (res.ok) {
      recordSuccess(key);
      return { ...res, provider: providerEntry.id };
    }
    if (res.error?.code !== 'UNSUPPORTED_OP' && res.error?.code !== 'INVALID_PARAMS') {
      recordFailure(key);
    }
    return { ...res, provider: providerEntry.id };
  }

  async function invokeSingleton(
    contractId,
    op,
    params = {},
    { requiredFeatures = [], contractRange = null, includePrerelease = false, fallback = null, failMode = 'fail-open' } = {},
  ) {
    const plan = resolveCandidates(contractId, { requiredFeatures, contractRange, includePrerelease, cardinality: 'singleton' });
    if (plan.directive === 'disabled') {
      return { ok: false, disabled: true, provider: null, tier: plan.tier, error: { code: 'UNAVAILABLE', message: 'Contract disabled by binding' } };
    }
    const winner = plan.selected[0];
    if (winner) {
      const res = await runProvider(winner, op, params);
      if (res.ok) {
        return {
          ok: true,
          provider: winner.id,
          contractVersion: winner.contractVersion || channelToDefaultVersion(contractId),
          tier: plan.tier,
          transport: res.transport,
          features: winner.kind === 'injected' ? winner.features : winner.descriptor.features || [],
          result: res.result,
          meta: res.meta || {},
        };
      }
      if (failMode === 'fail-closed' || !fallback) {
        return { ok: false, provider: winner.id, tier: plan.tier, error: res.error };
      }
      const fb = await fallback(op, params, { reason: 'provider-error', error: res.error, failedProvider: winner.id });
      return {
        ok: true,
        provider: 'builtin-fallback',
        tier: 'fallback',
        transport: 'builtin',
        degradedFrom: winner.id,
        warning: res.error?.message || 'provider failed',
        result: fb,
      };
    }

    if (fallback) {
      const fb = await fallback(op, params, { reason: 'no-provider' });
      return { ok: true, provider: 'builtin-fallback', tier: plan.tier, transport: 'builtin', result: fb };
    }
    return {
      ok: false,
      provider: null,
      tier: plan.tier,
      error: { code: 'UNAVAILABLE', message: `No provider registered for ${contractId}` },
    };
  }

  async function invokeCollection(contractId, op, params = {}, { requiredFeatures = [], contractRange = null, includePrerelease = false } = {}) {
    const plan = resolveCandidates(contractId, { requiredFeatures, contractRange, includePrerelease, cardinality: 'collection' });
    if (plan.directive === 'disabled') {
      return { ok: true, contract: contractId, disabled: true, tier: plan.tier, results: [], errors: [] };
    }
    const settled = await Promise.all(
      plan.selected.map(async (entry) => {
        const res = await runProvider(entry, op, params);
        return { provider: entry.id, transport: res.transport || entry.descriptor?.transport || 'injected', ...res };
      }),
    );
    return {
      ok: true,
      contract: contractId,
      tier: plan.tier,
      results: settled.filter((r) => r.ok),
      errors: settled.filter((r) => !r.ok),
    };
  }

  async function invokePipeline(
    contractId,
    op,
    params = {},
    { policy = 'fail-fast-deny', failMode = 'fail-closed', requiredFeatures = [], contractRange = null, includePrerelease = false, fallback = null } = {},
  ) {
    const plan = resolveCandidates(contractId, { requiredFeatures, contractRange, includePrerelease, cardinality: 'pipeline' });
    if (plan.directive === 'disabled') {
      return { ok: true, contract: contractId, disabled: true, stages: [], verdict: { decision: 'allow' } };
    }
    if (plan.selected.length === 0 && fallback) {
      const fb = await fallback(op, params, { reason: 'no-provider' });
      return { ok: true, contract: contractId, tier: 'fallback', stages: [{ provider: 'builtin-fallback', ok: true, result: fb }], verdict: fb, payload: fb?.payload };
    }

    const stages = [];
    if (policy === 'fail-fast-deny') {
      const rank = { allow: 0, ask: 1, prompt: 1, deny: 2, forbidden: 2 };
      let finalDecision = 'allow';
      let winningStage = null;

      for (const entry of plan.selected) {
        const res = await runProvider(entry, op, params);
        if (!res.ok) {
          const decision = failMode === 'fail-closed' ? 'deny' : 'allow';
          const st = {
            provider: entry.id,
            ok: false,
            error: res.error,
            decision,
            reason: `Stage "${entry.id}" failed (${failMode}): ${res.error?.message || 'unknown error'}`,
          };
          stages.push(st);
          if (decision === 'deny') {
            return {
              ok: true,
              contract: contractId,
              tier: plan.tier,
              shortCircuited: true,
              stages,
              verdict: { decision: 'deny', reason: st.reason, provider: entry.id, failClosed: true },
            };
          }
          continue;
        }
        const rawDec = String(res.result?.decision || 'allow').toLowerCase();
        const normalizedDec = rawDec === 'forbidden' ? 'deny' : rawDec === 'prompt' ? 'ask' : rawDec;
        const st = { provider: entry.id, ok: true, transport: res.transport, decision: normalizedDec, result: res.result };
        stages.push(st);
        if ((rank[normalizedDec] ?? 0) > (rank[finalDecision] ?? 0)) {
          finalDecision = normalizedDec;
          winningStage = st;
        }
        if (normalizedDec === 'deny') {
          return {
            ok: true,
            contract: contractId,
            tier: plan.tier,
            shortCircuited: true,
            stages,
            verdict: {
              decision: 'deny',
              reason: res.result?.reason || res.result?.justification || `Denied by ${entry.id}`,
              ruleId: res.result?.ruleId || null,
              provider: entry.id,
            },
          };
        }
      }

      return {
        ok: true,
        contract: contractId,
        tier: plan.tier,
        shortCircuited: false,
        stages,
        verdict: {
          decision: finalDecision,
          reason: winningStage?.result?.reason || winningStage?.result?.justification || null,
          ruleId: winningStage?.result?.ruleId || null,
          provider: winningStage?.provider || null,
        },
      };
    }

    if (policy === 'transform-chain') {
      let current = { ...(params || {}) };
      const annotations = [];
      for (const entry of plan.selected) {
        const res = await runProvider(entry, op, current);
        stages.push({ provider: entry.id, ok: res.ok, transport: res.transport, result: res.result, error: res.error });
        if (!res.ok) {
          if (failMode === 'fail-closed') {
            return { ok: false, contract: contractId, tier: plan.tier, stages, error: res.error };
          }
          continue;
        }
        if (res.result?.payload !== undefined) current = { ...current, payload: res.result.payload };
        if (Array.isArray(res.result?.annotations)) annotations.push(...res.result.annotations);
        if (res.result?.halt === true) {
          return { ok: true, contract: contractId, tier: plan.tier, haltedBy: entry.id, stages, payload: current.payload, annotations };
        }
      }
      return { ok: true, contract: contractId, tier: plan.tier, stages, payload: current.payload, annotations };
    }

    // first-match
    for (const entry of plan.selected) {
      const res = await runProvider(entry, op, params);
      stages.push({ provider: entry.id, ok: res.ok, transport: res.transport, result: res.result, error: res.error });
      if (res.ok && res.result?.handled === true) {
        return { ok: true, contract: contractId, tier: plan.tier, handled: true, provider: entry.id, stages, result: res.result.result };
      }
    }
    return { ok: true, contract: contractId, tier: plan.tier, handled: false, stages, result: null };
  }

  function explain(contractId, { cardinality = 'singleton', requiredFeatures = [], contractRange = null, includePrerelease = false } = {}) {
    const plan = resolveCandidates(contractId, { cardinality, requiredFeatures, contractRange, includePrerelease });
    return {
      ok: true,
      contract: contractId,
      contractRange: contractRange || null,
      cardinality,
      spiHome: resolveSpiHome(env),
      workspaceRoot: workspaceRoot ? path.resolve(workspaceRoot) : null,
      winningTier: plan.tier,
      directive: plan.directive,
      winners: plan.selected.map((s) => ({
        id: s.id,
        contractVersion: s.contractVersion || channelToDefaultVersion(contractId),
        transport: s.kind === 'injected' ? 'injected' : s.descriptor.transport,
        features: s.kind === 'injected' ? s.features : s.descriptor.features || [],
        priority: s.kind === 'injected' ? s.priority : s.descriptor.priority,
        stage: s.kind === 'injected' ? s.stage : s.descriptor.stage,
      })),
      candidates: plan.candidates,
    };
  }

  return {
    invokeSingleton,
    invokeCollection,
    invokePipeline,
    invokeDescriptor,
    explain,
    resolveCandidates,
    resetCircuits: () => circuitState.clear(),
  };
}
