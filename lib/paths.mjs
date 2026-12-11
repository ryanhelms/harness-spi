// Cross-platform XDG paths, strict ID validation, atomic 0700/0600 I/O, and permission guards for Harness SPI.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseContractEpoch } from './semver.mjs';

export const SPI_VERSION = '0.2';
export const SUPPORTED_SPI_VERSIONS = ['0.1', '0.2'];
export const DEFAULT_CATALOG_URL = 'https://harness-spi.helms.ai/.well-known/harness-spi.json';

// Supports Option C compatibility-epoch channels:
// - Core standard:    harness-discovery@1
// - Domain-scoped:    acme.com/ticket-context@1, acme.com/memory@0.2
// - Org-scoped:       @acme/ticket-context@1, @acme/draft@0.1
// - Private/local:    local/my-draft@1, local/proto@0.1
export const CONTRACT_ID_RE =
  /^(?:(?:@[a-z0-9][a-z0-9-]{0,38}|local|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+)\/)?[a-z][a-z0-9-]{1,62}@(?:[1-9][0-9]*|0\.(?:0|[1-9][0-9]*))$/;
export const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export function classifyContractNamespace(contractId) {
  assertValidContractId(contractId);
  const atIdx = contractId.lastIndexOf('@');
  const ep = parseContractEpoch(contractId);
  const stem = contractId.slice(0, atIdx);
  const slashIdx = stem.indexOf('/');
  const base = {
    id: contractId,
    epoch: ep.epoch,
    major: ep.major,
    minor: ep.minor,
    preReleaseChannel: ep.preReleaseChannel,
  };
  if (slashIdx === -1) {
    return { ...base, tier: 'core', owner: null, name: stem };
  }
  const prefix = stem.slice(0, slashIdx);
  const name = stem.slice(slashIdx + 1);
  if (prefix === 'local') return { ...base, tier: 'local', owner: 'local', name };
  if (prefix.startsWith('@')) return { ...base, tier: 'org', owner: prefix, name };
  return { ...base, tier: 'domain', owner: prefix, name };
}

export function isValidContractId(id) {
  return typeof id === 'string' && CONTRACT_ID_RE.test(id);
}

export function isValidProviderId(id) {
  return typeof id === 'string' && PROVIDER_ID_RE.test(id) && !id.includes('..');
}

export function assertValidContractId(id) {
  if (!isValidContractId(id)) {
    throw new Error(`Invalid Harness SPI contract ID: "${id}"`);
  }
  return id;
}

export function assertValidProviderId(id) {
  if (!isValidProviderId(id)) {
    throw new Error(`Invalid Harness SPI provider/subscriber ID: "${id}"`);
  }
  return id;
}

// Bijective POSIX/Windows filesystem slug: acme.com/ticket@1 -> acme.com__ticket@1
export function contractSlug(contractId) {
  assertValidContractId(contractId);
  return contractId.replace(/\//g, '__');
}

// harness-discovery@1 -> HARNESS_SPI_BIND_HARNESS_DISCOVERY_V1
// acme.com/memory@0.2 -> HARNESS_SPI_BIND_ACME_COM_MEMORY_V0_2
export function contractToEnvVar(contractId) {
  assertValidContractId(contractId);
  const atIdx = contractId.lastIndexOf('@');
  const base = contractId.slice(0, atIdx);
  const epoch = contractId.slice(atIdx + 1).replace(/\./g, '_');
  const norm = base.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return `HARNESS_SPI_BIND_${norm}_V${epoch}`;
}

export function resolveHomeDir(env = process.env) {
  return path.resolve(env.HOME || env.USERPROFILE || os.homedir());
}

export function resolveSpiHome(env = process.env) {
  if (env.HARNESS_SPI_HOME && String(env.HARNESS_SPI_HOME).trim()) {
    return path.resolve(String(env.HARNESS_SPI_HOME).trim());
  }
  if (env.XDG_CONFIG_HOME && String(env.XDG_CONFIG_HOME).trim()) {
    return path.resolve(String(env.XDG_CONFIG_HOME).trim(), 'harness-spi');
  }
  if (process.platform === 'win32' && env.LOCALAPPDATA) {
    return path.resolve(env.LOCALAPPDATA, 'harness-spi');
  }
  return path.join(resolveHomeDir(env), '.config', 'harness-spi');
}

export function spiConfigPath(env = process.env) {
  return path.join(resolveSpiHome(env), 'config.json');
}

export function spiBindingsPath(env = process.env) {
  return path.join(resolveSpiHome(env), 'bindings.json');
}

export function spiCacheDir(env = process.env) {
  return path.join(resolveSpiHome(env), 'cache');
}

export function spiRunDir(env = process.env) {
  return path.join(resolveSpiHome(env), 'run');
}

export function spiLogsDir(env = process.env) {
  return path.join(resolveSpiHome(env), 'logs');
}

export function spiLocalContractsDir(env = process.env) {
  return path.join(resolveSpiHome(env), 'local-contracts');
}

export function contractDir(contractId, env = process.env) {
  return path.join(resolveSpiHome(env), 'contracts', contractSlug(contractId));
}

export function contractProvidersDir(contractId, env = process.env) {
  return path.join(contractDir(contractId, env), 'providers');
}

export function contractSubscriptionsDir(contractId, env = process.env) {
  return path.join(contractDir(contractId, env), 'subscriptions');
}

export function contractSuppressionsDir(contractId, env = process.env) {
  return path.join(contractDir(contractId, env), 'suppressions');
}

export function workspaceHash(repoRoot) {
  return crypto.createHash('sha256').update(path.resolve(repoRoot), 'utf8').digest('hex').slice(0, 12);
}

export function expandTilde(value, env = process.env) {
  if (typeof value !== 'string') return value;
  if (value === '~') return resolveHomeDir(env);
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(resolveHomeDir(env), value.slice(2));
  }
  return value;
}

export function deepExpandTilde(obj, env = process.env) {
  if (typeof obj === 'string') return expandTilde(obj, env);
  if (Array.isArray(obj)) return obj.map((item) => deepExpandTilde(item, env));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      out[k] = deepExpandTilde(v, env);
    }
    return out;
  }
  return obj;
}

export function ensurePrivateDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(dirPath, 0o700);
    } catch {
      // ignore chmod failures on restricted filesystems
    }
  }
  return dirPath;
}

export function writeJsonAtomic(filePath, data) {
  ensurePrivateDir(path.dirname(filePath));
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore
    }
  }
  return filePath;
}

export function readJsonSafe(filePath, fallback = null) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function sha256Hex(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

// Enforce RFC-0001 Section 9: descriptors for exec/ipc MUST NOT be group/world-writable or owned by another UID.
export function checkDescriptorPermissions(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, reason: 'descriptor-missing' };
  }
  if (process.platform === 'win32') {
    return { ok: true };
  }
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink()) {
      return { ok: false, reason: 'invalid-permissions: symlink descriptor rejected' };
    }
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      return { ok: false, reason: `invalid-permissions: uid mismatch (${st.uid} !== ${process.getuid()})` };
    }
    if ((st.mode & 0o022) !== 0) {
      return {
        ok: false,
        reason: `invalid-permissions: group/world writable mode 0${(st.mode & 0o777).toString(8)}`,
      };
    }
    return { ok: true, mode: st.mode & 0o777 };
  } catch (err) {
    return { ok: false, reason: `invalid-permissions: ${err.message}` };
  }
}
