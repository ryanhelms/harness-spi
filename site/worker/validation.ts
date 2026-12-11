import {
  CONTRACT_ID_RE,
  type LintResult,
  compareSemver,
  contractVersionMatchesChannel,
  parseSemver,
} from './worker-types';

export const MAX_CONTRACT_BYTES = 262_144;

const VALID_CARDINALITIES = new Set<string>(['singleton', 'collection', 'pipeline']);
const VALID_FAIL_MODES = new Set<string>(['fail-open', 'fail-closed']);
const VALID_TRANSPORTS = new Set<string>(['static', 'state', 'exec', 'ipc', 'hybrid', 'injected']);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function mergeModels(contract: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  const defs = contract.$defs;
  if (isPlainObject(defs)) {
    for (const [k, v] of Object.entries(defs)) {
      if (isPlainObject(v)) out[k] = v;
    }
  }
  const models = contract.models;
  if (isPlainObject(models)) {
    for (const [k, v] of Object.entries(models)) {
      if (isPlainObject(v)) out[k] = v;
    }
  }
  return out;
}

function extractRefName(ref: string): { readonly validPrefix: boolean; readonly name: string } {
  if (ref.startsWith('#/models/')) {
    return { validPrefix: true, name: ref.slice('#/models/'.length) };
  }
  if (ref.startsWith('#/$defs/')) {
    return { validPrefix: true, name: ref.slice('#/$defs/'.length) };
  }
  return { validPrefix: false, name: ref };
}

function validateSchemaRefsAndEnums(
  schema: unknown,
  label: string,
  models: Record<string, Record<string, unknown>>,
  errors: string[],
  visited: WeakSet<object>,
): void {
  if (!isPlainObject(schema)) return;
  if (visited.has(schema)) return;
  visited.add(schema);

  if (typeof schema.$ref === 'string') {
    const parsed = extractRefName(schema.$ref);
    if (!parsed.validPrefix || !parsed.name || !Object.prototype.hasOwnProperty.call(models, parsed.name)) {
      errors.push(`${label} references unknown or invalid model "${schema.$ref}".`);
    }
  }

  const kind = typeof schema.kind === 'string' ? schema.kind : undefined;
  const enumKind = typeof schema.enumKind === 'string' ? schema.enumKind : undefined;
  const isEnumDecl =
    kind === 'closed-enum' ||
    kind === 'open-enum' ||
    enumKind === 'closed' ||
    enumKind === 'open' ||
    schema.enum !== undefined;
  if (isEnumDecl) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      errors.push(`${label} declares an enum without a non-empty enum array.`);
    }
  }

  if (schema.items !== undefined) {
    validateSchemaRefsAndEnums(schema.items, `${label}.items`, models, errors, visited);
  }
  if (isPlainObject(schema.additionalProperties)) {
    validateSchemaRefsAndEnums(schema.additionalProperties, `${label}.additionalProperties`, models, errors, visited);
  }
  if (isPlainObject(schema.properties)) {
    for (const [propName, propSchema] of Object.entries(schema.properties)) {
      validateSchemaRefsAndEnums(propSchema, `${label}.properties.${propName}`, models, errors, visited);
    }
  }
  for (const unionKey of ['oneOf', 'anyOf', 'allOf'] as const) {
    const branches = schema[unionKey];
    if (Array.isArray(branches)) {
      for (let i = 0; i < branches.length; i += 1) {
        validateSchemaRefsAndEnums(branches[i], `${label}.${unionKey}[${i}]`, models, errors, visited);
      }
    }
  }
}

export function lintContractServer(
  contract: Record<string, unknown>,
  tck: Record<string, unknown> | null,
): LintResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!isPlainObject(contract)) {
    return { ok: false, errors: ['Contract JSON must be a non-null object.'], warnings };
  }

  const rawBytes = new TextEncoder().encode(JSON.stringify(contract)).byteLength;
  if (rawBytes > MAX_CONTRACT_BYTES) {
    errors.push(`Contract payload exceeds maximum allowed size of ${MAX_CONTRACT_BYTES} bytes (${rawBytes} bytes).`);
  }

  const contractId = typeof contract.id === 'string' ? contract.id : '';
  if (!CONTRACT_ID_RE.test(contractId)) {
    errors.push(
      `Invalid contract id "${String(contract.id ?? '')}". Expected <name>@<major|0.minor>, @<org>/<name>@<major|0.minor>, or <domain>/<name>@<major|0.minor>.`,
    );
  }

  const versionStr = typeof contract.version === 'string' ? contract.version : '';
  const sv = parseSemver(versionStr);
  if (!sv) {
    errors.push(`Invalid SemVer version "${String(contract.version ?? '')}".`);
  } else if (CONTRACT_ID_RE.test(contractId) && !contractVersionMatchesChannel(contractId, sv.raw)) {
    errors.push(`Contract version "${sv.raw}" does not match compatibility-epoch channel "${contractId}".`);
  }

  if (typeof contract.name !== 'string' || contract.name.trim().length === 0) {
    errors.push('Missing non-empty "name".');
  }
  if (typeof contract.summary !== 'string' || contract.summary.trim().length < 12) {
    errors.push('Missing descriptive "summary" (>= 12 chars required).');
  }
  if (typeof contract.cardinality !== 'string' || !VALID_CARDINALITIES.has(contract.cardinality)) {
    errors.push(`Invalid cardinality "${String(contract.cardinality ?? '')}" (valid: singleton, collection, pipeline).`);
  }
  if (typeof contract.failMode !== 'string' || !VALID_FAIL_MODES.has(contract.failMode)) {
    errors.push(`Invalid failMode "${String(contract.failMode ?? '')}" (valid: fail-open, fail-closed).`);
  }

  const operations = contract.operations;
  if (!isPlainObject(operations) || Object.keys(operations).length === 0) {
    errors.push('Contract must define at least one operation in "operations".');
  }

  if (contract.supportedTransports !== undefined) {
    if (!Array.isArray(contract.supportedTransports)) {
      errors.push('"supportedTransports" must be an array.');
    } else {
      for (const t of contract.supportedTransports) {
        if (typeof t !== 'string' || !VALID_TRANSPORTS.has(t)) {
          errors.push(`Unsupported transport "${String(t)}" in supportedTransports.`);
        }
      }
    }
  }

  if (contract.cardinality === 'pipeline' && contract.failMode !== 'fail-closed') {
    warnings.push('Pipeline contracts handling guard logic should default to failMode: "fail-closed".');
  }

  const models = mergeModels(contract);
  const visited = new WeakSet<object>();

  for (const [containerKey, containerVal] of [
    ['$defs', contract.$defs],
    ['models', contract.models],
  ] as const) {
    if (containerVal !== undefined && !isPlainObject(containerVal)) {
      errors.push(`"${containerKey}" must be an object map.`);
    } else if (isPlainObject(containerVal)) {
      for (const [modelName, modelDef] of Object.entries(containerVal)) {
        if (!isPlainObject(modelDef)) {
          errors.push(`${containerKey}.${modelName} must be a JSON Schema object.`);
        } else {
          validateSchemaRefsAndEnums(modelDef, `${containerKey}.${modelName}`, models, errors, visited);
        }
      }
    }
  }

  if (isPlainObject(operations)) {
    for (const [opName, opDef] of Object.entries(operations)) {
      if (!isPlainObject(opDef)) {
        errors.push(`operations.${opName} must be an object.`);
        continue;
      }
      validateSchemaRefsAndEnums(opDef.inputSchema, `operations.${opName}.inputSchema`, models, errors, visited);
      validateSchemaRefsAndEnums(opDef.outputSchema, `operations.${opName}.outputSchema`, models, errors, visited);
    }
  }

  if (Array.isArray(contract.events)) {
    for (let i = 0; i < contract.events.length; i += 1) {
      const ev = contract.events[i];
      if (isPlainObject(ev) && ev.payload !== undefined) {
        if (!isPlainObject(ev.payload)) {
          errors.push(`events[${i}].payload must be a JSON Schema object.`);
        } else {
          validateSchemaRefsAndEnums(ev.payload, `events[${i}].payload`, models, errors, visited);
        }
      }
    }
  }

  if (Array.isArray(contract.errors)) {
    for (let i = 0; i < contract.errors.length; i += 1) {
      const errSpec = contract.errors[i];
      if (!isPlainObject(errSpec) || typeof errSpec.code !== 'string' || !errSpec.code.trim()) {
        errors.push(`errors[${i}] must declare a non-empty "code".`);
        continue;
      }
      if (errSpec.detailSchema !== undefined) {
        validateSchemaRefsAndEnums(errSpec.detailSchema, `errors[${i}].detailSchema`, models, errors, visited);
      }
    }
  }

  const status = typeof contract.status === 'string' ? contract.status : 'stable';
  if (status === 'stable' && !tck) {
    errors.push('Stable contracts require a companion TCK conformance suite.');
  } else if (!tck) {
    warnings.push('No companion tck.json provided.');
  }

  if (tck !== null) {
    if (!isPlainObject(tck)) {
      errors.push('TCK suite must be a JSON object.');
    } else {
      if (tck.contract !== contractId) {
        errors.push(`TCK contract "${String(tck.contract ?? '')}" does not match contract id "${contractId}".`);
      }
      if (typeof tck.version !== 'string' || tck.version !== versionStr) {
        errors.push(`TCK version "${String(tck.version ?? '')}" must match contract version "${versionStr}".`);
      }
      const checks = Array.isArray(tck.checks) ? tck.checks : [];
      if (checks.length === 0) {
        errors.push('TCK suite must contain at least one check in checks[].');
      }
      const opsCovered = new Set<string>();
      let hasUnsupportedOp = false;
      for (const c of checks) {
        if (!isPlainObject(c)) continue;
        if (typeof c.op === 'string') opsCovered.add(c.op);
        if (c.expectOk === false && c.expectErrorCode === 'UNSUPPORTED_OP') {
          hasUnsupportedOp = true;
        }
      }
      if (isPlainObject(operations)) {
        for (const [opName, opDef] of Object.entries(operations)) {
          if (isPlainObject(opDef) && opDef.required === true && !opsCovered.has(opName)) {
            errors.push(`Required operation "${opName}" has no test check in tck.json.`);
          }
        }
      }
      if (!hasUnsupportedOp) {
        errors.push('TCK suite must include an unknown-op check expecting error code "UNSUPPORTED_OP".');
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

interface ResolvedSchema {
  readonly schema: Record<string, unknown>;
  readonly refName: string | null;
  readonly isOpenEnum: boolean;
}

function resolveSchemaRef(
  raw: unknown,
  models: Record<string, Record<string, unknown>>,
): ResolvedSchema | null {
  if (!isPlainObject(raw)) return null;
  let current: Record<string, unknown> = raw;
  let lastRef: string | null = null;
  const seen = new Set<string>();

  while (typeof current.$ref === 'string') {
    const parsed = extractRefName(current.$ref);
    if (!parsed.validPrefix || seen.has(parsed.name)) break;
    const target = models[parsed.name];
    if (!target) break;
    seen.add(parsed.name);
    lastRef = parsed.name;
    current = target;
  }

  const isOpenEnum = current.kind === 'open-enum' || current.enumKind === 'open';
  return { schema: current, refName: lastRef, isOpenEnum };
}

function normalizeSchemaTypes(schema: Record<string, unknown>): Set<string> {
  const out = new Set<string>();
  if (typeof schema.type === 'string') {
    out.add(schema.type);
  } else if (Array.isArray(schema.type)) {
    for (const item of schema.type) {
      if (typeof item === 'string') out.add(item);
    }
  }
  return out;
}

function isInputTypeCompatible(oldTypes: Set<string>, newTypes: Set<string>): boolean {
  if (oldTypes.size === 0 || newTypes.size === 0) return true;
  for (const t of oldTypes) {
    if (newTypes.has(t)) continue;
    if (t === 'integer' && newTypes.has('number')) continue;
    return false;
  }
  return true;
}

function isOutputTypeCompatible(oldTypes: Set<string>, newTypes: Set<string>): boolean {
  if (oldTypes.size === 0) return true;
  if (newTypes.size === 0) return false;
  for (const t of newTypes) {
    if (oldTypes.has(t)) continue;
    if (t === 'integer' && oldTypes.has('number')) continue;
    return false;
  }
  return true;
}

function diffSchemasDeep(
  oldRaw: unknown,
  newRaw: unknown,
  path: string,
  mode: 'input' | 'output',
  oldModels: Record<string, Record<string, unknown>>,
  newModels: Record<string, Record<string, unknown>>,
  seenPairs: Set<string>,
  breaking: string[],
): void {
  const oldResolved = resolveSchemaRef(oldRaw, oldModels);
  const newResolved = resolveSchemaRef(newRaw, newModels);

  if (!oldResolved && !newResolved) return;
  if (!oldResolved && newResolved) {
    if (mode === 'input' && Array.isArray(newResolved.schema.required) && newResolved.schema.required.length > 0) {
      for (const reqField of newResolved.schema.required) {
        if (typeof reqField === 'string') {
          breaking.push(`${path}: added required input field "${reqField}"`);
        }
      }
    }
    return;
  }
  if (oldResolved && !newResolved) {
    if (mode === 'output') {
      breaking.push(`${path}: removed output schema`);
    }
    return;
  }

  const oldS = oldResolved!.schema;
  const newS = newResolved!.schema;

  if (oldResolved!.refName || newResolved!.refName) {
    const pairKey = `${mode}:${oldResolved!.refName ?? '_inline'}->${newResolved!.refName ?? '_inline'}:${path}`;
    if (seenPairs.has(pairKey)) return;
    // Also guard by ref-only pair regardless of path for recursive cyclic models
    if (oldResolved!.refName && newResolved!.refName) {
      const refPairKey = `${mode}:ref:${oldResolved!.refName}->${newResolved!.refName}`;
      if (seenPairs.has(refPairKey)) return;
      seenPairs.add(refPairKey);
    }
    seenPairs.add(pairKey);
  }

  // 1. Type compatibility
  const oldTypes = normalizeSchemaTypes(oldS);
  const newTypes = normalizeSchemaTypes(newS);
  if (mode === 'input') {
    if (!isInputTypeCompatible(oldTypes, newTypes)) {
      breaking.push(
        `${path}: input type narrowed/changed ([${[...oldTypes].join(', ')}] -> [${[...newTypes].join(', ')}])`,
      );
    }
  } else {
    if (!isOutputTypeCompatible(oldTypes, newTypes)) {
      breaking.push(
        `${path}: output type widened/changed ([${[...oldTypes].join(', ')}] -> [${[...newTypes].join(', ')}])`,
      );
    }
  }

  // 2. Enum compatibility
  const oldEnum = Array.isArray(oldS.enum) ? oldS.enum.map((v) => JSON.stringify(v)) : null;
  const newEnum = Array.isArray(newS.enum) ? newS.enum.map((v) => JSON.stringify(v)) : null;
  if (oldEnum && newEnum) {
    const oldSet = new Set(oldEnum);
    const newSet = new Set(newEnum);
    if (mode === 'input') {
      for (const v of oldSet) {
        if (!newSet.has(v)) {
          breaking.push(`${path}: removed input enum value ${v}`);
        }
      }
    } else if (!oldResolved!.isOpenEnum) {
      for (const v of newSet) {
        if (!oldSet.has(v)) {
          breaking.push(`${path}: added unexpected output enum value ${v}`);
        }
      }
    }
  } else if (oldEnum && !newEnum && mode === 'output') {
    breaking.push(`${path}: removed enum constraint on output`);
  } else if (!oldEnum && newEnum && mode === 'input') {
    breaking.push(`${path}: added restrictive enum constraint on input`);
  }

  // 3. Required fields
  const oldReq = new Set<string>(
    Array.isArray(oldS.required) ? oldS.required.filter((x): x is string => typeof x === 'string') : [],
  );
  const newReq = new Set<string>(
    Array.isArray(newS.required) ? newS.required.filter((x): x is string => typeof x === 'string') : [],
  );
  if (mode === 'input') {
    for (const f of newReq) {
      if (!oldReq.has(f)) {
        breaking.push(`${path}: added required input field "${f}"`);
      }
    }
  } else {
    for (const f of oldReq) {
      if (!newReq.has(f)) {
        breaking.push(`${path}: removed required output field "${f}"`);
      }
    }
  }

  // 4. additionalProperties tightening / schema diff
  if (mode === 'input' && oldS.additionalProperties !== false && newS.additionalProperties === false) {
    breaking.push(`${path}: additionalProperties tightened to false on input`);
  }
  if (isPlainObject(oldS.additionalProperties) && isPlainObject(newS.additionalProperties)) {
    diffSchemasDeep(
      oldS.additionalProperties,
      newS.additionalProperties,
      `${path}.additionalProperties`,
      mode,
      oldModels,
      newModels,
      seenPairs,
      breaking,
    );
  }

  // 5. Properties recursion
  const oldProps = isPlainObject(oldS.properties) ? oldS.properties : {};
  const newProps = isPlainObject(newS.properties) ? newS.properties : {};
  for (const [propName, oldPropSchema] of Object.entries(oldProps)) {
    if (Object.prototype.hasOwnProperty.call(newProps, propName)) {
      diffSchemasDeep(
        oldPropSchema,
        newProps[propName],
        `${path}.properties.${propName}`,
        mode,
        oldModels,
        newModels,
        seenPairs,
        breaking,
      );
    } else if (mode === 'input' && newS.additionalProperties === false) {
      breaking.push(`${path}.properties.${propName}: removed input property while additionalProperties is false`);
    }
  }

  // 6. Array items recursion
  if (oldS.items !== undefined && newS.items !== undefined) {
    diffSchemasDeep(oldS.items, newS.items, `${path}.items`, mode, oldModels, newModels, seenPairs, breaking);
  }

  // 7. Union branches (oneOf / anyOf)
  for (const unionKey of ['oneOf', 'anyOf'] as const) {
    const oldBranches = Array.isArray(oldS[unionKey]) ? oldS[unionKey] : null;
    const newBranches = Array.isArray(newS[unionKey]) ? newS[unionKey] : null;
    if (!oldBranches || !newBranches) continue;

    if (mode === 'input') {
      for (let i = 0; i < oldBranches.length; i += 1) {
        const matched = newBranches.some((nb) => {
          const probe: string[] = [];
          diffSchemasDeep(oldBranches[i], nb, `${path}.${unionKey}[${i}]`, mode, oldModels, newModels, new Set(seenPairs), probe);
          return probe.length === 0;
        });
        if (!matched) {
          breaking.push(`${path}.${unionKey}[${i}]: input union variant removed or narrowed`);
        }
      }
    } else {
      for (let i = 0; i < newBranches.length; i += 1) {
        const matched = oldBranches.some((ob) => {
          const probe: string[] = [];
          diffSchemasDeep(ob, newBranches[i], `${path}.${unionKey}[${i}]`, mode, oldModels, newModels, new Set(seenPairs), probe);
          return probe.length === 0;
        });
        if (!matched) {
          breaking.push(`${path}.${unionKey}[${i}]: output union variant added or widened`);
        }
      }
    }
  }
}

export function checkBreakingChangesDeep(
  oldC: Record<string, unknown>,
  newC: Record<string, unknown>,
): string[] {
  const breaking: string[] = [];

  if (oldC.cardinality !== newC.cardinality) {
    breaking.push(`Cardinality changed (${String(oldC.cardinality)} -> ${String(newC.cardinality)})`);
  }
  if (oldC.failMode === 'fail-closed' && newC.failMode === 'fail-open') {
    breaking.push('Security weakening: failMode changed from fail-closed to fail-open');
  }

  const oldFeatures = isPlainObject(oldC.features) ? oldC.features : {};
  const newFeatures = isPlainObject(newC.features) ? newC.features : {};
  const oldReqFeat = new Set<string>(
    Array.isArray(oldFeatures.required) ? oldFeatures.required.filter((x): x is string => typeof x === 'string') : [],
  );
  const newReqFeat = new Set<string>(
    Array.isArray(newFeatures.required) ? newFeatures.required.filter((x): x is string => typeof x === 'string') : [],
  );
  for (const f of oldReqFeat) {
    if (!newReqFeat.has(f)) breaking.push(`Removed required feature "${f}"`);
  }
  for (const f of newReqFeat) {
    if (!oldReqFeat.has(f)) breaking.push(`Added required feature "${f}" on same major`);
  }

  const oldModels = mergeModels(oldC);
  const newModels = mergeModels(newC);
  const seenPairs = new Set<string>();

  const oldOps = isPlainObject(oldC.operations) ? oldC.operations : {};
  const newOps = isPlainObject(newC.operations) ? newC.operations : {};

  for (const [opName, oldOpRaw] of Object.entries(oldOps)) {
    const newOpRaw = newOps[opName];
    if (!isPlainObject(newOpRaw)) {
      breaking.push(`Removed operation "${opName}"`);
      continue;
    }
    const oldOp = isPlainObject(oldOpRaw) ? oldOpRaw : {};
    if (!oldOp.required && newOpRaw.required) {
      breaking.push(`Operation "${opName}" changed from optional to required`);
    }
    diffSchemasDeep(
      oldOp.inputSchema,
      newOpRaw.inputSchema,
      `operations.${opName}.inputSchema`,
      'input',
      oldModels,
      newModels,
      seenPairs,
      breaking,
    );
    diffSchemasDeep(
      oldOp.outputSchema,
      newOpRaw.outputSchema,
      `operations.${opName}.outputSchema`,
      'output',
      oldModels,
      newModels,
      seenPairs,
      breaking,
    );
  }

  for (const [opName, newOpRaw] of Object.entries(newOps)) {
    if (!Object.prototype.hasOwnProperty.call(oldOps, opName) && isPlainObject(newOpRaw) && newOpRaw.required) {
      breaking.push(`Added required operation "${opName}" on same major`);
    }
  }

  const oldEvents = new Map<string, Record<string, unknown>>();
  if (Array.isArray(oldC.events)) {
    for (const ev of oldC.events) {
      if (isPlainObject(ev) && typeof ev.type === 'string') {
        oldEvents.set(ev.type, ev);
      }
    }
  }
  const newEvents = new Map<string, Record<string, unknown>>();
  if (Array.isArray(newC.events)) {
    for (const ev of newC.events) {
      if (isPlainObject(ev) && typeof ev.type === 'string') {
        newEvents.set(ev.type, ev);
      }
    }
  }

  for (const [evType, oldEv] of oldEvents.entries()) {
    const newEv = newEvents.get(evType);
    if (!newEv) {
      breaking.push(`Removed event "${evType}"`);
      continue;
    }
    if (oldEv.payload !== undefined) {
      diffSchemasDeep(
        oldEv.payload,
        newEv.payload,
        `events.${evType}.payload`,
        'output',
        oldModels,
        newModels,
        seenPairs,
        breaking,
      );
    }
  }

  return breaking;
}

export function selectLatestFloatingVersion(
  revisions: readonly { readonly version: string; readonly status?: string }[],
): string | null {
  const active = revisions.filter((r) => {
    if (r.status === 'yanked' || r.status === 'archived') return false;
    return parseSemver(r.version) !== null;
  });
  if (active.length === 0) return null;

  const stable = active.filter((r) => {
    const sv = parseSemver(r.version);
    return sv !== null && sv.prerelease.length === 0;
  });

  const candidates = stable.length > 0 ? stable : active;
  const sorted = [...candidates].sort((a, b) => compareSemver(b.version, a.version));
  return sorted[0]?.version ?? null;
}
