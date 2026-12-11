// Contract-Bound CLI Core — single deterministic JSON action layer executed by scripts/harness-spi.mts.
// All MCP tools and resources strictly execute scripts/harness-spi.mts (MCP -> CLI -> Resolved Contract URI).
import fs from 'node:fs';
import path from 'node:path';
import { createCatalogClient } from './catalog-client.mts';
import { planPluginConstruction } from './construct.mts';
import {
  diffContracts,
  fetchRegistryFeed,
  initContractScaffold,
  lintContract,
  loadContractDir,
  publishContract,
  registerFederatedDomain,
} from './contracts-lifecycle.mts';
import {
  bindContract,
  createSpiContainer,
  listProviders,
  listRegisteredContracts,
  readSpiConfig,
  readUserBindings,
  readWorkspaceBindings,
  registerProvider,
  unregisterProvider,
} from './container.mts';
import { createSpiEvent, dispatchContractEvent, listSubscriptions } from './events.mts';
import {
  SPI_VERSION,
  checkDescriptorPermissions,
  resolveSpiHome,
  spiCacheDir,
  spiConfigPath,
  spiRunDir,
  writeJsonAtomic,
} from './paths.mts';
import {
  compareSemver,
  contractVersionMatchesChannel,
  isValidSemver,
  isValidSemverRange,
  parseContractRef,
  resolveProviderContractVersion,
  satisfiesSemver,
  semverEpoch,
} from './semver.mts';
import { runTckVerification } from './tck.mts';
import type { Cardinality, CatalogMode, ContractSpecification, FailMode, ProviderDescriptor, TckSuite } from './types.mts';
import { fetchContractFromUri, installLocalContract, resolveContractUri } from './uri-resolver.mts';
import {
  validateBindingsFile,
  validateCapabilitiesManifest,
  validateContractArtifact,
  validatePluginRepo,
  validateProviderDescriptor,
  validateWireOrEventEnvelope,
} from './validators.mts';

export type CliActionArgs = Record<string, any>;

function canonicalizeForDiff(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForDiff);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      out[k] = canonicalizeForDiff((value as Record<string, unknown>)[k]);
    }
    return out;
  }
  return value;
}

function canonicalString(value: unknown): string {
  return JSON.stringify(canonicalizeForDiff(value));
}

function diffOutputValues(
  baseline: unknown,
  candidate: unknown,
): { readonly identical: boolean; readonly added: string[]; readonly removed: string[]; readonly changed: string[]; readonly matching: string[] } {
  const identical = canonicalString(baseline) === canonicalString(candidate);
  if (
    !baseline ||
    !candidate ||
    typeof baseline !== 'object' ||
    typeof candidate !== 'object' ||
    Array.isArray(baseline) ||
    Array.isArray(candidate)
  ) {
    return { identical, added: [], removed: [], changed: identical ? [] : ['$'], matching: identical ? ['$'] : [] };
  }
  const bRec = baseline as Record<string, unknown>;
  const cRec = candidate as Record<string, unknown>;
  const allKeys = [...new Set([...Object.keys(bRec), ...Object.keys(cRec)])].sort();
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  const matching: string[] = [];
  for (const k of allKeys) {
    const inB = Object.prototype.hasOwnProperty.call(bRec, k);
    const inC = Object.prototype.hasOwnProperty.call(cRec, k);
    if (!inB && inC) added.push(k);
    else if (inB && !inC) removed.push(k);
    else if (canonicalString(bRec[k]) === canonicalString(cRec[k])) matching.push(k);
    else changed.push(k);
  }
  return { identical, added, removed, changed, matching };
}

export async function runCliAction(
  action: string,
  args: CliActionArgs = {},
  { env = process.env, cwd = process.cwd() }: { readonly env?: NodeJS.ProcessEnv; readonly cwd?: string } = {},
): Promise<any> {
  const workspaceRoot: string = args.workspace || args.workspaceRoot || cwd;

  switch (action) {
    case 'catalog.discover': {
      const client = createCatalogClient({ env });
      return client.discoverCatalogs();
    }

    case 'search': {
      const client = createCatalogClient({ env });
      return client.searchFramework({
        q: args.q || args.query || '',
        kind: args.kind || null,
        cardinality: args.cardinality || null,
        transport: args.transport || null,
        lang: args.lang || null,
        feature: args.feature || null,
        tag: args.tag || null,
        maxTokens: args.maxTokens ? Number(args.maxTokens) : null,
        limit: args.limit ? Number(args.limit) : 10,
      });
    }

    case 'schemas.list': {
      const client = createCatalogClient({ env });
      return client.listIndexSection('schemas');
    }

    case 'schemas.get': {
      if (!args.id) throw new Error('Missing schema id');
      const client = createCatalogClient({ env });
      return client.getSchema(args.id);
    }

    case 'patterns.list': {
      const client = createCatalogClient({ env });
      return client.listIndexSection('patterns');
    }

    case 'patterns.get': {
      if (!args.id) throw new Error('Missing pattern id');
      const client = createCatalogClient({ env });
      return client.getPattern(args.id);
    }

    case 'templates.list': {
      const client = createCatalogClient({ env });
      return client.listIndexSection('templates');
    }

    case 'templates.get': {
      if (!args.id) throw new Error('Missing template id');
      const client = createCatalogClient({ env });
      return client.getTemplate(args.id);
    }

    case 'baseObjects.list': {
      const client = createCatalogClient({ env });
      return client.listIndexSection('base-objects');
    }

    case 'baseObjects.get': {
      if (!args.id) throw new Error('Missing base object id');
      const client = createCatalogClient({ env });
      return client.getBaseObject(args.id, { lang: args.lang || null, fields: args.fields || null });
    }

    case 'contract.resolve': {
      const target = args.id || args.contract || args.uri;
      if (!target) throw new Error('Missing contract id or URI');
      return resolveContractUri(target, { version: args.version || null, range: args.range || null, env, cwd });
    }

    case 'contract.get': {
      const target = args.id || args.contract || args.uri;
      if (!target) throw new Error('Missing contract id or URI');
      const client = createCatalogClient({ env });
      return client.getContract(target, {
        version: args.version || null,
        range: args.range || null,
        fields: args.fields || null,
        cwd,
      });
    }

    case 'contract.versions': {
      const target = args.id || args.contract || args.uri;
      if (!target) throw new Error('Missing contract id or URI');
      const client = createCatalogClient({ env });
      return client.getContractVersions(target, { cwd });
    }

    case 'contract.init': {
      if (!args.contract) throw new Error('Missing contract id');
      return initContractScaffold({
        contractId: args.contract,
        version: args.version || null,
        name: args.name || null,
        cardinality: (args.cardinality || 'singleton') as Cardinality,
        failMode: (args.failMode || args.fail_mode || null) as FailMode | null,
        summary: args.summary || '',
        dir: args.dir || cwd,
      });
    }

    case 'contract.lint': {
      if (args.contractObj) {
        return lintContract({ contract: args.contractObj as ContractSpecification, tck: (args.tckObj as TckSuite) || null });
      }
      const target = args.path || args.dir || args.target;
      if (!target) throw new Error('Missing contract directory, file path, or URI');
      if (fs.existsSync(path.resolve(cwd, target))) {
        const loaded = loadContractDir(path.resolve(cwd, target));
        return lintContract(loaded);
      }
      return validateContractArtifact(target, { version: args.version || null, env, cwd });
    }

    case 'contract.validate': {
      const target = args.target || args.path || args.dir || args.contract || args.uri;
      if (!target) throw new Error('Missing contract id, path, or URI to validate');
      return validateContractArtifact(target, { version: args.version || null, env, cwd });
    }

    case 'contract.installLocal': {
      const target = args.dir || args.path;
      if (!target) throw new Error('Missing contract directory or file path');
      return installLocalContract(path.resolve(cwd, target), {
        scope: (args.scope || 'user') as 'user' | 'workspace',
        workspaceRoot,
        env,
      });
    }

    case 'contract.diff': {
      if (!args.oldPath || !args.newPath) throw new Error('Both oldPath and newPath are required');
      const loadSide = async (ref: string): Promise<ContractSpecification | null> => {
        const abs = path.resolve(cwd, ref);
        if (fs.existsSync(abs)) return loadContractDir(abs).contract;
        const res = await fetchContractFromUri(ref, { env, cwd });
        if (!res.ok || !res.contract) throw new Error(`Failed to resolve contract "${ref}": ${res.error}`);
        return res.contract;
      };
      const [oldContract, newContract] = await Promise.all([loadSide(args.oldPath), loadSide(args.newPath)]);
      return diffContracts(oldContract, newContract);
    }

    case 'contract.publish': {
      if (!args.dir && !args.path) throw new Error('Missing contract directory path');
      return publishContract({
        dir: path.resolve(cwd, args.dir || args.path),
        registryUrl: args.registry || null,
        tokenEnv: args.tokenEnv || args.token_env || 'HARNESS_SPI_TOKEN',
        env,
      });
    }

    case 'validate.descriptor': {
      const target = args.descriptorObj || args.file || args.path;
      if (!target) throw new Error('Missing provider descriptor file path or JSON');
      return validateProviderDescriptor(target, {
        checkContract: args.checkContract !== false,
        env,
        cwd,
      });
    }

    case 'validate.capabilities': {
      const target = args.path || args.dir || args.file || cwd;
      return validateCapabilitiesManifest(target, {
        checkContracts: args.checkContracts !== false,
        env,
        cwd,
      });
    }

    case 'validate.envelope': {
      const target = args.envelopeObj || args.file || args.path;
      if (!target) throw new Error('Missing envelope file path or JSON');
      return validateWireOrEventEnvelope(target, {
        kind: args.kind || 'auto',
        contract: args.contract || null,
        op: args.op || null,
        env,
        cwd,
      });
    }

    case 'validate.bindings': {
      return validateBindingsFile(args.file || args.path || null, {
        scope: args.scope || 'auto',
        workspaceRoot,
        env,
      });
    }

    case 'validate.plugin': {
      const target = args.dir || args.path || cwd;
      return validatePluginRepo(target, {
        runTck: Boolean(args.runTck || args.run_tck),
        env,
        cwd,
      });
    }

    case 'semver.check': {
      const version = String(args.version || '').trim();
      const range = args.range ? String(args.range).trim() : null;
      const channel = args.channel ? String(args.channel).trim() : null;
      const validVersion = isValidSemver(version);
      const validRange = range ? isValidSemverRange(range) : null;
      const satisfies =
        validVersion && validRange && range
          ? satisfiesSemver(version, range, { includePrerelease: Boolean(args.includePrerelease) })
          : null;
      const channelMatch = validVersion && channel ? contractVersionMatchesChannel(channel, version) : null;
      const compareTo = args.compareTo && validVersion && isValidSemver(args.compareTo) ? compareSemver(version, args.compareTo) : null;
      const parsedRef = args.ref ? parseContractRef(args.ref) : null;
      return {
        ok: validVersion && (range ? Boolean(validRange) : true),
        version,
        validVersion,
        epoch: validVersion ? semverEpoch(version) : null,
        range,
        validRange,
        satisfies,
        channel,
        channelMatch,
        compareTo: args.compareTo ? { other: args.compareTo, result: compareTo } : null,
        parsedRef,
      };
    }

    case 'federate.register': {
      if (!args.wellKnownUrl && !args.url) throw new Error('Missing wellKnownUrl');
      return registerFederatedDomain({
        wellKnownUrl: args.wellKnownUrl || args.url,
        registryUrl: args.registry || null,
        tokenEnv: args.tokenEnv || args.token_env || 'HARNESS_SPI_TOKEN',
        env,
      });
    }

    case 'feed': {
      return fetchRegistryFeed({ registryUrl: args.registry || null, env });
    }

    case 'construct.plan': {
      if (!args.contract) throw new Error('Missing contract id or URI');
      return planPluginConstruction({
        contractId: args.contract,
        version: args.version || null,
        role: args.role || 'provider',
        pluginName: args.pluginName || args.plugin_name || null,
        providerId: args.providerId || args.provider_id || null,
        lang: args.lang || 'esm',
        transport: args.transport || 'exec',
        features: Array.isArray(args.features) ? args.features : null,
        env,
        cwd,
      });
    }

    case 'providers.list': {
      const providers = listProviders(args.contract || null, { env });
      const contracts = listRegisteredContracts({ env });
      const userBindings = readUserBindings({ env });
      const wsBindings = readWorkspaceBindings(workspaceRoot);
      return {
        ok: true,
        spiHome: resolveSpiHome(env),
        contracts,
        count: providers.length,
        providers: providers.map((p) => ({
          contract: p.contract,
          contractVersion: resolveProviderContractVersion(p.descriptor),
          id: p.id,
          name: p.descriptor.name,
          version: p.descriptor.version,
          transport: p.descriptor.transport,
          priority: p.descriptor.priority,
          stage: p.descriptor.stage,
          enabled: p.descriptor.enabled,
          features: p.descriptor.features || [],
          health: p.health,
          permissions: p.permissions,
          file: p.file,
        })),
        bindings: {
          user: userBindings.contracts,
          workspace: wsBindings?.bindings || {},
        },
      };
    }

    case 'providers.register': {
      const desc = args.descriptor as ProviderDescriptor | undefined;
      if (!desc) throw new Error('Missing provider descriptor');
      return registerProvider(desc, { env });
    }

    case 'providers.unregister': {
      if (!args.contract || !args.provider) throw new Error('Missing contract or provider id');
      return unregisterProvider(args.contract, args.provider, { env });
    }

    case 'explain': {
      const container = createSpiContainer({ env, workspaceRoot });
      if (args.contract) {
        const ref = parseContractRef(args.contract);
        const channel = ref ? ref.contract : args.contract;
        const contractRange = args.contractRange || args.contract_range || args.range || ref?.contractRange || null;
        return container.explain(channel, {
          cardinality: (args.cardinality || 'singleton') as Cardinality,
          requiredFeatures: Array.isArray(args.requiredFeatures) ? args.requiredFeatures : [],
          contractRange,
          includePrerelease: Boolean(args.includePrerelease || args.include_prerelease),
        });
      }
      const contracts = listRegisteredContracts({ env });
      const traces = contracts.map((cid) => container.explain(cid));
      return { ok: true, spiHome: resolveSpiHome(env), workspaceRoot, traces };
    }

    case 'bind': {
      if (!args.contract) throw new Error('Missing contract id');
      const ref = parseContractRef(args.contract);
      const channel = ref ? ref.contract : args.contract;
      return bindContract(channel, {
        provider: args.provider ?? null,
        contractRange: args.contractRange ?? args.contract_range ?? args.range ?? ref?.contractRange ?? null,
        order: args.order ?? null,
        disabled: args.disabled ?? null,
        mode: (args.mode ?? null) as Cardinality | null,
        failMode: (args.failMode ?? args.fail_mode ?? null) as FailMode | null,
        scope: (args.scope || 'user') as 'user' | 'workspace',
        workspaceRoot,
        env,
      });
    }

    case 'verify': {
      if (!args.contract) throw new Error('Missing contract id or URI');
      return runTckVerification({
        contractId: args.contract,
        contractVersion: args.contractVersion || args.contract_version || null,
        providerId: args.provider || null,
        descriptorPath: args.descriptorPath || args.descriptor_path || null,
        env,
        workspaceRoot,
      });
    }

    case 'invoke': {
      if (!args.contract) throw new Error('Missing contract id or URI');
      if (!args.op) throw new Error('Missing operation name (op)');
      const rawContract = String(args.contract).trim();
      const op = String(args.op).trim();
      const params: Record<string, unknown> =
        args.params && typeof args.params === 'object' && !Array.isArray(args.params)
          ? (args.params as Record<string, unknown>)
          : {};

      const ref = parseContractRef(rawContract);
      let channel = ref ? ref.contract : rawContract;
      const contractRange: string | null = args.contractRange ?? args.contract_range ?? args.range ?? ref?.contractRange ?? null;
      const validateOutput = args.validateOutput !== false && args.validate_output !== false;

      // Best-effort authoritative Contract URI fetch for auto-cardinality + schema validation
      let contractSpec: ContractSpecification | null = null;
      let resolvedContractUri: string | null = null;
      const fetched = await fetchContractFromUri(rawContract, { range: contractRange, env, cwd });
      if (fetched.ok && fetched.contract) {
        contractSpec = fetched.contract;
        resolvedContractUri = fetched.meta?.resolvedUri || null;
        if (fetched.contract.id) channel = fetched.contract.id;
      }

      const cardinality: Cardinality = (args.cardinality || contractSpec?.cardinality || 'singleton') as Cardinality;
      const requestedProvider = args.provider ? String(args.provider).trim() : 'auto';
      const hasMock = args.mockResult !== undefined && args.mockResult !== null;
      const started = Date.now();

      let execOk = false;
      let resolvedProvider: string | null = null;
      let resolvedVersion: string | null = null;
      let resolvedTransport: string | null = null;
      let resolvedTier: string = 'auto-priority';
      let output: unknown = null;
      let rawResult: Record<string, unknown> = {};
      let errorObj: unknown = null;

      if (requestedProvider === 'mock' || requestedProvider === 'inline-mock') {
        if (!hasMock) {
          return { ok: false, contract: channel, op, provider: requestedProvider, error: { code: 'INVALID_PARAMS', message: 'Missing mockResult payload for inline mock provider' } };
        }
        const mockContainer = createSpiContainer({
          env,
          workspaceRoot,
          caller: 'harness-spi-playground@0.5.0',
          injected: {
            [channel]: {
              id: 'inline-mock',
              contractVersion: contractSpec?.version || '1.0.0',
              features: [op],
              invoke: () => args.mockResult,
            },
          },
        });
        const out = await mockContainer.invokeSingleton(channel, op, params);
        execOk = out.ok;
        resolvedProvider = out.provider || 'inline-mock';
        resolvedVersion = out.contractVersion || contractSpec?.version || null;
        resolvedTransport = out.transport || 'injected';
        resolvedTier = out.tier;
        output = out.result ?? null;
        errorObj = out.error ?? null;
        rawResult = out as unknown as Record<string, unknown>;
      } else if (requestedProvider && requestedProvider !== 'auto' && requestedProvider !== 'builtin') {
        // Explicit swap to a specific registered provider WITHOUT mutating ~/.config/harness-spi/bindings.json!
        const all = listProviders(channel, { env });
        const target = all.find((p) => p.id === requestedProvider);
        if (!target) {
          return {
            ok: false,
            contract: channel,
            op,
            provider: requestedProvider,
            durationMs: Date.now() - started,
            error: {
              code: 'UNAVAILABLE',
              message: `Provider "${requestedProvider}" is not registered for "${channel}" (available: ${all.map((p) => p.id).join(', ') || 'none'})`,
            },
          };
        }
        const container = createSpiContainer({ env, workspaceRoot, caller: 'harness-spi-playground@0.5.0' });
        const out = await container.invokeDescriptor(target, op, params);
        execOk = out.ok;
        resolvedProvider = target.id;
        resolvedVersion = resolveProviderContractVersion(target.descriptor);
        resolvedTransport = out.transport || target.descriptor.transport;
        resolvedTier = 'explicit-swap';
        output = out.result ?? null;
        errorObj = out.error ?? null;
        rawResult = out as unknown as Record<string, unknown>;
      } else {
        const container = createSpiContainer({ env, workspaceRoot, caller: 'harness-spi-playground@0.5.0' });
        if (cardinality === 'collection') {
          const out = await container.invokeCollection(channel, op, params, { contractRange });
          execOk = out.ok;
          resolvedProvider = out.results.map((r) => r.provider).join(', ') || 'none';
          resolvedTransport = 'collection';
          resolvedTier = out.tier;
          output = { results: out.results, errors: out.errors };
          rawResult = out as unknown as Record<string, unknown>;
        } else if (cardinality === 'pipeline') {
          const out = await container.invokePipeline(channel, op, params, {
            policy: args.policy || contractSpec?.pipelinePolicy || 'fail-fast-deny',
            failMode: (args.failMode || contractSpec?.failMode || 'fail-closed') as FailMode,
            contractRange,
          });
          execOk = out.ok;
          resolvedProvider = out.provider || out.stages.map((s) => s.provider).join(' -> ') || 'pipeline';
          resolvedTransport = 'pipeline';
          resolvedTier = out.tier || 'auto-priority';
          output = out.verdict ?? out.result ?? { stages: out.stages };
          errorObj = out.error ?? null;
          rawResult = out as unknown as Record<string, unknown>;
        } else {
          const out = await container.invokeSingleton(channel, op, params, {
            contractRange,
            failMode: (args.failMode || contractSpec?.failMode || 'fail-open') as FailMode,
            ...(hasMock
              ? {
                  fallback: () => args.mockResult,
                }
              : {}),
          });
          execOk = out.ok;
          resolvedProvider = out.provider;
          resolvedVersion = out.contractVersion ?? null;
          resolvedTransport = out.transport ?? null;
          resolvedTier = out.tier;
          output = out.result ?? null;
          errorObj = out.error ?? null;
          rawResult = out as unknown as Record<string, unknown>;
        }
      }

      const durationMs = Date.now() - started;

      // Validate both input params and output payload against the authoritative Contract URI schemas!
      let inputValidation: { ok: boolean; errors: string[]; warnings: string[] } | null = null;
      let outputValidation: { ok: boolean; errors: string[]; warnings: string[] } | null = null;
      if (validateOutput && contractSpec) {
        const reqVal = await validateWireOrEventEnvelope(
          { spi: SPI_VERSION, id: 'playground-req', contract: channel, ...(resolvedVersion ? { contractVersion: resolvedVersion } : {}), op, params },
          { kind: 'request', contract: rawContract, op, env, cwd },
        );
        inputValidation = { ok: reqVal.ok, errors: reqVal.errors, warnings: reqVal.warnings };

        if (execOk && cardinality !== 'collection') {
          const respVal = await validateWireOrEventEnvelope(
            { spi: SPI_VERSION, id: 'playground-res', ok: true, provider: resolvedProvider || 'unknown', result: output },
            { kind: 'response', contract: rawContract, op, env, cwd },
          );
          outputValidation = { ok: respVal.ok, errors: respVal.errors, warnings: respVal.warnings };
        }
      }

      return {
        ok: execOk,
        contract: channel,
        resolvedContractUri,
        cardinality,
        op,
        params,
        requestedProvider,
        provider: resolvedProvider,
        contractVersion: resolvedVersion,
        transport: resolvedTransport,
        tier: resolvedTier,
        durationMs,
        output,
        error: errorObj,
        validation: {
          checked: Boolean(contractSpec && validateOutput),
          input: inputValidation,
          output: outputValidation,
        },
        raw: rawResult,
      };
    }

    case 'compare': {
      if (!args.contract) throw new Error('Missing contract id or URI');
      if (!args.op) throw new Error('Missing operation name (op)');
      const rawContract = String(args.contract).trim();
      const op = String(args.op).trim();
      const params: Record<string, unknown> =
        args.params && typeof args.params === 'object' && !Array.isArray(args.params)
          ? (args.params as Record<string, unknown>)
          : {};
      const ref = parseContractRef(rawContract);
      const channel = ref ? ref.contract : rawContract;
      const hasMock = args.mockResult !== undefined && args.mockResult !== null;

      let targets: string[] = Array.isArray(args.providers) && args.providers.length > 0
        ? args.providers.map((p: unknown) => String(p).trim()).filter(Boolean)
        : listProviders(channel, { env }).map((p) => p.id);

      if (hasMock && !targets.includes('inline-mock') && !targets.includes('mock')) {
        targets = [...targets, 'inline-mock'];
      }
      if (targets.length === 0) {
        return {
          ok: false,
          contract: channel,
          op,
          params,
          runs: [],
          error: `No registered providers found for "${channel}" to compare. Register providers or supply --mock-json.`,
        };
      }

      const rawRuns = [];
      for (const pid of targets) {
        const single = await runCliAction(
          'invoke',
          {
            contract: rawContract,
            op,
            params,
            provider: pid,
            mockResult: pid === 'mock' || pid === 'inline-mock' ? args.mockResult : undefined,
            contractRange: args.contractRange ?? args.range ?? null,
            validateOutput: args.validateOutput !== false,
            workspace: workspaceRoot,
          },
          { env, cwd },
        );
        rawRuns.push(single);
      }

      const baseline = rawRuns.find((r) => r.ok) || rawRuns[0];
      const runs = rawRuns.map((r) => {
        const diff =
          baseline && r.ok && baseline.ok
            ? diffOutputValues(baseline.output, r.output)
            : { identical: false, added: [], removed: [], changed: [], matching: [] };
        return {
          provider: r.provider || r.requestedProvider,
          ok: Boolean(r.ok),
          contractVersion: r.contractVersion ?? null,
          transport: r.transport ?? null,
          tier: r.tier ?? null,
          durationMs: r.durationMs ?? 0,
          output: r.output ?? null,
          error: r.error ?? null,
          schemaValid: r.validation?.output ? r.validation.output.ok : null,
          schemaErrors: r.validation?.output?.errors || [],
          diffFromBaseline: diff,
        };
      });

      const succeeded = runs.filter((r) => r.ok);
      const fastest = [...succeeded].sort((a, b) => a.durationMs - b.durationMs)[0] || null;
      const identicalOutputs = succeeded.length > 1 ? succeeded.every((r) => r.diffFromBaseline.identical) : succeeded.length === 1;
      const allSchemaValid = succeeded.every((r) => r.schemaValid !== false);

      return {
        ok: succeeded.length > 0,
        contract: baseline?.contract || channel,
        resolvedContractUri: baseline?.resolvedContractUri || null,
        op,
        params,
        baselineProvider: baseline?.provider || baseline?.requestedProvider || null,
        runs,
        summary: {
          total: runs.length,
          succeeded: succeeded.length,
          failed: runs.length - succeeded.length,
          identicalOutputs,
          allSchemaValid,
          fastestProvider: fastest?.provider || null,
          fastestMs: fastest?.durationMs ?? null,
        },
      };
    }

    case 'events.test': {
      if (!args.contract) throw new Error('Missing contract id');
      const subs = listSubscriptions(args.contract, { env });
      const ev = createSpiEvent({
        contract: args.contract,
        type: args.type || 'instruction.changed',
        source: 'harness-spi-studio@0.5.0',
        subject: args.subject || null,
        data: args.data || { scope: 'global', harness: 'claude', synthetic: true },
      });
      const out = dispatchContractEvent(ev, { env, sync: true, ignoreCooldown: true });
      return { ...out, contract: args.contract, subscriptionCount: subs.length, event: ev };
    }

    case 'config.get': {
      const config = readSpiConfig({ env });
      return { ok: true, file: spiConfigPath(env), spiHome: resolveSpiHome(env), config };
    }

    case 'config.catalogAdd': {
      if (!args.id || !args.source) throw new Error('Both --id and --source are required');
      const cfg = readSpiConfig({ env });
      const next = (cfg.catalogs || []).filter((c) => c.id !== args.id);
      next.push({
        id: String(args.id),
        source: String(args.source),
        priority: Number(args.priority ?? 200),
        enabled: true,
        ...(Array.isArray(args.domains) && args.domains.length > 0 ? { domains: args.domains } : {}),
        ...(args.authTokenEnv ? { authTokenEnv: String(args.authTokenEnv) } : {}),
        verifyIntegrity: args.verifyIntegrity !== false,
      });
      const payload = { ...cfg, spiVersion: SPI_VERSION, catalogs: next, updatedAt: new Date().toISOString() };
      writeJsonAtomic(spiConfigPath(env), payload);
      return { ok: true, file: spiConfigPath(env), config: payload };
    }

    case 'config.catalogRemove': {
      if (!args.id) throw new Error('Missing catalog id');
      const cfg = readSpiConfig({ env });
      const prevLen = (cfg.catalogs || []).length;
      const next = (cfg.catalogs || []).filter((c) => c.id !== args.id);
      const payload = { ...cfg, spiVersion: SPI_VERSION, catalogs: next, updatedAt: new Date().toISOString() };
      writeJsonAtomic(spiConfigPath(env), payload);
      return { ok: true, removed: prevLen - next.length, file: spiConfigPath(env), config: payload };
    }

    case 'config.mode': {
      const valid: readonly CatalogMode[] = ['http-with-cache', 'http-only', 'local-only'];
      if (!valid.includes(args.mode)) throw new Error(`Invalid catalogMode "${args.mode}" (valid: ${valid.join(', ')})`);
      const cfg = readSpiConfig({ env });
      const payload = { ...cfg, spiVersion: SPI_VERSION, catalogMode: args.mode as CatalogMode, updatedAt: new Date().toISOString() };
      writeJsonAtomic(spiConfigPath(env), payload);
      return { ok: true, file: spiConfigPath(env), catalogMode: args.mode };
    }

    case 'config.cacheClear': {
      const cacheDir = spiCacheDir(env);
      const existed = fs.existsSync(cacheDir);
      if (existed) fs.rmSync(cacheDir, { recursive: true, force: true });
      return { ok: true, cleared: existed, cacheDir };
    }

    case 'doctor': {
      const home = resolveSpiHome(env);
      const providers = listProviders(null, { env });
      const issues: Array<Record<string, unknown>> = [];
      const pruned: string[] = [];

      for (const p of providers) {
        if (!p.permissions.ok) {
          issues.push({
            severity: 'error',
            kind: 'permissions',
            contract: p.contract,
            id: p.id,
            file: p.file,
            detail: p.permissions.reason,
          });
        }
        if (!p.health.ok) {
          issues.push({
            severity: 'warn',
            kind: 'stale-provider',
            contract: p.contract,
            id: p.id,
            file: p.file,
            detail: p.health.reason,
          });
          if (args.prune) {
            try {
              fs.unlinkSync(p.file);
              pruned.push(p.file);
            } catch {
              // ignore
            }
          }
        }
      }

      const runDir = spiRunDir(env);
      const sockets: Array<{ file: string; permissions: ReturnType<typeof checkDescriptorPermissions> }> = [];
      if (fs.existsSync(runDir)) {
        for (const ent of fs.readdirSync(runDir)) {
          if (ent.endsWith('.sock')) {
            const full = path.join(runDir, ent);
            const perm = checkDescriptorPermissions(full);
            sockets.push({ file: full, permissions: perm });
          }
        }
      }

      const cacheDir = spiCacheDir(env);
      const cachedCatalogs = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir) : [];

      return {
        ok: issues.filter((i) => i.severity === 'error').length === 0,
        spiHome: home,
        providersChecked: providers.length,
        sockets,
        cachedCatalogs,
        issues,
        pruned,
      };
    }

    default:
      throw new Error(`Unknown harness-spi action: "${action}"`);
  }
}
