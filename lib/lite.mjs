// Harness SPI Level 0-1 Lite Resolver (zero external deps — ONLY node:crypto, node:fs, node:os, node:path).
// Designed to be embeddable directly inside zero-dependency consumer scripts (e.g., .rules/sync.mjs) and CI jobs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LITE_SPI_VERSION = '0.1';

const LITE_CONTRACT_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|local|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}@[1-9][0-9]*$/;

export function resolveLiteSpiHome(env = process.env) {
  if (env.HARNESS_SPI_HOME && String(env.HARNESS_SPI_HOME).trim()) {
    return path.resolve(String(env.HARNESS_SPI_HOME).trim());
  }
  if (env.XDG_CONFIG_HOME && String(env.XDG_CONFIG_HOME).trim()) {
    return path.resolve(String(env.XDG_CONFIG_HOME).trim(), 'harness-spi');
  }
  const home = path.resolve(env.HOME || env.USERPROFILE || os.homedir());
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return path.resolve(env.LOCALAPPDATA, 'harness-spi');
  }
  return path.join(home, '.config', 'harness-spi');
}

function liteExpandTilde(val, env = process.env) {
  if (typeof val !== 'string') return val;
  const home = path.resolve(env.HOME || env.USERPROFILE || os.homedir());
  if (val === '~') return home;
  if (val.startsWith('~/') || val.startsWith('~\\')) return path.join(home, val.slice(2));
  return val;
}

function liteDeepExpand(obj, env = process.env) {
  if (typeof obj === 'string') return liteExpandTilde(obj, env);
  if (Array.isArray(obj)) return obj.map((x) => liteDeepExpand(x, env));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = liteDeepExpand(v, env);
    return out;
  }
  return obj;
}

function liteReadJson(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function liteContractSlug(contractId) {
  if (!LITE_CONTRACT_RE.test(String(contractId || ''))) {
    throw new Error(`Invalid SPI contract ID: ${contractId}`);
  }
  return contractId.replace(/\//g, '__');
}

function liteContractEnvVar(contractId) {
  const [base, major] = contractId.split('@');
  const norm = base.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `HARNESS_SPI_BIND_${norm}_V${major}`;
}

export function listLiteProviders(contractId, { env = process.env } = {}) {
  const dir = path.join(resolveLiteSpiHome(env), 'contracts', liteContractSlug(contractId), 'providers');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue;
    const full = path.join(dir, ent.name);
    const desc = liteReadJson(full);
    if (desc && typeof desc === 'object' && desc.id && desc.contract === contractId) {
      out.push({ descriptor: desc, file: full });
    }
  }
  return out;
}

export function resolveLiteSingleton(
  contractId,
  { env = process.env, workspaceRoot = null, workspaceBinding = null, requiredFeatures = [] } = {},
) {
  const envVar = liteContractEnvVar(contractId);
  const envVal = env[envVar] ? String(env[envVar]).trim() : null;
  if (envVal === 'builtin' || envVal === 'disabled') {
    return { provider: null, tier: 'env', directive: envVal, candidates: [] };
  }

  const wsFile = workspaceRoot ? liteReadJson(path.join(path.resolve(workspaceRoot), '.harness-spi.json')) : null;
  const wsBind = workspaceBinding || wsFile?.bindings?.[contractId] || null;
  const userBindings = liteReadJson(path.join(resolveLiteSpiHome(env), 'bindings.json'));
  const userBind = userBindings?.contracts?.[contractId] || null;
  const disabledSet = new Set([...(userBind?.disabled || []), ...(wsBind?.disabled || [])]);

  const raw = listLiteProviders(contractId, { env });
  const eligible = [];
  const candidates = [];

  for (const { descriptor, file } of raw) {
    if (descriptor.enabled === false) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'disabled-in-descriptor' });
      continue;
    }
    if (disabledSet.has(descriptor.id)) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'disabled-by-binding' });
      continue;
    }
    const features = Array.isArray(descriptor.features) ? descriptor.features : [];
    const missing = requiredFeatures.filter((f) => !features.includes(f));
    if (missing.length > 0) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: `missing-feature:${missing.join(',')}` });
      continue;
    }
    // Check basic health for static/state descriptors
    const stateCfg = descriptor.transport === 'state' ? descriptor.state : descriptor.transports?.state;
    const staticCfg = descriptor.transport === 'static' ? descriptor.static : descriptor.transports?.static;
    if (!stateCfg && !staticCfg) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'requires-full-runtime-transport' });
      continue;
    }
    if (stateCfg?.registryFile && !fs.existsSync(liteExpandTilde(stateCfg.registryFile, env)) && !staticCfg) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'stale' });
      continue;
    }
    eligible.push({ descriptor, file, stateCfg, staticCfg });
    candidates.push({
      id: descriptor.id,
      status: 'eligible',
      priority: Number(descriptor.priority ?? 0),
      transport: stateCfg ? 'state' : 'static',
    });
  }

  eligible.sort((a, b) => {
    const p = Number(b.descriptor.priority ?? 0) - Number(a.descriptor.priority ?? 0);
    return p !== 0 ? p : String(a.descriptor.id).localeCompare(String(b.descriptor.id));
  });

  if (envVal) {
    const hit = eligible.find((c) => c.descriptor.id === envVal);
    if (hit) return { provider: hit, tier: 'env', directive: envVal, candidates };
  }
  if (wsBind) {
    const preferred = Array.isArray(wsBind.preferred)
      ? wsBind.preferred
      : wsBind.provider
        ? [wsBind.provider]
        : [];
    for (const id of preferred) {
      if (id === 'builtin' || id === 'disabled') {
        return { provider: null, tier: 'workspace', directive: id, candidates };
      }
      const hit = eligible.find((c) => c.descriptor.id === id);
      if (hit) return { provider: hit, tier: 'workspace', directive: id, candidates };
    }
  }
  if (userBind?.provider) {
    if (userBind.provider === 'builtin' || userBind.provider === 'disabled') {
      return { provider: null, tier: 'user-binding', directive: userBind.provider, candidates };
    }
    const hit = eligible.find((c) => c.descriptor.id === userBind.provider);
    if (hit) return { provider: hit, tier: 'user-binding', directive: userBind.provider, candidates };
  }
  if (eligible.length > 0) {
    return { provider: eligible[0], tier: 'auto-priority', directive: eligible[0].descriptor.id, candidates };
  }
  return { provider: null, tier: 'fallback', directive: 'builtin', candidates };
}

// Level 0-1 reader for harness-discovery@1 state/static providers (zero-spawn, <1ms).
export function readLiteHarnessDiscovery({ scope = 'global', repoRoot = null, env = process.env, workspaceBinding = null } = {}) {
  const res = resolveLiteSingleton('harness-discovery@1', {
    env,
    workspaceRoot: repoRoot,
    workspaceBinding,
    requiredFeatures: ['detect'],
  });
  if (!res.provider) {
    return { ok: false, provider: null, tier: res.tier, directive: res.directive, result: null };
  }
  const { descriptor, stateCfg, staticCfg } = res.provider;
  if (stateCfg) {
    const regFile = stateCfg.registryFile ? liteExpandTilde(stateCfg.registryFile, env) : null;
    const reg = regFile ? liteReadJson(regFile) : null;
    if (reg && typeof reg === 'object') {
      const harnesses = liteDeepExpand(reg.harnesses || {}, env);
      const detected = new Set(Array.isArray(reg.detectedIds) ? reg.detectedIds : []);
      if (scope === 'project' && repoRoot && stateCfg.workspacesDir) {
        const wsHash = crypto.createHash('sha256').update(path.resolve(repoRoot), 'utf8').digest('hex').slice(0, 12);
        const ws = liteReadJson(path.join(liteExpandTilde(stateCfg.workspacesDir, env), `${wsHash}.json`));
        if (ws && Array.isArray(ws.detectedIds)) {
          for (const id of ws.detectedIds) detected.add(id);
          if (ws.harnesses && typeof ws.harnesses === 'object') {
            for (const [k, v] of Object.entries(ws.harnesses)) {
              harnesses[k] = { ...(harnesses[k] || {}), ...liteDeepExpand(v, env) };
            }
          }
        }
      }
      return {
        ok: true,
        provider: descriptor.id,
        tier: res.tier,
        transport: 'state',
        features: descriptor.features || [],
        result: {
          detectedIds: [...detected],
          harnesses,
          updatedAt: reg.updatedAt || null,
        },
      };
    }
  }
  if (staticCfg) {
    const data = liteDeepExpand(staticCfg.detect || staticCfg, env);
    return {
      ok: true,
      provider: descriptor.id,
      tier: res.tier,
      transport: 'static',
      features: descriptor.features || [],
      result: {
        detectedIds: Array.isArray(data.detectedIds) ? data.detectedIds : Object.keys(data.harnesses || {}),
        harnesses: data.harnesses || {},
        updatedAt: data.updatedAt || null,
      },
    };
  }
  return { ok: false, provider: descriptor.id, tier: res.tier, result: null };
}
