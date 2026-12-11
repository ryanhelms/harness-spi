// Generic Data-Driven Technology Compatibility Kit (TCK) Execution Engine.
// Executes ANY contract's HTTP/cached .tck.json suite against static, state, exec, ipc, or hybrid providers!
import fs from 'node:fs';
import path from 'node:path';
import { createCatalogClient } from './catalog-client.mjs';
import { checkDescriptorHealth, createSpiContainer, listProviders } from './container.mjs';
import { checkDescriptorPermissions, readJsonSafe } from './paths.mjs';
import {
  channelToDefaultVersion,
  contractVersionMatchesChannel,
  isValidSemver,
  parseContractRef,
} from './semver.mjs';

function getPathValue(obj, dotPath) {
  const parts = String(dotPath || '').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

function evaluateAssertions(result, assertions = []) {
  const failures = [];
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
    }
    if (Array.isArray(a.enum) && !a.enum.includes(val)) {
      failures.push(`Expected "${a.path}" to be one of [${a.enum.join(', ')}] (got ${JSON.stringify(val)})`);
    }
  }
  return failures;
}

export async function runTckVerification({
  contractId,
  contractVersion = null,
  providerId = null,
  descriptorPath = null,
  env = process.env,
  workspaceRoot = process.cwd(),
} = {}) {
  const ref = parseContractRef(contractId);
  const channel = ref ? ref.contract : contractId;
  const requestedVersion = contractVersion || ref?.contractVersion || null;

  // Locate target provider entry FIRST so we can pin TCK to the provider's declared contractVersion!
  let entry = null;
  if (descriptorPath) {
    const abs = path.resolve(descriptorPath);
    const descriptor = readJsonSafe(abs, null);
    if (!descriptor) {
      return { ok: false, contract: channel, error: `Unreadable descriptor file: ${abs}` };
    }
    entry = {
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
  const targetVersion = requestedVersion || explicitDescVersion || channelToDefaultVersion(channel);
  const tckLookupRef =
    contractId.startsWith('http://') || contractId.startsWith('https://') || contractId.startsWith('file://')
      ? contractId
      : entry.descriptor.contractUri || channel;

  const client = createCatalogClient({ env });
  const suiteRes = await client.getTckSuite(tckLookupRef, { version: targetVersion, cwd: workspaceRoot });
  if (!suiteRes.ok) {
    return { ok: false, contract: channel, contractVersion: targetVersion, error: `Failed to load TCK suite for ${tckLookupRef} (${targetVersion}): ${suiteRes.error}` };
  }
  const suite = suiteRes.suite;

  const container = createSpiContainer({ env, workspaceRoot, caller: 'harness-spi-tck@0.2.0' });
  const results = [];

  // Check 1: Descriptor security & permissions
  const needsStrictPerms = ['exec', 'ipc', 'hybrid'].includes(entry.descriptor.transport);
  results.push({
    id: 'descriptor-permissions',
    title: 'Descriptor permissions & ownership (0600, non-symlink, same UID)',
    passed: needsStrictPerms ? entry.permissions.ok : true,
    skipped: false,
    detail: entry.permissions.ok ? 'OK' : entry.permissions.reason,
  });

  // Check 2: SemVer contractVersion validity & epoch channel match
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

  // Check 3: Required features advertised
  const advertised = new Set(Array.isArray(entry.descriptor.features) ? entry.descriptor.features : []);
  const missingReq = (suite.requiredFeatures || []).filter((f) => !advertised.has(f));
  results.push({
    id: 'required-features',
    title: `Advertises required contract features (${(suite.requiredFeatures || []).join(', ') || 'none'})`,
    passed: missingReq.length === 0,
    skipped: false,
    detail: missingReq.length === 0 ? 'All required features present' : `Missing: ${missingReq.join(', ')}`,
  });

  // Check 3: Health
  results.push({
    id: 'descriptor-health',
    title: 'Provider health precheck passes',
    passed: entry.health.ok,
    skipped: false,
    detail: entry.health.ok ? entry.health.status : `${entry.health.status}: ${entry.health.reason}`,
  });

  // Execute every declarative check from the HTTP/cached .tck.json suite!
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
    const params = { ...(check.params || {}) };
    if (params.repoRoot === '.') params.repoRoot = workspaceRoot;
    if (params.cwd === '.') params.cwd = workspaceRoot;

    const started = Date.now();
    let lastOut = null;
    let passed = true;
    const issues = [];

    for (let i = 0; i < repeats; i += 1) {
      lastOut = await container.invokeDescriptor(entry, check.op, params);
      if (check.expectOk) {
        if (!lastOut.ok) {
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
