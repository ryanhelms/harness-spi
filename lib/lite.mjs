// Harness SPI Level 0-1 Lite Resolver (zero external deps — ONLY node:crypto, node:fs, node:os, node:path).
// Designed to be embeddable directly inside zero-dependency consumer scripts (e.g., .rules/sync.mjs) and CI jobs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const LITE_SPI_VERSION = '0.2';

// Supports Option C compatibility-epoch channels (@<major> for >=1.0.0 and @0.<minor> for 0.y.z)
const LITE_CONTRACT_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|local|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}@(?:[1-9][0-9]*|0\.(?:0|[1-9][0-9]*))$/;
const LITE_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function liteParseSemver(v) {
  const m = String(v || '').trim().match(LITE_SEMVER_RE);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ? m[4].split('.') : [] };
}

function liteCompareSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    if (i >= a.pre.length) return -1;
    if (i >= b.pre.length) return 1;
    if (a.pre[i] === b.pre[i]) continue;
    const an = /^\d+$/.test(a.pre[i]);
    const bn = /^\d+$/.test(b.pre[i]);
    if (an && bn) return Number(a.pre[i]) - Number(b.pre[i]);
    if (an) return -1;
    if (bn) return 1;
    return a.pre[i] < b.pre[i] ? -1 : 1;
  }
  return 0;
}

function liteDefaultVersion(contractId) {
  const epoch = String(contractId).slice(String(contractId).lastIndexOf('@') + 1);
  return epoch.startsWith('0.') ? `${epoch}.0` : `${epoch}.0.0`;
}

function liteMatchesEpoch(contractId, sv) {
  const epoch = String(contractId).slice(String(contractId).lastIndexOf('@') + 1);
  if (epoch.startsWith('0.')) return sv.major === 0 && sv.minor === Number(epoch.slice(2));
  return sv.major === Number(epoch);
}

export function liteSatisfiesSemver(version, range) {
  if (!range || range === '*') return true;
  const sv = typeof version === 'string' ? liteParseSemver(version) : version;
  if (!sv) return false;
  for (const branch of String(range).split('||')) {
    const tokens = branch.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let ok = true;
    let preMatch = false;
    for (const tok of tokens) {
      if (tok === '*' || tok === 'x' || tok === 'X') continue;
      const m = tok.match(/^(<=|>=|<|>|=|\^|~)?(.+)$/);
      if (!m) {
        ok = false;
        break;
      }
      const op = m[1] || '=';
      const tv = liteParseSemver(m[2]);
      if (!tv) {
        ok = false;
        break;
      }
      if (tv.pre.length > 0 && tv.major === sv.major && tv.minor === sv.minor && tv.patch === sv.patch) preMatch = true;
      if (op === '^') {
        const upper =
          tv.major > 0
            ? { major: tv.major + 1, minor: 0, patch: 0, pre: [] }
            : tv.minor > 0
              ? { major: 0, minor: tv.minor + 1, patch: 0, pre: [] }
              : { major: 0, minor: 0, patch: tv.patch + 1, pre: [] };
        if (liteCompareSemver(sv, tv) < 0 || liteCompareSemver(sv, upper) >= 0) ok = false;
      } else if (op === '~') {
        const upper = { major: tv.major, minor: tv.minor + 1, patch: 0, pre: [] };
        if (liteCompareSemver(sv, tv) < 0 || liteCompareSemver(sv, upper) >= 0) ok = false;
      } else {
        const cmp = liteCompareSemver(sv, tv);
        if (
          (op === '=' && cmp !== 0) ||
          (op === '>' && cmp <= 0) ||
          (op === '>=' && cmp < 0) ||
          (op === '<' && cmp >= 0) ||
          (op === '<=' && cmp > 0)
        ) {
          ok = false;
        }
      }
      if (!ok) break;
    }
    if (ok && (sv.pre.length === 0 || preMatch)) return true;
  }
  return false;
}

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
  const at = contractId.lastIndexOf('@');
  const base = contractId.slice(0, at);
  const epoch = contractId.slice(at + 1).replace(/\./g, '_');
  const norm = base.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `HARNESS_SPI_BIND_${norm}_V${epoch}`;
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
  { env = process.env, workspaceRoot = null, workspaceBinding = null, requiredFeatures = [], contractRange = null } = {},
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
  const activeRanges = [contractRange, wsBind?.contractRange, userBind?.contractRange].filter(Boolean);

  const raw = listLiteProviders(contractId, { env });
  const eligible = [];
  const candidates = [];

  for (const { descriptor, file } of raw) {
    const effectiveVer = descriptor.contractVersion ? String(descriptor.contractVersion).trim() : liteDefaultVersion(contractId);
    const parsedVer = liteParseSemver(effectiveVer);
    if (!parsedVer || !liteMatchesEpoch(contractId, parsedVer)) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'invalid-contract-version', contractVersion: effectiveVer });
      continue;
    }
    if (descriptor.enabled === false) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'disabled-in-descriptor', contractVersion: effectiveVer });
      continue;
    }
    if (disabledSet.has(descriptor.id)) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'disabled-by-binding', contractVersion: effectiveVer });
      continue;
    }
    const failedRange = activeRanges.find((r) => !liteSatisfiesSemver(parsedVer, r));
    if (failedRange) {
      candidates.push({
        id: descriptor.id,
        status: 'skipped',
        reason: `version-mismatch:${effectiveVer}!~${failedRange}`,
        contractVersion: effectiveVer,
      });
      continue;
    }
    const features = Array.isArray(descriptor.features) ? descriptor.features : [];
    const missing = requiredFeatures.filter((f) => !features.includes(f));
    if (missing.length > 0) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: `missing-feature:${missing.join(',')}`, contractVersion: effectiveVer });
      continue;
    }
    // Check basic health for static/state descriptors
    const stateCfg = descriptor.transport === 'state' ? descriptor.state : descriptor.transports?.state;
    const staticCfg = descriptor.transport === 'static' ? descriptor.static : descriptor.transports?.static;
    if (!stateCfg && !staticCfg) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'requires-full-runtime-transport', contractVersion: effectiveVer });
      continue;
    }
    if (stateCfg?.registryFile && !fs.existsSync(liteExpandTilde(stateCfg.registryFile, env)) && !staticCfg) {
      candidates.push({ id: descriptor.id, status: 'skipped', reason: 'stale', contractVersion: effectiveVer });
      continue;
    }
    eligible.push({ descriptor, file, stateCfg, staticCfg, contractVersion: effectiveVer, parsedVer });
    candidates.push({
      id: descriptor.id,
      status: 'eligible',
      contractVersion: effectiveVer,
      priority: Number(descriptor.priority ?? 0),
      transport: stateCfg ? 'state' : 'static',
    });
  }

  eligible.sort((a, b) => {
    const p = Number(b.descriptor.priority ?? 0) - Number(a.descriptor.priority ?? 0);
    if (p !== 0) return p;
    const v = liteCompareSemver(b.parsedVer, a.parsedVer);
    if (v !== 0) return v;
    return String(a.descriptor.id).localeCompare(String(b.descriptor.id));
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
export function readLiteHarnessDiscovery({
  scope = 'global',
  repoRoot = null,
  env = process.env,
  workspaceBinding = null,
  contractRange = '^1.0.0',
} = {}) {
  const res = resolveLiteSingleton('harness-discovery@1', {
    env,
    workspaceRoot: repoRoot,
    workspaceBinding,
    requiredFeatures: ['detect'],
    contractRange,
  });
  if (!res.provider) {
    return { ok: false, provider: null, contractVersion: null, tier: res.tier, directive: res.directive, result: null };
  }
  const { descriptor, stateCfg, staticCfg, contractVersion } = res.provider;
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
        contractVersion,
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
      contractVersion,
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
  return { ok: false, provider: descriptor.id, contractVersion, tier: res.tier, result: null };
}
