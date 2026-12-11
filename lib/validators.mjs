// Comprehensive Contract & Framework Validation Engine for Harness SPI.
// Validates contracts (+ companion TCK), provider descriptors, plugin capabilities.json,
// wire/event envelopes, user/workspace bindings, and whole plugin repositories —
// always resolving referenced contracts directly from their authoritative local or remote Contract URI.
import fs from 'node:fs';
import path from 'node:path';
import { checkDescriptorHealth, listProviders } from './container.mjs';
import { lintContract } from './contracts-lifecycle.mjs';
import {
  SUPPORTED_SPI_VERSIONS,
  checkDescriptorPermissions,
  isValidContractId,
  isValidProviderId,
  readJsonSafe,
  spiBindingsPath,
} from './paths.mjs';
import {
  channelToDefaultVersion,
  contractVersionMatchesChannel,
  isValidSemver,
  isValidSemverRange,
} from './semver.mjs';
import { runTckVerification } from './tck.mjs';
import { fetchContractFromUri, fetchTckFromUri, resolveContractUri } from './uri-resolver.mjs';

const VALID_TRANSPORTS = ['static', 'state', 'exec', 'ipc', 'hybrid'];
const VALID_IPC_PROTOCOLS = ['unix', 'pipe', 'http', 'https', 'mcp-bridge'];
const VALID_CARDINALITIES = ['singleton', 'collection', 'pipeline'];
const VALID_FAIL_MODES = ['fail-open', 'fail-closed'];
const VALID_ERROR_CODES = [
  'INVALID_REQUEST',
  'INVALID_PARAMS',
  'UNSUPPORTED_OP',
  'TIMEOUT',
  'UNAVAILABLE',
  'PERMISSION_DENIED',
  'SCHEMA_MISMATCH',
  'INTERNAL',
];
const VALID_JSON_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];

function checkValueMatchesSchemaType(value, schemaType) {
  if (!schemaType) return true;
  const allowed = Array.isArray(schemaType) ? schemaType : [schemaType];
  return allowed.some((t) => {
    if (t === 'null') return value === null;
    if (t === 'array') return Array.isArray(value);
    if (t === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
    if (t === 'integer') return typeof value === 'number' && Number.isInteger(value);
    return typeof value === t;
  });
}

function validateMiniSchemaObject(schema, label, errors) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    errors.push(`${label} must be a JSON Schema object.`);
    return;
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    for (const t of types) {
      if (!VALID_JSON_TYPES.includes(t)) errors.push(`${label} has invalid JSON Schema type "${t}".`);
    }
  }
  if (schema.required !== undefined && !Array.isArray(schema.required)) {
    errors.push(`${label}.required must be an array of property names.`);
  }
  if (schema.properties !== undefined && (typeof schema.properties !== 'object' || Array.isArray(schema.properties))) {
    errors.push(`${label}.properties must be an object.`);
  }
}

function validatePayloadAgainstSchema(payload, schema, label, errors) {
  if (!schema || typeof schema !== 'object') return;
  if (schema.type && !checkValueMatchesSchemaType(payload, schema.type)) {
    errors.push(`${label} failed schema type check (expected ${JSON.stringify(schema.type)}).`);
    return;
  }
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    for (const req of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(payload, req) || payload[req] === undefined) {
        errors.push(`${label} missing required property "${req}".`);
      }
    }
    for (const [k, propSchema] of Object.entries(schema.properties || {})) {
      if (!Object.prototype.hasOwnProperty.call(payload, k) || payload[k] === undefined) continue;
      if (propSchema?.type && !checkValueMatchesSchemaType(payload[k], propSchema.type)) {
        errors.push(`${label}.${k} has wrong type (expected ${JSON.stringify(propSchema.type)}).`);
      }
      if (Array.isArray(propSchema?.enum) && !propSchema.enum.includes(payload[k])) {
        errors.push(`${label}.${k} must be one of [${propSchema.enum.join(', ')}] (got ${JSON.stringify(payload[k])}).`);
      }
    }
  }
}

// 1. Deep Contract (+ companion TCK) Validation from any local path, file:// URI, https:// URI, or contract ID.
export async function validateContractArtifact(target, { version = null, env = process.env, cwd = process.cwd() } = {}) {
  const resolution = resolveContractUri(target, { version, env, cwd });
  if (!resolution.ok) {
    return { ok: false, target, errors: [resolution.error], warnings: [], checks: [] };
  }

  const fetched = await fetchContractFromUri(target, { version, env, cwd });
  if (!fetched.ok) {
    return {
      ok: false,
      target,
      resolvedUri: fetched.resolvedUri || resolution.resolvedContractUri,
      locationKind: resolution.locationKind,
      errors: [fetched.error],
      warnings: [],
      checks: [],
    };
  }

  const contract = fetched.contract;
  const tckRes = await fetchTckFromUri(target, { version: version || contract?.version || null, env, cwd });
  const tck = tckRes.ok ? tckRes.suite : null;

  const baseLint = lintContract({ contract, tck });
  const errors = [...baseLint.errors];
  const warnings = [...baseLint.warnings];
  const checks = [];

  // Canonical URI field check (if present on contract)
  if (contract.uri !== undefined) {
    const uStr = String(contract.uri);
    const validScheme =
      uStr.startsWith('https://') ||
      uStr.startsWith('file://') ||
      uStr.startsWith('spi://') ||
      /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\//.test(uStr);
    if (!validScheme) errors.push(`Contract "uri" must use https://, file://, spi://, or loopback http:// (got "${uStr}").`);
  }

  // spiVersion check
  if (contract.spiVersion && !SUPPORTED_SPI_VERSIONS.includes(String(contract.spiVersion))) {
    errors.push(`Unsupported spiVersion "${contract.spiVersion}" (supported: ${SUPPORTED_SPI_VERSIONS.join(', ')}).`);
  }

  // Deep operations + features cross-check
  const reqFeatures = new Set(Array.isArray(contract.features?.required) ? contract.features.required : []);
  const optFeatures = new Set(Array.isArray(contract.features?.optional) ? contract.features.optional : []);
  const allFeatures = new Set([...reqFeatures, ...optFeatures]);

  for (const [opName, opDef] of Object.entries(contract.operations || {})) {
    if (!opDef || typeof opDef !== 'object') {
      errors.push(`Operation "${opName}" definition must be an object.`);
      continue;
    }
    if (opDef.inputSchema) validateMiniSchemaObject(opDef.inputSchema, `operations.${opName}.inputSchema`, errors);
    if (opDef.outputSchema) validateMiniSchemaObject(opDef.outputSchema, `operations.${opName}.outputSchema`, errors);
    if (opDef.feature && !allFeatures.has(opDef.feature)) {
      errors.push(`Operation "${opName}" references undeclared feature "${opDef.feature}" (add to features.required or features.optional).`);
    }
  }

  // Events schema validation
  for (const [idx, ev] of (Array.isArray(contract.events) ? contract.events : []).entries()) {
    if (!ev || typeof ev.type !== 'string' || !/^[a-z][a-z0-9._-]+$/.test(ev.type)) {
      errors.push(`events[${idx}].type "${ev?.type}" must be a lowercase dotted identifier (e.g. "instruction.changed").`);
    }
    if (!ev?.summary) warnings.push(`events[${idx}] ("${ev?.type}") should include a descriptive summary.`);
  }

  // Companion TCK deep assertion validation
  if (tck) {
    for (const [idx, chk] of (Array.isArray(tck.checks) ? tck.checks : []).entries()) {
      if (!chk.id || !chk.op) errors.push(`tck.checks[${idx}] must declare both "id" and "op".`);
      if (chk.whenFeature && !allFeatures.has(chk.whenFeature)) {
        warnings.push(`tck.checks[${idx}] ("${chk.id}") references feature "${chk.whenFeature}" not listed in contract.features.`);
      }
      if (chk.expectOk && chk.op && !contract.operations?.[chk.op]) {
        errors.push(`tck.checks[${idx}] ("${chk.id}") targets operation "${chk.op}" not defined in contract.operations.`);
      }
      for (const a of chk.assertions || []) {
        if (!a.path) errors.push(`tck.checks[${idx}] ("${chk.id}") assertion missing "path".`);
        if (a.type && !VALID_JSON_TYPES.includes(a.type)) {
          errors.push(`tck.checks[${idx}] ("${chk.id}") assertion has invalid type "${a.type}".`);
        }
      }
    }
  }

  checks.push(
    { id: 'uri-resolved', passed: true, detail: `${fetched.meta.resolvedUri} (${fetched.meta.locationKind})` },
    { id: 'channel-and-semver', passed: !errors.some((e) => e.includes('SemVer') || e.includes('contract id') || e.includes('epoch')), detail: `${contract.id} v${contract.version}` },
    { id: 'operations-schemas', passed: !errors.some((e) => e.startsWith('operations.')), detail: `${Object.keys(contract.operations || {}).length} operation(s)` },
    { id: 'tck-companion', passed: Boolean(tck) && !errors.some((e) => e.startsWith('TCK') || e.startsWith('tck.')), detail: tck ? `${(tck.checks || []).length} check(s) (${tckRes.meta?.resolvedUri})` : 'missing companion tck.json' },
  );

  return {
    ok: errors.length === 0,
    contractId: contract.id || null,
    version: contract.version || null,
    resolvedUri: fetched.meta.resolvedUri,
    tckResolvedUri: tckRes.ok ? tckRes.meta?.resolvedUri || null : null,
    locationKind: fetched.meta.locationKind,
    sha256: fetched.meta.sha256 || null,
    checks,
    errors,
    warnings,
  };
}

// 2. Provider Descriptor Validation (schema + security perms + health + authoritative URI-resolved contract check).
export async function validateProviderDescriptor(
  targetOrObj,
  { checkContract = true, env = process.env, cwd = process.cwd() } = {},
) {
  let file = null;
  let desc = targetOrObj;
  if (typeof targetOrObj === 'string') {
    file = path.resolve(cwd, targetOrObj);
    desc = readJsonSafe(file, null);
    if (!desc) {
      return { ok: false, file, errors: [`Unreadable provider descriptor JSON: ${file}`], warnings: [] };
    }
  }
  if (!desc || typeof desc !== 'object' || Array.isArray(desc)) {
    return { ok: false, file, errors: ['Provider descriptor must be a JSON object.'], warnings: [] };
  }

  const errors = [];
  const warnings = [];

  if (!SUPPORTED_SPI_VERSIONS.includes(String(desc.spiVersion || ''))) {
    errors.push(`Invalid or missing spiVersion "${desc.spiVersion}" (expected one of: ${SUPPORTED_SPI_VERSIONS.join(', ')}).`);
  }
  if (!isValidContractId(desc.contract)) {
    errors.push(`Invalid contract channel ID "${desc.contract}".`);
  }
  if (!isValidProviderId(desc.id)) {
    errors.push(`Invalid provider id "${desc.id}".`);
  }
  const effectiveVersion = desc.contractVersion ? String(desc.contractVersion).trim() : channelToDefaultVersion(desc.contract);
  if (desc.contractVersion !== undefined) {
    if (!isValidSemver(desc.contractVersion)) {
      errors.push(`Invalid SemVer contractVersion "${desc.contractVersion}".`);
    } else if (isValidContractId(desc.contract) && !contractVersionMatchesChannel(desc.contract, desc.contractVersion)) {
      errors.push(`contractVersion "${desc.contractVersion}" does not match compatibility-epoch channel "${desc.contract}".`);
    }
  } else {
    warnings.push(`Descriptor omits "contractVersion"; legacy v0.1 default "${effectiveVersion}" assumed. Add "contractVersion" for v0.2+.`);
  }

  if (!VALID_TRANSPORTS.includes(desc.transport)) {
    errors.push(`Invalid transport "${desc.transport}" (valid: ${VALID_TRANSPORTS.join(', ')}).`);
  }
  if (desc.transport === 'exec' && !desc.exec?.command) errors.push('transport="exec" requires exec.command.');
  if (desc.transport === 'state' && !desc.state) errors.push('transport="state" requires state configuration object.');
  if (desc.transport === 'static' && !desc.static) errors.push('transport="static" requires static configuration object.');
  if (desc.transport === 'hybrid' && (!desc.transports || Object.keys(desc.transports).length === 0)) {
    errors.push('transport="hybrid" requires transports{} with at least one transport.');
  }

  // IPC loopback security validation
  const ipcCfg = desc.transport === 'ipc' ? desc.ipc : desc.transports?.ipc;
  if (ipcCfg) {
    if (!VALID_IPC_PROTOCOLS.includes(ipcCfg.protocol)) {
      errors.push(`Invalid ipc.protocol "${ipcCfg.protocol}" (valid: ${VALID_IPC_PROTOCOLS.join(', ')}).`);
    }
    if (ipcCfg.protocol === 'http' && ipcCfg.endpoint) {
      try {
        const u = new URL(ipcCfg.endpoint);
        if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname)) {
          errors.push(`Plaintext HTTP IPC endpoint must be loopback-only (got "${u.hostname}").`);
        }
      } catch {
        errors.push(`Invalid IPC endpoint URL "${ipcCfg.endpoint}".`);
      }
    }
  }

  // Permissions & Health checks when backed by a file
  let permissions = null;
  if (file) {
    permissions = checkDescriptorPermissions(file);
    if (!permissions.ok && ['exec', 'ipc', 'hybrid'].includes(desc.transport)) {
      errors.push(permissions.reason);
    }
  }
  const health = checkDescriptorHealth(desc, env);
  if (!health.ok) warnings.push(`Health check warning (${health.status}): ${health.reason}`);

  // Authoritative URI-resolved contract cross-check
  let resolvedContractUri = null;
  if (checkContract && isValidContractId(desc.contract)) {
    const targetRef = desc.contractUri || desc.contract;
    const cRes = await fetchContractFromUri(targetRef, {
      version: desc.contractVersion || null,
      env,
      cwd,
    });
    if (!cRes.ok) {
      errors.push(`Failed to resolve contract "${targetRef}" from its URI: ${cRes.error}`);
    } else {
      resolvedContractUri = cRes.meta.resolvedUri;
      const c = cRes.contract;
      const advertised = new Set(Array.isArray(desc.features) ? desc.features : []);
      for (const req of c.features?.required || []) {
        if (!advertised.has(req)) {
          errors.push(`Missing required feature "${req}" defined by ${c.id} (${resolvedContractUri}).`);
        }
      }
      if (Array.isArray(c.supportedTransports) && !c.supportedTransports.includes(desc.transport)) {
        errors.push(`Transport "${desc.transport}" is not allowed by ${c.id} (allowed: ${c.supportedTransports.join(', ')}).`);
      }
      if (desc.transport === 'hybrid' && desc.transports) {
        for (const subT of Object.keys(desc.transports)) {
          if (Array.isArray(c.supportedTransports) && !c.supportedTransports.includes(subT)) {
            errors.push(`Hybrid sub-transport "${subT}" is not allowed by ${c.id}.`);
          }
        }
      }
      if (desc.opRouting && typeof desc.opRouting === 'object') {
        for (const opName of Object.keys(desc.opRouting)) {
          if (c.operations && !c.operations[opName]) {
            warnings.push(`opRouting declares "${opName}" which is not in ${c.id} operations (custom extension op?).`);
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    file,
    id: desc.id || null,
    contract: desc.contract || null,
    contractVersion: effectiveVersion,
    resolvedContractUri,
    permissions,
    health,
    errors,
    warnings,
  };
}

// 3. Plugin capabilities.json Validation (schema + SemVer + authoritative contract URI resolution for every provides/consumes/subscribes).
export async function validateCapabilitiesManifest(
  targetOrDir,
  { checkContracts = true, env = process.env, cwd = process.cwd() } = {},
) {
  const abs = path.resolve(cwd, targetOrDir);
  const file = fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? path.join(abs, 'capabilities.json') : abs;
  const manifest = readJsonSafe(file, null);
  if (!manifest || typeof manifest !== 'object') {
    return { ok: false, file, errors: [`Unreadable capabilities manifest: ${file}`], warnings: [], resolvedContracts: [] };
  }

  const errors = [];
  const warnings = [];
  const resolvedContracts = [];

  if (!SUPPORTED_SPI_VERSIONS.includes(String(manifest.spiVersion || ''))) {
    errors.push(`Invalid or missing spiVersion "${manifest.spiVersion}".`);
  }
  if (typeof manifest.plugin !== 'string' || !manifest.plugin.trim()) errors.push('Missing non-empty "plugin" name.');
  if (!isValidSemver(manifest.version)) errors.push(`Invalid plugin SemVer "version": "${manifest.version}".`);

  const contractCache = new Map();
  const resolveAndCache = async (ref, ver = null, range = null) => {
    const key = `${ref}|${ver || ''}|${range || ''}`;
    if (contractCache.has(key)) return contractCache.get(key);
    const res = await fetchContractFromUri(ref, { version: ver, range, env, cwd });
    contractCache.set(key, res);
    if (res.ok) {
      resolvedContracts.push({ ref, contract: res.contract.id, version: res.contract.version, resolvedUri: res.meta.resolvedUri, locationKind: res.meta.locationKind });
    }
    return res;
  };

  for (const [idx, p] of (Array.isArray(manifest.provides) ? manifest.provides : []).entries()) {
    if (!isValidContractId(p?.contract)) {
      errors.push(`provides[${idx}].contract "${p?.contract}" is invalid.`);
      continue;
    }
    if (!isValidProviderId(p?.id)) errors.push(`provides[${idx}].id "${p?.id}" is invalid.`);
    if (p.contractVersion !== undefined) {
      if (!isValidSemver(p.contractVersion) || !contractVersionMatchesChannel(p.contract, p.contractVersion)) {
        errors.push(`provides[${idx}].contractVersion "${p.contractVersion}" does not match channel "${p.contract}".`);
      }
    } else {
      warnings.push(`provides[${idx}] (${p.contract}) omits "contractVersion"; add it for Harness SPI v0.2+.`);
    }
    if (checkContracts) {
      const cRes = await resolveAndCache(p.contractUri || p.contract, p.contractVersion || null, null);
      if (!cRes.ok) {
        errors.push(`provides[${idx}] contract "${p.contractUri || p.contract}" failed URI resolution: ${cRes.error}`);
      } else {
        const feats = new Set(Array.isArray(p.features) ? p.features : []);
        for (const req of cRes.contract.features?.required || []) {
          if (!feats.has(req)) errors.push(`provides[${idx}] ("${p.id}") missing required feature "${req}" of ${p.contract}.`);
        }
        for (const t of p.transports || []) {
          if (Array.isArray(cRes.contract.supportedTransports) && !cRes.contract.supportedTransports.includes(t)) {
            errors.push(`provides[${idx}] transport "${t}" not supported by ${p.contract}.`);
          }
        }
      }
    }
  }

  for (const [idx, c] of (Array.isArray(manifest.consumes) ? manifest.consumes : []).entries()) {
    if (!isValidContractId(c?.contract)) {
      errors.push(`consumes[${idx}].contract "${c?.contract}" is invalid.`);
      continue;
    }
    if (c.contractRange !== undefined && !isValidSemverRange(c.contractRange)) {
      errors.push(`consumes[${idx}].contractRange "${c.contractRange}" is not a valid SemVer range.`);
    }
    if (c.cardinality && !VALID_CARDINALITIES.includes(c.cardinality)) {
      errors.push(`consumes[${idx}].cardinality "${c.cardinality}" is invalid.`);
    }
    if (checkContracts) {
      const cRes = await resolveAndCache(c.contractUri || c.contract, null, c.contractRange || null);
      if (!cRes.ok) {
        errors.push(`consumes[${idx}] contract "${c.contractUri || c.contract}" failed URI resolution: ${cRes.error}`);
      } else {
        const known = new Set([
          ...(cRes.contract.features?.required || []),
          ...(cRes.contract.features?.optional || []),
        ]);
        for (const rf of c.requiredFeatures || []) {
          if (known.size > 0 && !known.has(rf)) {
            errors.push(`consumes[${idx}] requires unknown feature "${rf}" on ${c.contract}.`);
          }
        }
      }
    }
  }

  for (const [idx, s] of (Array.isArray(manifest.subscribes) ? manifest.subscribes : []).entries()) {
    if (!isValidContractId(s?.contract)) {
      errors.push(`subscribes[${idx}].contract "${s?.contract}" is invalid.`);
      continue;
    }
    if (checkContracts) {
      const cRes = await resolveAndCache(s.contractUri || s.contract);
      if (!cRes.ok) {
        errors.push(`subscribes[${idx}] contract "${s.contractUri || s.contract}" failed URI resolution: ${cRes.error}`);
      } else {
        const knownEvents = new Set((cRes.contract.events || []).map((e) => e.type));
        for (const ev of s.events || []) {
          if (ev !== '*' && knownEvents.size > 0 && !knownEvents.has(ev)) {
            errors.push(`subscribes[${idx}] subscribes to unknown event "${ev}" on ${s.contract}.`);
          }
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    file,
    plugin: manifest.plugin || null,
    version: manifest.version || null,
    resolvedContracts,
    errors,
    warnings,
  };
}

// 4. Wire Request / Response / Event Envelope Validator (+ optional URI-resolved contract schema validation).
export async function validateWireOrEventEnvelope(
  targetOrObj,
  { kind = 'auto', contract = null, op = null, env = process.env, cwd = process.cwd() } = {},
) {
  let obj = targetOrObj;
  let file = null;
  if (typeof targetOrObj === 'string') {
    file = path.resolve(cwd, targetOrObj);
    obj = readJsonSafe(file, null);
    if (!obj) return { ok: false, file, errors: [`Unreadable envelope JSON: ${file}`], warnings: [] };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, file, errors: ['Envelope must be a JSON object.'], warnings: [] };
  }

  const detectedKind =
    kind !== 'auto'
      ? kind
      : typeof obj.ok === 'boolean'
        ? 'response'
        : typeof obj.type === 'string' && typeof obj.source === 'string'
          ? 'event'
          : 'request';

  const errors = [];
  const warnings = [];

  if (!SUPPORTED_SPI_VERSIONS.includes(String(obj.spi || ''))) {
    errors.push(`Envelope missing valid "spi" version (expected ${SUPPORTED_SPI_VERSIONS.join(' or ')}).`);
  }
  if (typeof obj.id !== 'string' || !obj.id.trim()) errors.push('Envelope missing non-empty string "id".');

  const contractRef = contract || obj.contract || null;
  let resolvedContractUri = null;

  if (detectedKind === 'request') {
    if (!isValidContractId(obj.contract)) errors.push(`Request envelope invalid "contract": "${obj.contract}".`);
    if (obj.contractVersion !== undefined) {
      if (!isValidSemver(obj.contractVersion) || (isValidContractId(obj.contract) && !contractVersionMatchesChannel(obj.contract, obj.contractVersion))) {
        errors.push(`Request envelope contractVersion "${obj.contractVersion}" does not match "${obj.contract}".`);
      }
    }
    if (typeof obj.op !== 'string' || !obj.op.trim()) errors.push('Request envelope missing non-empty string "op".');
    if (contractRef) {
      const cRes = await fetchContractFromUri(contractRef, { version: obj.contractVersion || null, env, cwd });
      if (!cRes.ok) {
        errors.push(`Could not resolve contract "${contractRef}": ${cRes.error}`);
      } else {
        resolvedContractUri = cRes.meta.resolvedUri;
        const opDef = cRes.contract.operations?.[obj.op];
        if (!opDef) {
          errors.push(`Operation "${obj.op}" is not defined in ${cRes.contract.id}.`);
        } else if (opDef.inputSchema) {
          validatePayloadAgainstSchema(obj.params || {}, opDef.inputSchema, `params(${obj.op})`, errors);
        }
      }
    }
  } else if (detectedKind === 'response') {
    if (typeof obj.ok !== 'boolean') errors.push('Response envelope missing boolean "ok".');
    if (typeof obj.provider !== 'string' || !obj.provider.trim()) errors.push('Response envelope missing string "provider".');
    if (obj.ok === false) {
      if (!obj.error || typeof obj.error !== 'object') errors.push('Error response missing "error" object.');
      else {
        if (!VALID_ERROR_CODES.includes(obj.error.code)) {
          errors.push(`Invalid response error.code "${obj.error.code}" (valid: ${VALID_ERROR_CODES.join(', ')}).`);
        }
        if (typeof obj.error.message !== 'string') errors.push('Error response missing string error.message.');
      }
    } else if (contractRef && op) {
      const cRes = await fetchContractFromUri(contractRef, { env, cwd });
      if (!cRes.ok) errors.push(`Could not resolve contract "${contractRef}": ${cRes.error}`);
      else {
        resolvedContractUri = cRes.meta.resolvedUri;
        const opDef = cRes.contract.operations?.[op];
        if (!opDef) errors.push(`Operation "${op}" is not defined in ${cRes.contract.id}.`);
        else if (opDef.outputSchema) validatePayloadAgainstSchema(obj.result, opDef.outputSchema, `result(${op})`, errors);
      }
    }
  } else if (detectedKind === 'event') {
    if (!isValidContractId(obj.contract)) errors.push(`Event envelope invalid "contract": "${obj.contract}".`);
    if (typeof obj.type !== 'string' || !obj.type.trim()) errors.push('Event envelope missing "type".');
    if (typeof obj.source !== 'string' || !obj.source.trim()) errors.push('Event envelope missing "source".');
    if (typeof obj.time !== 'string' || Number.isNaN(Date.parse(obj.time))) errors.push('Event envelope missing valid ISO-8601 "time".');
    if (contractRef) {
      const cRes = await fetchContractFromUri(contractRef, { version: obj.contractVersion || null, env, cwd });
      if (!cRes.ok) errors.push(`Could not resolve contract "${contractRef}": ${cRes.error}`);
      else {
        resolvedContractUri = cRes.meta.resolvedUri;
        const known = new Set((cRes.contract.events || []).map((e) => e.type));
        if (known.size > 0 && !known.has(obj.type)) {
          errors.push(`Event type "${obj.type}" is not declared by ${cRes.contract.id} (declared: ${[...known].join(', ')}).`);
        }
      }
    }
  } else {
    errors.push(`Unknown envelope kind "${detectedKind}" (valid: request, response, event).`);
  }

  return {
    ok: errors.length === 0,
    file,
    kind: detectedKind,
    resolvedContractUri,
    errors,
    warnings,
  };
}

// 5. User (~/.config/harness-spi/bindings.json) or Workspace (.harness-spi.json) Bindings Validator.
export function validateBindingsFile(targetFile = null, { scope = 'auto', workspaceRoot = process.cwd(), env = process.env } = {}) {
  let file;
  let detectedScope = scope;
  if (targetFile) {
    file = path.resolve(workspaceRoot, targetFile);
    if (detectedScope === 'auto') {
      detectedScope = path.basename(file) === '.harness-spi.json' ? 'workspace' : 'user';
    }
  } else if (scope === 'workspace') {
    file = path.join(path.resolve(workspaceRoot), '.harness-spi.json');
  } else {
    file = spiBindingsPath(env);
    detectedScope = 'user';
  }

  const data = readJsonSafe(file, null);
  if (!data || typeof data !== 'object') {
    return { ok: false, scope: detectedScope, file, errors: [`Bindings file missing or unreadable: ${file}`], warnings: [] };
  }

  const errors = [];
  const warnings = [];
  if (!SUPPORTED_SPI_VERSIONS.includes(String(data.spiVersion || ''))) {
    errors.push(`Invalid or missing spiVersion "${data.spiVersion}".`);
  }

  const checkProviderRef = (val, label) => {
    if (val === 'builtin' || val === 'disabled' || val === 'auto') return;
    if (!isValidProviderId(val)) errors.push(`${label} has invalid provider ID "${val}".`);
  };

  if (detectedScope === 'workspace') {
    const allowedTop = new Set(['spiVersion', 'bindings', 'recommendedProviders']);
    for (const k of Object.keys(data)) {
      if (!allowedTop.has(k)) {
        errors.push(`Workspace .harness-spi.json rejects unknown top-level key "${k}" (untrusted-repo ID-only security rule).`);
      }
    }
    const allowedBindingKeys = new Set(['preferred', 'provider', 'contractRange', 'order', 'disabled', 'require', 'allowFallback']);
    for (const [cid, b] of Object.entries(data.bindings || {})) {
      if (!isValidContractId(cid)) errors.push(`Invalid contract channel ID "${cid}" in bindings.`);
      if (!b || typeof b !== 'object' || Array.isArray(b)) {
        errors.push(`bindings["${cid}"] must be an object.`);
        continue;
      }
      for (const k of Object.keys(b)) {
        if (!allowedBindingKeys.has(k)) {
          errors.push(`bindings["${cid}"] rejects disallowed key "${k}" (no executable commands/paths allowed in workspace bindings).`);
        }
      }
      if (b.provider) checkProviderRef(b.provider, `bindings["${cid}"].provider`);
      for (const id of b.preferred || []) checkProviderRef(id, `bindings["${cid}"].preferred`);
      for (const id of b.order || []) checkProviderRef(id, `bindings["${cid}"].order`);
      for (const id of b.disabled || []) checkProviderRef(id, `bindings["${cid}"].disabled`);
      if (b.contractRange !== undefined && !isValidSemverRange(b.contractRange)) {
        errors.push(`bindings["${cid}"].contractRange "${b.contractRange}" is not a valid SemVer range.`);
      }
    }
  } else {
    if (!data.contracts || typeof data.contracts !== 'object') {
      errors.push('User bindings.json missing "contracts" object.');
    }
    for (const [cid, b] of Object.entries(data.contracts || {})) {
      if (!isValidContractId(cid)) errors.push(`Invalid contract channel ID "${cid}" in user bindings.`);
      if (!b || typeof b !== 'object') continue;
      if (b.mode && !VALID_CARDINALITIES.includes(b.mode)) errors.push(`contracts["${cid}"].mode "${b.mode}" is invalid.`);
      if (b.failMode && !VALID_FAIL_MODES.includes(b.failMode)) errors.push(`contracts["${cid}"].failMode "${b.failMode}" is invalid.`);
      if (b.provider) checkProviderRef(b.provider, `contracts["${cid}"].provider`);
      for (const id of b.order || []) checkProviderRef(id, `contracts["${cid}"].order`);
      for (const id of b.disabled || []) checkProviderRef(id, `contracts["${cid}"].disabled`);
      if (b.contractRange !== undefined && !isValidSemverRange(b.contractRange)) {
        errors.push(`contracts["${cid}"].contractRange "${b.contractRange}" is not a valid SemVer range.`);
      }
    }
  }

  return { ok: errors.length === 0, scope: detectedScope, file, errors, warnings };
}

// 6. Comprehensive Whole-Plugin Repository Validator (capabilities + resolved contracts + workspace bindings + registered descriptors + optional live TCK).
export async function validatePluginRepo(pluginDir, { runTck = false, env = process.env, cwd = process.cwd() } = {}) {
  const absDir = path.resolve(cwd, pluginDir);
  const errors = [];
  const warnings = [];

  const capRes = await validateCapabilitiesManifest(absDir, { checkContracts: true, env, cwd: absDir });
  errors.push(...capRes.errors.map((e) => `[capabilities] ${e}`));
  warnings.push(...capRes.warnings.map((w) => `[capabilities] ${w}`));

  let workspaceBindings = null;
  const wsFile = path.join(absDir, '.harness-spi.json');
  if (fs.existsSync(wsFile)) {
    workspaceBindings = validateBindingsFile(wsFile, { scope: 'workspace', workspaceRoot: absDir, env });
    errors.push(...workspaceBindings.errors.map((e) => `[.harness-spi.json] ${e}`));
    warnings.push(...workspaceBindings.warnings.map((w) => `[.harness-spi.json] ${w}`));
  }

  const descriptorChecks = [];
  const tckResults = [];
  const capJson = readJsonSafe(path.join(absDir, 'capabilities.json'), null);
  for (const p of capJson?.provides || []) {
    if (!isValidContractId(p?.contract) || !isValidProviderId(p?.id)) continue;
    const registered = listProviders(p.contract, { env }).find((entry) => entry.id === p.id);
    if (!registered) {
      warnings.push(`Provided "${p.contract}" provider "${p.id}" is not currently registered in ~/.config/harness-spi/.`);
      continue;
    }
    const dRes = await validateProviderDescriptor(registered.file, { checkContract: true, env, cwd: absDir });
    descriptorChecks.push(dRes);
    errors.push(...dRes.errors.map((e) => `[descriptor:${p.id}] ${e}`));
    warnings.push(...dRes.warnings.map((w) => `[descriptor:${p.id}] ${w}`));

    if (runTck) {
      const tRes = await runTckVerification({
        contractId: p.contractUri || p.contract,
        contractVersion: p.contractVersion || null,
        providerId: p.id,
        env,
        workspaceRoot: absDir,
      });
      tckResults.push(tRes);
      if (!tRes.ok) errors.push(`[tck:${p.contract}/${p.id}] TCK failed (${tRes.error || `${tRes.summary?.failed} failed check(s)`}).`);
    }
  }

  return {
    ok: errors.length === 0,
    pluginDir: absDir,
    plugin: capRes.plugin,
    version: capRes.version,
    capabilities: capRes,
    workspaceBindings,
    descriptorChecks,
    tckResults,
    errors,
    warnings,
  };
}
