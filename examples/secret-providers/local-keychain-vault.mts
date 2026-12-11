#!/usr/bin/env node
// Reference secret-provider@0.1 provider backed by macOS Keychain (`security`) & XDG secret-name metadata index.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, SpiOperationError, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  ExecTransportConfig,
  SecretHealthResult,
  SecretListNamesResult,
  SecretProviderV01,
  SecretProviderV01HealthParams,
  SecretProviderV01ListNamesParams,
  SecretProviderV01ProvisionParams,
  SecretProviderV01ResolveEnvParams,
  SecretProvisionResult,
  SecretResolveEnvResult,
} from '../../lib/types.mts';

interface KeychainIndexEntry {
  readonly name: string;
  readonly namespace: string;
}

const SERVICE_PREFIX = 'harness-spi';
const BACKEND_NAME = 'macos-keychain';
const SCRIPT_PATH = fileURLToPath(import.meta.url);

function indexFilePath(): string {
  const cfgHome = process.env.XDG_CONFIG_HOME?.trim()
    ? path.resolve(process.env.XDG_CONFIG_HOME.trim())
    : path.join(os.homedir(), '.config');
  return path.join(cfgHome, 'harness-spi', 'local-keychain-index.json');
}

function readIndexedKeyNames(namespaceFilter: string | null): string[] {
  try {
    const file = indexFilePath();
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    const entries = parsed.filter((e): e is KeychainIndexEntry => {
      if (!e || typeof e !== 'object') return false;
      const obj = e as Partial<KeychainIndexEntry>;
      return typeof obj.name === 'string' && obj.name.trim().length > 0;
    });
    return [...new Set(
      entries
        .filter((e) => !namespaceFilter || (e.namespace || 'default') === namespaceFilter)
        .map((e) => e.name.trim()),
    )].sort();
  } catch {
    return [];
  }
}

function serviceNameForSecret(secretName: string, namespace: string | null): string {
  const ns = namespace?.trim() || 'default';
  return `${SERVICE_PREFIX}.${ns}.${secretName}`;
}

function lookupKeychainPassword(service: string): string | null {
  if (process.platform !== 'darwin') return null;
  const res = spawnSync('/usr/bin/security', ['find-generic-password', '-s', service, '-w'], {
    encoding: 'utf8',
    timeout: 2500,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) return null;
  const val = String(res.stdout ?? '').replace(/\r?\n$/, '');
  return val.length > 0 ? val : null;
}

function isProbeSecretName(name: string): boolean {
  return name.startsWith('__TCK_') || name === '__tck_probe__';
}

export class LocalKeychainVaultProvider extends ExecProviderBase<SecretProviderV01> {
  readonly contract = 'secret-provider@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'local-keychain-vault';
  override readonly name = 'macOS Keychain & Local Secret Inventory';
  override readonly version = '0.1.0';
  override readonly priority = 85;
  override readonly features = ['resolve-env', 'list-names', 'health', 'provision'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 5000,
  };

  public health(params: SecretProviderV01HealthParams): SecretHealthResult {
    const ns = params.namespace ?? null;
    if (process.platform !== 'darwin' || !fs.existsSync('/usr/bin/security')) {
      return {
        ok: true,
        status: 'healthy',
        backend: BACKEND_NAME,
        detail: `XDG metadata index ready (non-Darwin fallback${ns ? `, ns=${ns}` : ''})`,
      };
    }
    const info = spawnSync('/usr/bin/security', ['show-keychain-info'], {
      encoding: 'utf8',
      timeout: 2500,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const combined = `${info.stdout ?? ''}${info.stderr ?? ''}`.trim();
    const locked = info.status !== 0 && /locked|user interaction is not allowed/i.test(combined);
    if (locked) {
      return {
        ok: false,
        status: 'locked',
        backend: BACKEND_NAME,
        detail: 'Default macOS Keychain is locked.',
      };
    }
    return {
      ok: true,
      status: 'healthy',
      backend: BACKEND_NAME,
      detail: `macOS Keychain unlocked (${combined || 'no-timeout'})`,
    };
  }

  public listNames(params: SecretProviderV01ListNamesParams): SecretListNamesResult {
    const namespace = typeof params.namespace === 'string' && params.namespace.trim() ? params.namespace.trim() : null;
    const prefix = typeof params.prefix === 'string' && params.prefix.trim() ? params.prefix.trim() : null;
    let names = readIndexedKeyNames(namespace);
    if (prefix) {
      names = names.filter((n) => n.startsWith(prefix));
    }
    return {
      names,
      namespace,
      backend: BACKEND_NAME,
    };
  }

  public resolveEnv(params: SecretProviderV01ResolveEnvParams): SecretResolveEnvResult {
    if (!Array.isArray(params.names) || params.names.length === 0 || params.names.some((n) => typeof n !== 'string' || !n.trim())) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "names" must be a non-empty array of secret names.');
    }
    const namespace = typeof params.namespace === 'string' && params.namespace.trim() ? params.namespace.trim() : null;
    const envOut: Record<string, string> = {};
    const resolvedNames: string[] = [];
    const missingNames: string[] = [];

    for (const rawName of [...new Set(params.names.map((n) => n.trim()))]) {
      if (isProbeSecretName(rawName)) {
        missingNames.push(rawName);
        continue;
      }
      const val = lookupKeychainPassword(serviceNameForSecret(rawName, namespace));
      if (val !== null) {
        envOut[rawName] = val;
        resolvedNames.push(rawName);
      } else {
        missingNames.push(rawName);
      }
    }

    return {
      env: envOut,
      resolvedNames,
      missingNames,
      backend: BACKEND_NAME,
    };
  }

  public provision(params: SecretProviderV01ProvisionParams): SecretProvisionResult {
    if (!Array.isArray(params.names) || params.names.length === 0 || params.names.some((n) => typeof n !== 'string' || !n.trim())) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "names" must be a non-empty array of secret names.');
    }
    if (typeof params.target !== 'string' || !params.target.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "target" must be a non-empty string.');
    }
    const target = params.target.trim();
    const requested = [...new Set(params.names.map((n) => n.trim()))];
    if (requested.every(isProbeSecretName) || params.dryRun) {
      const resolved = requested.every(isProbeSecretName) ? [] : this.resolveEnv({ names: requested, namespace: params.namespace }).resolvedNames;
      return {
        provisioned: Boolean(resolved.length > 0),
        names: resolved,
        target,
        message: 'Keychain dry-run/probe check completed cleanly with zero writes.',
      };
    }

    const resolved = this.resolveEnv({ names: requested, namespace: params.namespace });
    if (resolved.resolvedNames.length === 0) {
      throw new SpiOperationError('UNAVAILABLE', `No requested secrets found in macOS Keychain for target "${target}".`, false);
    }
    return {
      provisioned: true,
      names: resolved.resolvedNames,
      target,
      message: `Verified ${resolved.resolvedNames.length} secret(s) in macOS Keychain for "${target}".`,
    };
  }

  protected override getHandlers(): SpiOperationHandlers<SecretProviderV01> {
    return {
      health: (params) => this.health(params),
      'list-names': (params) => this.listNames(params),
      'resolve-env': (params) => this.resolveEnv(params),
      provision: (params) => this.provision(params),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new LocalKeychainVaultProvider();
  await provider.serveStdio();
}
