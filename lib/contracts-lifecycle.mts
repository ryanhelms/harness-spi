// Contract Lifecycle Management: init, lint, SemVer breaking-change diff, publish, federate, and What's New feed.
import fs from 'node:fs';
import path from 'node:path';
import { createCatalogClient } from './catalog-client.mts';
import {
  DEFAULT_CATALOG_URL,
  SPI_VERSION,
  classifyContractNamespace,
  contractSlug,
  isValidContractId,
  readJsonSafe,
} from './paths.mts';
import {
  channelToDefaultVersion,
  compareSemver,
  contractVersionMatchesChannel,
  parseSemver,
} from './semver.mts';
import type {
  Cardinality,
  ContractJsonSchema,
  ContractModelDef,
  ContractNamespaceInfo,
  ContractSpecification,
  FailMode,
  TckSuite,
} from './types.mts';

export { parseSemver, compareSemver };

const VALID_CARDINALITIES: readonly string[] = ['singleton', 'collection', 'pipeline'];
const VALID_FAIL_MODES: readonly string[] = ['fail-open', 'fail-closed'];
const VALID_TRANSPORTS: readonly string[] = ['static', 'state', 'exec', 'ipc', 'hybrid', 'injected'];

export interface InitContractOptions {
  readonly contractId: string;
  readonly version?: string | null;
  readonly name?: string | null;
  readonly cardinality?: Cardinality;
  readonly failMode?: FailMode | null;
  readonly summary?: string;
  readonly dir?: string;
}

export interface ContractLintResult {
  readonly ok: boolean;
  readonly contractId?: string | null;
  readonly version?: string | null;
  readonly errors: string[];
  readonly warnings: string[];
}

export interface ContractDiffResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly oldId?: string;
  readonly newId?: string;
  readonly oldVersion?: string;
  readonly newVersion?: string;
  readonly requiredBump?: 'major' | 'minor' | 'patch' | 'none';
  readonly versionCompliant?: boolean;
  readonly versionReason?: string;
  readonly breaking?: string[];
  readonly minor?: string[];
  readonly patch?: string[];
}

export interface InitContractResult {
  readonly ok: true;
  readonly contractId: string;
  readonly namespace: ContractNamespaceInfo;
  readonly outDir: string;
  readonly files: readonly string[];
  readonly contract: ContractSpecification;
  readonly tck: TckSuite;
}

export interface LoadedContractDir {
  readonly dir: string;
  readonly contract: ContractSpecification | null;
  readonly tck: TckSuite | null;
}

export interface PublishContractResult {
  readonly ok: boolean;
  readonly stage?: string;
  readonly status?: number;
  readonly registry?: string;
  readonly error?: string;
  readonly errors?: string[];
  readonly warnings?: string[];
  readonly [key: string]: unknown;
}

export interface FederateRegisterResult {
  readonly ok?: boolean;
  readonly status: number;
  readonly registry: string;
  readonly error?: string;
  readonly [key: string]: unknown;
}

export interface RegistryFeedItem {
  readonly contract: string;
  readonly version: string;
  readonly trust: string;
  readonly summary?: string;
  readonly [key: string]: unknown;
}

export interface RegistryFeedResult {
  readonly ok?: boolean;
  readonly source: string;
  readonly registry?: string;
  readonly items?: readonly RegistryFeedItem[];
  readonly [key: string]: unknown;
}

export function initContractScaffold({
  contractId,
  version = null,
  name = null,
  cardinality = 'singleton',
  failMode = null,
  summary = '',
  dir = process.cwd(),
}: InitContractOptions): InitContractResult {
  const ns = classifyContractNamespace(contractId);
  const resolvedVersion: string = version ? String(version).trim() : (channelToDefaultVersion(contractId) ?? '1.0.0');
  if (!parseSemver(resolvedVersion)) {
    throw new Error(`Invalid SemVer version "${resolvedVersion}"`);
  }
  if (!contractVersionMatchesChannel(contractId, resolvedVersion)) {
    throw new Error(`Version "${resolvedVersion}" does not match compatibility-epoch channel "${contractId}"`);
  }
  if (!VALID_CARDINALITIES.includes(cardinality)) {
    throw new Error(`Invalid cardinality "${cardinality}" (valid: ${VALID_CARDINALITIES.join(', ')})`);
  }
  const resolvedFailMode: FailMode = failMode || (cardinality === 'pipeline' ? 'fail-closed' : 'fail-open');
  if (!VALID_FAIL_MODES.includes(resolvedFailMode)) {
    throw new Error(`Invalid failMode "${resolvedFailMode}"`);
  }

  const slug = contractSlug(contractId);
  const outDir = path.resolve(dir, slug);
  fs.mkdirSync(outDir, { recursive: true });

  const displayName =
    name ||
    ns.name
      .split('-')
      .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
      .join(' ');
  const defaultOp = cardinality === 'collection' ? 'list' : cardinality === 'pipeline' ? 'evaluate' : 'query';

  const contract: ContractSpecification = {
    id: contractId,
    name: displayName,
    version: resolvedVersion,
    spiVersion: SPI_VERSION,
    status: ns.preReleaseChannel ? 'experimental' : 'stable',
    namespace: ns.tier,
    owner: ns.owner,
    cardinality,
    ...(cardinality === 'pipeline' ? { pipelinePolicy: 'fail-fast-deny' as const } : {}),
    failMode: resolvedFailMode,
    allowWorkspaceStatic: cardinality === 'collection',
    summary: summary || `${displayName} capability contract for Harness SPI.`,
    tags: [ns.name, cardinality, ...(ns.owner ? [ns.owner] : [])],
    synonyms: [],
    supportedTransports:
      cardinality === 'pipeline' ? ['exec', 'ipc', 'hybrid', 'injected'] : ['static', 'state', 'exec', 'ipc', 'hybrid', 'injected'],
    features: {
      required: [defaultOp],
      optional: [],
    },
    operations: {
      [defaultOp]: {
        required: true,
        summary: `Primary ${defaultOp} operation for ${contractId}.`,
        inputSchema: { type: 'object', properties: {} },
        outputSchema:
          cardinality === 'pipeline'
            ? {
                type: 'object',
                required: ['decision'],
                properties: { decision: { enum: ['allow', 'ask', 'deny'] }, reason: { type: ['string', 'null'] } },
              }
            : cardinality === 'collection'
              ? { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { type: 'object' } } } }
              : { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },
      },
    },
    events: [],
    aiHints: {
      constructorRecipe: `Implement ${defaultOp} and return UNSUPPORTED_OP for unknown operations.`,
      invariants: ['Ignore unknown fields in wire requests and responses for forward compatibility.'],
    },
  };

  const tck: TckSuite = {
    spiVersion: SPI_VERSION,
    contract: contractId,
    version: resolvedVersion,
    summary: `Conformance suite for ${contractId} (v${resolvedVersion}).`,
    requiredFeatures: [defaultOp],
    checks: [
      {
        id: `${defaultOp}-basic`,
        title: `${defaultOp}() returns a valid response shape`,
        op: defaultOp,
        params: {},
        expectOk: true,
        assertions:
          cardinality === 'pipeline'
            ? [{ path: 'decision', enum: ['allow', 'ask', 'deny'] }]
            : cardinality === 'collection'
              ? [{ path: 'items', type: 'array' }]
              : [{ path: 'ok', type: 'boolean' }],
      },
      {
        id: 'unknown-op-clean-error',
        title: 'Unknown operation returns structured UNSUPPORTED_OP error',
        op: '__tck_nonexistent_op__',
        params: {},
        expectOk: false,
        expectErrorCode: 'UNSUPPORTED_OP',
      },
    ],
  };

  const contractFile = path.join(outDir, 'contract.json');
  const tckFile = path.join(outDir, 'tck.json');
  const readmeFile = path.join(outDir, 'README.md');
  fs.writeFileSync(contractFile, `${JSON.stringify(contract, null, 2)}\n`, 'utf8');
  fs.writeFileSync(tckFile, `${JSON.stringify(tck, null, 2)}\n`, 'utf8');
  fs.writeFileSync(
    readmeFile,
    `# ${displayName} (\`${contractId}\`)\n\n${contract.summary}\n\n## Validate & Publish\n\n\`\`\`bash\nharness-spi contract lint ${outDir}\nharness-spi contract publish ${outDir}\n\`\`\`\n`,
    'utf8',
  );

  return { ok: true as const, contractId, namespace: ns, outDir, files: [contractFile, tckFile, readmeFile], contract, tck };
}

export function loadContractDir(targetPath: string): LoadedContractDir {
  const abs = path.resolve(targetPath);
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    const contract = readJsonSafe<ContractSpecification | null>(path.join(abs, 'contract.json'), null);
    const tck = readJsonSafe<TckSuite | null>(path.join(abs, 'tck.json'), null);
    return { dir: abs, contract, tck };
  }
  const contract = readJsonSafe<ContractSpecification | null>(abs, null);
  const tck = readJsonSafe<TckSuite | null>(path.join(path.dirname(abs), 'tck.json'), null);
  return { dir: path.dirname(abs), contract, tck };
}

export function lintContract({
  contract,
  tck = null,
}: { readonly contract?: Partial<ContractSpecification> | null; readonly tck?: Partial<TckSuite> | null } = {}): ContractLintResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!contract || typeof contract !== 'object') {
    return { ok: false, errors: ['Contract JSON is missing or unreadable'], warnings };
  }
  if (!isValidContractId(contract.id)) {
    errors.push(
      `Invalid contract id "${contract.id}". Use <name>@<major|0.minor>, @<org>/<name>@<major|0.minor>, <domain>/<name>@<major|0.minor>, or local/<name>@<major|0.minor>.`,
    );
  }
  const sv = parseSemver(contract.version);
  if (!sv) {
    errors.push(`Invalid SemVer version "${contract.version}" (expected major.minor.patch[-prerelease]).`);
  } else if (isValidContractId(contract.id) && !contractVersionMatchesChannel(contract.id!, sv)) {
    const ns = classifyContractNamespace(contract.id!);
    errors.push(
      `Contract version "${contract.version}" does not match compatibility-epoch channel "@${ns.epoch}" (${ns.preReleaseChannel ? `requires 0.${ns.minor}.x` : `requires ${ns.major}.x.y`}).`,
    );
  }
  if (typeof contract.name !== 'string' || !contract.name.trim()) errors.push('Missing non-empty "name".');
  if (typeof contract.summary !== 'string' || contract.summary.trim().length < 12) {
    errors.push('Missing descriptive "summary" (>= 12 chars for AI search discoverability).');
  }
  if (!VALID_CARDINALITIES.includes(String(contract.cardinality))) {
    errors.push(`Invalid cardinality "${contract.cardinality}" (valid: ${VALID_CARDINALITIES.join(', ')}).`);
  }
  if (!VALID_FAIL_MODES.includes(String(contract.failMode))) {
    errors.push(`Invalid failMode "${contract.failMode}" (valid: ${VALID_FAIL_MODES.join(', ')}).`);
  }
  if (!contract.operations || typeof contract.operations !== 'object' || Object.keys(contract.operations).length === 0) {
    errors.push('Contract must define at least one operation in "operations".');
  }
  const reqFeatures = Array.isArray(contract.features?.required) ? contract.features.required : [];
  if (reqFeatures.length === 0) {
    warnings.push('No required features listed in features.required[].');
  }
  for (const t of contract.supportedTransports || []) {
    if (!VALID_TRANSPORTS.includes(t)) errors.push(`Unsupported transport "${t}" in supportedTransports.`);
  }
  if (contract.cardinality === 'pipeline' && contract.failMode !== 'fail-closed') {
    warnings.push('Pipeline contracts handling security/guard logic SHOULD default to failMode: "fail-closed".');
  }
  if (!Array.isArray(contract.tags) || contract.tags.length === 0) {
    warnings.push('Add tags[] so AI agents can discover this contract via faceted search.');
  }

  const mergedModels: Record<string, ContractModelDef> = {
    ...(contract.$defs ?? {}),
    ...(contract.models ?? {}),
  };

  const collectRefs = (schema: ContractJsonSchema | undefined, label: string): void => {
    if (!schema || typeof schema !== 'object') return;
    if (typeof schema.$ref === 'string') {
      const refName = schema.$ref.startsWith('#/models/')
        ? schema.$ref.slice('#/models/'.length)
        : schema.$ref.startsWith('#/$defs/')
          ? schema.$ref.slice('#/$defs/'.length)
          : schema.$ref;
      if (!Object.prototype.hasOwnProperty.call(mergedModels, refName)) {
        errors.push(`${label} references unknown model "${schema.$ref}".`);
      }
    }
    if (schema.items) collectRefs(schema.items, `${label}.items`);
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      collectRefs(schema.additionalProperties, `${label}.additionalProperties`);
    }
    for (const [k, prop] of Object.entries(schema.properties || {})) {
      collectRefs(prop, `${label}.properties.${k}`);
    }
    for (const branch of schema.oneOf || []) collectRefs(branch, `${label}.oneOf`);
    for (const branch of schema.anyOf || []) collectRefs(branch, `${label}.anyOf`);
  };

  for (const [modelName, modelDef] of Object.entries(mergedModels)) {
    if (!modelDef || typeof modelDef !== 'object') {
      errors.push(`models.${modelName} must be an object schema.`);
      continue;
    }
    const kind = modelDef.kind ?? (modelDef.enumKind ? `${modelDef.enumKind}-enum` : undefined);
    if ((kind === 'closed-enum' || kind === 'open-enum') && (!Array.isArray(modelDef.enum) || modelDef.enum.length === 0)) {
      errors.push(`models.${modelName} (${kind}) must declare a non-empty enum array.`);
    }
    collectRefs(modelDef, `models.${modelName}`);
  }

  for (const [opName, opDef] of Object.entries(contract.operations || {})) {
    collectRefs(opDef?.inputSchema, `operations.${opName}.inputSchema`);
    collectRefs(opDef?.outputSchema, `operations.${opName}.outputSchema`);
  }

  for (const [idx, ev] of (Array.isArray(contract.events) ? contract.events : []).entries()) {
    if (ev?.payload !== undefined) {
      if (!ev.payload || typeof ev.payload !== 'object' || Array.isArray(ev.payload)) {
        errors.push(`events[${idx}].payload must be a JSON Schema object.`);
      } else {
        collectRefs(ev.payload, `events[${idx}].payload`);
      }
    }
  }

  for (const [idx, errSpec] of (Array.isArray(contract.errors) ? contract.errors : []).entries()) {
    if (!errSpec || typeof errSpec.code !== 'string' || !errSpec.code.trim()) {
      errors.push(`errors[${idx}] must declare a non-empty "code".`);
    }
    if (errSpec?.detailSchema) {
      collectRefs(errSpec.detailSchema, `errors[${idx}].detailSchema`);
    }
  }

  if (!tck) {
    warnings.push('No companion tck.json found; publishing stable contracts to the public registry requires a TCK suite.');
  } else {
    if (tck.contract !== contract.id) {
      errors.push(`TCK contract "${tck.contract}" does not match contract id "${contract.id}".`);
    }
    if (tck.version && contract.version && tck.version !== contract.version) {
      errors.push(`TCK version "${tck.version}" must match contract version "${contract.version}".`);
    }
    const checks = Array.isArray(tck.checks) ? tck.checks : [];
    if (checks.length === 0) errors.push('TCK suite must contain at least one check in checks[].');
    const opsCovered = new Set(checks.map((c) => c.op));
    for (const [opName, opDef] of Object.entries(contract.operations || {})) {
      if (opDef?.required && !opsCovered.has(opName)) {
        errors.push(`Required operation "${opName}" has no test check in tck.json.`);
      }
    }
    const hasUnsupportedOpCheck = checks.some((c) => c.expectOk === false && c.expectErrorCode === 'UNSUPPORTED_OP');
    if (!hasUnsupportedOpCheck) {
      errors.push('TCK suite must include an unknown-op check expecting error code "UNSUPPORTED_OP".');
    }
    for (const [idx, fix] of (Array.isArray(tck.fixtures) ? tck.fixtures : []).entries()) {
      if (!fix?.id || !fix?.op) {
        errors.push(`tck.fixtures[${idx}] must declare both "id" and "op".`);
      } else if (contract.operations && !contract.operations[fix.op]) {
        errors.push(`tck.fixtures[${idx}] ("${fix.id}") targets undefined operation "${fix.op}".`);
      }
    }
    for (const [idx, neg] of (Array.isArray(tck.negative) ? tck.negative : []).entries()) {
      if (!neg?.id || !neg?.op || !neg?.expectErrorCode) {
        errors.push(`tck.negative[${idx}] must declare "id", "op", and "expectErrorCode".`);
      }
    }
  }

  return { ok: errors.length === 0, contractId: contract.id || null, version: contract.version || null, errors, warnings };
}

export function diffContracts(oldC: ContractSpecification | null | undefined, newC: ContractSpecification | null | undefined): ContractDiffResult {
  const breaking: string[] = [];
  const minor: string[] = [];
  const patch: string[] = [];

  if (!oldC || !newC) {
    return { ok: false, error: 'Both oldContract and newContract are required' };
  }

  if (oldC.id !== newC.id) {
    const oldNs = classifyContractNamespace(oldC.id);
    const newNs = classifyContractNamespace(newC.id);
    if (oldNs.name !== newNs.name || oldNs.owner !== newNs.owner) {
      breaking.push(`Contract identity changed (${oldC.id} -> ${newC.id})`);
    } else {
      const epochAdvanced =
        newNs.major > oldNs.major ||
        (oldNs.major === 0 && newNs.major === 0 && (newNs.minor ?? 0) > (oldNs.minor ?? 0));
      if (!epochAdvanced) {
        breaking.push(`Contract compatibility epoch decreased or did not advance (${oldC.id} -> ${newC.id})`);
      }
    }
  }

  if (oldC.cardinality !== newC.cardinality) {
    breaking.push(`Cardinality changed (${oldC.cardinality} -> ${newC.cardinality})`);
  }
  if (oldC.failMode === 'fail-closed' && newC.failMode === 'fail-open') {
    breaking.push('Security weakening: failMode changed from fail-closed to fail-open');
  } else if (oldC.failMode !== newC.failMode) {
    minor.push(`failMode changed (${oldC.failMode} -> ${newC.failMode})`);
  }

  const oldReqFeat = new Set(oldC.features?.required || []);
  const newReqFeat = new Set(newC.features?.required || []);
  const oldOptFeat = new Set(oldC.features?.optional || []);
  const newOptFeat = new Set(newC.features?.optional || []);

  for (const f of oldReqFeat) {
    if (!newReqFeat.has(f)) breaking.push(`Removed required feature "${f}"`);
  }
  for (const f of newReqFeat) {
    if (!oldReqFeat.has(f)) breaking.push(`Added new required feature "${f}" (must be optional in minor release)`);
  }
  for (const f of newOptFeat) {
    if (!oldOptFeat.has(f) && !oldReqFeat.has(f)) minor.push(`Added optional feature "${f}"`);
  }

  const resolveSchemaObj = (
    schema: ContractJsonSchema | undefined,
    models: Record<string, ContractModelDef>,
  ): { required?: readonly string[]; properties?: Record<string, ContractJsonSchema> } | undefined => {
    if (!schema) return undefined;
    if (typeof schema.$ref === 'string') {
      const refName = schema.$ref.startsWith('#/models/')
        ? schema.$ref.slice('#/models/'.length)
        : schema.$ref.startsWith('#/$defs/')
          ? schema.$ref.slice('#/$defs/'.length)
          : schema.$ref;
      return models[refName] ?? schema;
    }
    return schema;
  };
  const oldModels: Record<string, ContractModelDef> = { ...(oldC.$defs ?? {}), ...(oldC.models ?? {}) };
  const newModels: Record<string, ContractModelDef> = { ...(newC.$defs ?? {}), ...(newC.models ?? {}) };

  const oldOps = oldC.operations || {};
  const newOps = newC.operations || {};
  for (const [opName, oldOp] of Object.entries(oldOps)) {
    const newOp = newOps[opName];
    if (!newOp) {
      breaking.push(`Removed operation "${opName}"`);
      continue;
    }
    if (!oldOp.required && newOp.required) {
      breaking.push(`Operation "${opName}" changed from optional to required`);
    }
    const oldInSchema = resolveSchemaObj(oldOp.inputSchema, oldModels);
    const newInSchema = resolveSchemaObj(newOp.inputSchema, newModels);
    const oldOutSchema = resolveSchemaObj(oldOp.outputSchema, oldModels);
    const newOutSchema = resolveSchemaObj(newOp.outputSchema, newModels);

    const oldInReq = new Set(oldInSchema?.required || []);
    const newInReq = new Set(newInSchema?.required || []);
    for (const field of newInReq) {
      if (!oldInReq.has(field)) breaking.push(`Operation "${opName}" added new required input field "${field}"`);
    }
    const oldOutReq = new Set(oldOutSchema?.required || []);
    const newOutReq = new Set(newOutSchema?.required || []);
    for (const field of oldOutReq) {
      if (!newOutReq.has(field)) breaking.push(`Operation "${opName}" removed required output field "${field}"`);
    }
    const oldInProps = new Set(Object.keys(oldInSchema?.properties || {}));
    for (const p of Object.keys(newInSchema?.properties || {})) {
      if (!oldInProps.has(p)) minor.push(`Operation "${opName}" added optional input property "${p}"`);
    }
    const oldOutProps = new Set(Object.keys(oldOutSchema?.properties || {}));
    for (const p of Object.keys(newOutSchema?.properties || {})) {
      if (!oldOutProps.has(p)) minor.push(`Operation "${opName}" added output property "${p}"`);
    }
  }
  for (const [opName, newOp] of Object.entries(newOps)) {
    if (!oldOps[opName]) {
      if (newOp.required) breaking.push(`Added new required operation "${opName}"`);
      else minor.push(`Added new optional operation "${opName}"`);
    }
  }

  const oldEvents = new Set((oldC.events || []).map((e) => e.type));
  for (const ev of newC.events || []) {
    if (!oldEvents.has(ev.type)) minor.push(`Added event type "${ev.type}"`);
  }

  if (oldC.summary !== newC.summary || JSON.stringify(oldC.aiHints || {}) !== JSON.stringify(newC.aiHints || {})) {
    patch.push('Updated summary or aiHints metadata');
  }

  const requiredBump: 'major' | 'minor' | 'patch' | 'none' =
    breaking.length > 0 ? 'major' : minor.length > 0 ? 'minor' : patch.length > 0 ? 'patch' : 'none';

  const oldV = parseSemver(oldC.version);
  const newV = parseSemver(newC.version);
  let versionCompliant = true;
  let versionReason = 'OK';
  let breakingEpochAdvanced = false;
  if (oldV && newV) {
    const isPreOne = oldV.major === 0;
    breakingEpochAdvanced = isPreOne
      ? newV.major >= 1 || (newV.major === 0 && newV.minor > oldV.minor)
      : newV.major > oldV.major;
    if (requiredBump === 'major' && !breakingEpochAdvanced) {
      versionCompliant = false;
      versionReason = isPreOne
        ? `Breaking changes on 0.x require bumping to @0.${oldV.minor + 1} (0.${oldV.minor + 1}.0) or @1 (1.0.0)`
        : `Breaking changes require bumping major version beyond ${oldC.version} (and @${oldV.major + 1} contract id)`;
    } else if (requiredBump === 'minor') {
      if (isPreOne) {
        if (compareSemver(newV, oldV) <= 0) {
          versionCompliant = false;
          versionReason = `Additive changes on 0.${oldV.minor}.x require advancing version beyond ${oldC.version}`;
        }
      } else if (newV.major !== oldV.major || newV.minor <= oldV.minor) {
        versionCompliant = false;
        versionReason = `Additive changes require bumping minor version (got ${newC.version}, prev ${oldC.version})`;
      }
    } else if (requiredBump === 'patch' && compareSemver(newV, oldV) <= 0) {
      versionCompliant = false;
      versionReason = `Patch changes require advancing version beyond ${oldC.version}`;
    }
  }

  return {
    ok: versionCompliant && (breaking.length === 0 || breakingEpochAdvanced),
    oldId: oldC.id,
    newId: newC.id,
    oldVersion: oldC.version,
    newVersion: newC.version,
    requiredBump,
    versionCompliant,
    versionReason,
    breaking,
    minor,
    patch,
  };
}

function resolveRegistryBase(registryUrl: string | null | undefined, env: NodeJS.ProcessEnv): string {
  const raw = registryUrl || env.HARNESS_SPI_REGISTRY_URL || env.HARNESS_SPI_CATALOG_URL || DEFAULT_CATALOG_URL;
  const u = new URL(raw);
  return `${u.protocol}//${u.host}`;
}

export async function publishContract({
  dir,
  registryUrl = null,
  token = null,
  tokenEnv = 'HARNESS_SPI_TOKEN',
  env = process.env,
}: {
  readonly dir: string;
  readonly registryUrl?: string | null;
  readonly token?: string | null;
  readonly tokenEnv?: string;
  readonly env?: NodeJS.ProcessEnv;
}): Promise<PublishContractResult> {
  const loaded = loadContractDir(dir);
  const lint = lintContract(loaded);
  if (!lint.ok || !loaded.contract) {
    return { ...lint, ok: false, stage: 'lint' };
  }
  const ns = classifyContractNamespace(loaded.contract.id);
  if (ns.tier === 'local') {
    return {
      ok: false,
      stage: 'namespace',
      error:
        'Contracts under local/* are private drafts and cannot be published to a public registry. Rename to @<org>/<name>@1 or <domain>/<name>@1.',
    };
  }

  const base = resolveRegistryBase(registryUrl, env);
  const bearer = token || (tokenEnv && env[tokenEnv] ? String(env[tokenEnv]).trim() : '');
  const resp = await fetch(`${base}/api/v0.1/publish`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({ contract: loaded.contract, tck: loaded.tck }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }))) as Record<string, unknown>;
  return { ok: resp.ok && data.ok !== false, ...data, status: resp.status, registry: base };
}

export async function registerFederatedDomain({
  wellKnownUrl,
  registryUrl = null,
  token = null,
  tokenEnv = 'HARNESS_SPI_TOKEN',
  env = process.env,
}: {
  readonly wellKnownUrl: string;
  readonly registryUrl?: string | null;
  readonly token?: string | null;
  readonly tokenEnv?: string;
  readonly env?: NodeJS.ProcessEnv;
}): Promise<FederateRegisterResult> {
  if (!wellKnownUrl) throw new Error('wellKnownUrl is required (e.g. https://acme.com/.well-known/harness-spi.json)');
  const base = resolveRegistryBase(registryUrl, env);
  const bearer = token || (tokenEnv && env[tokenEnv] ? String(env[tokenEnv]).trim() : '');
  const resp = await fetch(`${base}/api/v0.1/federate`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify({ wellKnownUrl }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = (await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }))) as Record<string, unknown>;
  return { ...data, status: resp.status, registry: base };
}

export async function fetchRegistryFeed({
  registryUrl = null,
  env = process.env,
}: { readonly registryUrl?: string | null; readonly env?: NodeJS.ProcessEnv } = {}): Promise<RegistryFeedResult> {
  if (registryUrl || env.HARNESS_SPI_REGISTRY_URL || env.HARNESS_SPI_CATALOG_URL) {
    const base = resolveRegistryBase(registryUrl, env);
    try {
      const resp = await fetch(`${base}/v0.1/feed.json`, { signal: AbortSignal.timeout(5000) });
      if (resp.ok) {
        const body = (await resp.json()) as Record<string, unknown>;
        return { ...body, source: 'http', registry: base };
      }
    } catch {
      // fall through to client discovery
    }
  }
  const client = createCatalogClient({ env });
  const disc = await client.discoverCatalogs();
  return {
    ok: disc.ok,
    source: 'catalog-fallback',
    items: (disc.contracts || []).map((c) => ({
      contract: c.id,
      version: (c.version as string) || '1.0.0',
      trust: 'official',
      summary: c.summary,
    })),
  };
}
