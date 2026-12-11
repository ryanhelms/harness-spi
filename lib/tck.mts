// Generic Data-Driven Technology Compatibility Kit (TCK) Execution Engine.
// Executes ANY contract's HTTP/cached .tck.json suite against static, state, exec, ipc, or hybrid providers!
import path from 'node:path';
import { SpiCatalogClient } from './catalog-client.mts';
import { SpiContainer, checkDescriptorHealth, listProviders, type SpiContractInvoker } from './container.mts';
import { checkDescriptorPermissions, readJsonSafe } from './paths.mts';
import {
  channelToDefaultVersion,
  contractVersionMatchesChannel,
  isValidSemver,
  parseContractRef,
} from './semver.mts';
import type { ProviderDescriptor, ProviderEntry, TckAssertion, TransportInvokeResult } from './types.mts';
import { ContractUriResolver } from './uri-resolver.mts';

export interface TckCheckOutcome {
  readonly id: string;
  readonly title: string;
  readonly op?: string;
  readonly transport?: string;
  readonly durationMs?: number;
  readonly passed: boolean;
  readonly skipped: boolean;
  readonly detail: string;
}

export interface TckVerificationResult {
  readonly ok: boolean;
  readonly contract: string;
  readonly contractVersion?: string;
  readonly tckVersion?: string;
  readonly tckUrl?: string | null;
  readonly tckResolvedUri?: string | null;
  readonly provider?: string;
  readonly transport?: string;
  readonly tckSource?: string;
  readonly error?: string;
  readonly summary?: {
    readonly total: number;
    readonly executed: number;
    readonly passed: number;
    readonly skipped: number;
    readonly failed: number;
  };
  readonly checks?: readonly TckCheckOutcome[];
}

export interface RunTckOptions {
  readonly contractId: string;
  readonly contractVersion?: string | null;
  readonly providerId?: string | null;
  readonly descriptorPath?: string | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly workspaceRoot?: string;
}

function getPathValue(obj: unknown, dotPath: string): unknown {
  const parts = String(dotPath || '').split('.').filter(Boolean);
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[p];
  }
  return cur;
}

function evaluateAssertions(result: unknown, assertions: readonly TckAssertion[] = []): string[] {
  const failures: string[] = [];
  for (const a of assertions) {
    const val = getPathValue(result, a.path);
    if (a.exists && val === undefined) {
      failures.push(`Expected "${a.path}" to exist`);
      continue;
    }
    if (a.type === 'array' && !Array.isArray(val)) {
      failures.push(`Expected "${a.path}" to be an array (got ${typeof val})`);
    } else if (a.type === 'object' && (!val || typeof val !== 'object' || Array.isArray(val))) {
      failures.push(`Expected "${a.path}" to be an object (got ${Array.isArray(val) ? 'array' : typeof val})`);
    } else if (a.type === 'boolean' && typeof val !== 'boolean') {
      failures.push(`Expected "${a.path}" to be a boolean (got ${typeof val})`);
    } else if (a.type === 'string' && typeof val !== 'string') {
      failures.push(`Expected "${a.path}" to be a string (got ${typeof val})`);
    } else if (a.type === 'number' && typeof val !== 'number') {
      failures.push(`Expected "${a.path}" to be a number (got ${typeof val})`);
    } else if (a.type === 'integer' && (typeof val !== 'number' || !Number.isInteger(val))) {
      failures.push(`Expected "${a.path}" to be an integer (got ${JSON.stringify(val)})`);
    }
    if (Array.isArray(a.enum) && !a.enum.includes(val)) {
      failures.push(`Expected "${a.path}" to be one of [${a.enum.join(', ')}] (got ${JSON.stringify(val)})`);
    }
  }
  return failures;
}

export interface SpiTckRunnerOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly workspaceRoot?: string;
  readonly catalogClient?: SpiCatalogClient;
  readonly container?: SpiContractInvoker;
  readonly uriResolver?: ContractUriResolver;
}

/**
 * Extensible Technology Compatibility Kit (TCK) verification runner.
 * Injectable with custom `SpiContractInvoker` (`SpiContainer`), `ContractUriResolver`, or `SpiCatalogClient`.
 */
export class SpiTckRunner {
  private readonly env: NodeJS.ProcessEnv;
  private readonly defaultWorkspaceRoot: string;
  private readonly catalogClient?: SpiCatalogClient;
  private readonly container?: SpiContractInvoker;
  private readonly uriResolver?: ContractUriResolver;

  constructor({
    env = process.env,
    workspaceRoot = process.cwd(),
    catalogClient,
    container,
    uriResolver,
  }: SpiTckRunnerOptions = {}) {
    this.env = env;
    this.defaultWorkspaceRoot = workspaceRoot;
    this.catalogClient = catalogClient;
    this.container = container;
    this.uriResolver = uriResolver;
  }

  async verify({
    contractId,
    contractVersion = null,
    providerId = null,
    descriptorPath = null,
    env = this.env,
    workspaceRoot = this.defaultWorkspaceRoot,
  }: RunTckOptions): Promise<TckVerificationResult> {
    const ref = parseContractRef(contractId);
    const channel = ref ? ref.contract : contractId;
    const requestedVersion = contractVersion || ref?.contractVersion || null;

    let entry: ProviderEntry | undefined;
    if (descriptorPath) {
      const abs = path.resolve(descriptorPath);
      const descriptor = readJsonSafe<ProviderDescriptor | null>(abs, null);
      if (!descriptor) {
        return { ok: false, contract: channel, error: `Unreadable descriptor file: ${abs}` };
      }
      entry = {
        contract: descriptor.contract || channel,
        id: descriptor.id,
        file: abs,
        descriptor,
        permissions: checkDescriptorPermissions(abs),
        health: checkDescriptorHealth(descriptor, env),
      };
    } else {
      const all = listProviders(channel, { env });
      entry = providerId ? all.find((p) => p.id === providerId) : all[0];
      if (!entry) {
        return {
          ok: false,
          contract: channel,
          error: providerId
            ? `Provider "${providerId}" is not registered for ${channel}`
            : `No provider registered for ${channel}`,
        };
      }
    }

    const explicitDescVersion = entry.descriptor.contractVersion ? String(entry.descriptor.contractVersion).trim() : null;
    const targetVersion: string = requestedVersion || explicitDescVersion || channelToDefaultVersion(channel) || '1.0.0';
    const tckLookupRef =
      contractId.startsWith('http://') || contractId.startsWith('https://') || contractId.startsWith('file://')
        ? contractId
        : entry.descriptor.contractUri || channel;

    const client = this.catalogClient ?? new SpiCatalogClient({ env, uriResolver: this.uriResolver });
    const suiteRes = await client.getTckSuite(tckLookupRef, { version: targetVersion, cwd: workspaceRoot });
    if (!suiteRes.ok || !suiteRes.suite) {
      return {
        ok: false,
        contract: channel,
        contractVersion: targetVersion,
        error: `Failed to load TCK suite for ${tckLookupRef} (${targetVersion}): ${suiteRes.error}`,
      };
    }
    const suite = suiteRes.suite;

    const container =
      this.container ?? new SpiContainer({ env, workspaceRoot, caller: 'harness-spi-tck@0.4.0' });
    const results: TckCheckOutcome[] = [];

    const needsStrictPerms = ['exec', 'ipc', 'hybrid'].includes(entry.descriptor.transport);
    results.push({
      id: 'descriptor-permissions',
      title: 'Descriptor permissions & ownership (0600, non-symlink, same UID)',
      passed: needsStrictPerms ? entry.permissions.ok : true,
      skipped: false,
      detail: entry.permissions.ok ? 'OK' : entry.permissions.reason || 'Permission check failed',
    });

    const versionValid = explicitDescVersion
      ? isValidSemver(explicitDescVersion) && contractVersionMatchesChannel(channel, explicitDescVersion)
      : true;
    results.push({
      id: 'contract-version-valid',
      title: `Declared contractVersion is valid SemVer matching epoch channel ${channel}`,
      passed: versionValid,
      skipped: false,
      detail: explicitDescVersion
        ? versionValid
          ? `OK (${explicitDescVersion})`
          : `Invalid or mismatched contractVersion "${explicitDescVersion}" for channel "${channel}"`
        : `Legacy v0.1 descriptor omits contractVersion; defaulted to ${targetVersion} (add contractVersion for v0.2)`,
    });

    const advertised = new Set(Array.isArray(entry.descriptor.features) ? entry.descriptor.features : []);
    const missingReq = (suite.requiredFeatures || []).filter((f) => !advertised.has(f));
    results.push({
      id: 'required-features',
      title: `Advertises required contract features (${(suite.requiredFeatures || []).join(', ') || 'none'})`,
      passed: missingReq.length === 0,
      skipped: false,
      detail: missingReq.length === 0 ? 'All required features present' : `Missing: ${missingReq.join(', ')}`,
    });

    results.push({
      id: 'descriptor-health',
      title: 'Provider health precheck passes',
      passed: entry.health.ok,
      skipped: false,
      detail: entry.health.ok ? entry.health.status : `${entry.health.status}: ${entry.health.reason}`,
    });

    for (const check of suite.checks || []) {
      if (check.whenFeature && !advertised.has(check.whenFeature)) {
        results.push({
          id: check.id,
          title: check.title,
          passed: true,
          skipped: true,
          detail: `Skipped (optional feature "${check.whenFeature}" not advertised)`,
        });
        continue;
      }

      const repeats = Math.max(1, Number(check.repeat) || 1);
      const params: Record<string, unknown> = { ...(check.params || {}) };
      if (params.repoRoot === '.') params.repoRoot = workspaceRoot;
      if (params.cwd === '.') params.cwd = workspaceRoot;

      const started = Date.now();
      let lastOut: TransportInvokeResult | null = null;
      let passed = true;
      let skippedOptional = false;
      const issues: string[] = [];

      for (let i = 0; i < repeats; i += 1) {
        lastOut = await container.invokeDescriptor(entry, check.op, params);
        if (check.expectOk) {
          if (!lastOut.ok) {
            if (check.optional && !check.whenFeature && lastOut.error?.code === 'UNSUPPORTED_OP') {
              skippedOptional = true;
              break;
            }
            passed = false;
            issues.push(`Expected ok:true, got error ${lastOut.error?.code}: ${lastOut.error?.message}`);
            break;
          }
          const assertErrs = evaluateAssertions(lastOut.result, check.assertions || []);
          if (assertErrs.length > 0) {
            passed = false;
            issues.push(...assertErrs);
            break;
          }
        } else {
          if (lastOut.ok) {
            passed = false;
            issues.push('Expected structured error response (ok:false), got ok:true');
            break;
          }
          if (check.expectErrorCode && lastOut.error?.code !== check.expectErrorCode) {
            passed = false;
            issues.push(`Expected error.code "${check.expectErrorCode}", got "${lastOut.error?.code}"`);
            break;
          }
        }
      }
      const durationMs = Date.now() - started;
      if (skippedOptional) {
        results.push({
          id: check.id,
          title: check.title,
          op: check.op,
          transport: lastOut?.transport || entry.descriptor.transport,
          durationMs,
          passed: true,
          skipped: true,
          detail: `Skipped (optional operation "${check.op}" returned UNSUPPORTED_OP)`,
        });
        continue;
      }
      if (check.maxDurationMs && durationMs > check.maxDurationMs) {
        passed = false;
        issues.push(`Exceeded SLA (${durationMs}ms > ${check.maxDurationMs}ms)`);
      }

      results.push({
        id: check.id,
        title: check.title,
        op: check.op,
        transport: lastOut?.transport || entry.descriptor.transport,
        durationMs,
        passed,
        skipped: false,
        detail: passed ? 'OK' : issues.join('; '),
      });
    }

    const failed = results.filter((r) => !r.passed);
    const executed = results.filter((r) => !r.skipped);

    return {
      ok: failed.length === 0,
      contract: channel,
      contractVersion: targetVersion,
      tckVersion: suite.version || targetVersion,
      tckUrl: suiteRes.meta?.url || null,
      tckResolvedUri: suiteRes.meta?.resolvedUri || null,
      provider: entry.id,
      transport: entry.descriptor.transport,
      tckSource: suiteRes.meta?.source || 'catalog',
      summary: {
        total: results.length,
        executed: executed.length,
        passed: results.filter((r) => r.passed && !r.skipped).length,
        skipped: results.filter((r) => r.skipped).length,
        failed: failed.length,
      },
      checks: results,
    };
  }
}

export async function runTckVerification(opts: RunTckOptions): Promise<TckVerificationResult> {
  return new SpiTckRunner({ env: opts.env ?? process.env, workspaceRoot: opts.workspaceRoot ?? process.cwd() }).verify(opts);
}
