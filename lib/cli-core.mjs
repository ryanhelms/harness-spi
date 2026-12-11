// Contract-Bound CLI Core — single deterministic JSON action layer shared 1:1 by the CLI and Thin MCP Server.
import fs from 'node:fs';
import path from 'node:path';
import { createCatalogClient } from './catalog-client.mjs';
import { planPluginConstruction } from './construct.mjs';
import {
  diffContracts,
  fetchRegistryFeed,
  initContractScaffold,
  lintContract,
  loadContractDir,
  publishContract,
  registerFederatedDomain,
} from './contracts-lifecycle.mjs';
import {
  bindContract,
  createSpiContainer,
  listProviders,
  listRegisteredContracts,
  readUserBindings,
  readWorkspaceBindings,
  registerProvider,
  unregisterProvider,
} from './container.mjs';
import { createSpiEvent, dispatchContractEvent, listSubscriptions } from './events.mjs';
import { checkDescriptorPermissions, resolveSpiHome, spiCacheDir, spiRunDir } from './paths.mjs';
import { parseContractRef, resolveProviderContractVersion } from './semver.mjs';
import { runTckVerification } from './tck.mjs';

export async function runCliAction(action, args = {}, { env = process.env, cwd = process.cwd() } = {}) {
  const workspaceRoot = args.workspace || args.workspaceRoot || cwd;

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

    case 'contract.get': {
      if (!args.id && !args.contract) throw new Error('Missing contract id');
      const client = createCatalogClient({ env });
      return client.getContract(args.id || args.contract, {
        version: args.version || null,
        range: args.range || null,
        fields: args.fields || null,
      });
    }

    case 'contract.versions': {
      if (!args.id && !args.contract) throw new Error('Missing contract id');
      const client = createCatalogClient({ env });
      return client.getContractVersions(args.id || args.contract);
    }

    case 'contract.init': {
      if (!args.contract) throw new Error('Missing contract id');
      return initContractScaffold({
        contractId: args.contract,
        version: args.version || null,
        name: args.name || null,
        cardinality: args.cardinality || 'singleton',
        failMode: args.failMode || args.fail_mode || null,
        summary: args.summary || '',
        dir: args.dir || cwd,
      });
    }

    case 'contract.lint': {
      if (args.contractObj) return lintContract({ contract: args.contractObj, tck: args.tckObj || null });
      if (!args.path && !args.dir) throw new Error('Missing contract directory or file path');
      const loaded = loadContractDir(args.path || args.dir);
      return lintContract(loaded);
    }

    case 'contract.diff': {
      if (!args.oldPath || !args.newPath) throw new Error('Both oldPath and newPath are required');
      const oldLoaded = fs.existsSync(path.resolve(args.oldPath))
        ? loadContractDir(args.oldPath).contract
        : (await createCatalogClient({ env }).getContract(args.oldPath))?.contract;
      const newLoaded = loadContractDir(args.newPath).contract;
      return diffContracts(oldLoaded, newLoaded);
    }

    case 'contract.publish': {
      if (!args.dir && !args.path) throw new Error('Missing contract directory path');
      return publishContract({
        dir: args.dir || args.path,
        registryUrl: args.registry || null,
        tokenEnv: args.tokenEnv || args.token_env || 'HARNESS_SPI_TOKEN',
        env,
      });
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

    case 'baseObjects.get': {
      if (!args.id) throw new Error('Missing base object id');
      const client = createCatalogClient({ env });
      return client.getBaseObject(args.id, { lang: args.lang || null, fields: args.fields || null });
    }

    case 'construct.plan': {
      if (!args.contract) throw new Error('Missing contract id');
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
      const desc = args.descriptor;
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
          cardinality: args.cardinality || 'singleton',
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
        mode: args.mode ?? null,
        failMode: args.failMode ?? args.fail_mode ?? null,
        scope: args.scope || 'user',
        workspaceRoot,
        env,
      });
    }

    case 'verify': {
      if (!args.contract) throw new Error('Missing contract id');
      return runTckVerification({
        contractId: args.contract,
        contractVersion: args.contractVersion || args.contract_version || null,
        providerId: args.provider || null,
        descriptorPath: args.descriptorPath || args.descriptor_path || null,
        env,
        workspaceRoot,
      });
    }

    case 'events.test': {
      if (!args.contract) throw new Error('Missing contract id');
      const subs = listSubscriptions(args.contract, { env });
      const ev = createSpiEvent({
        contract: args.contract,
        type: args.type || 'instruction.changed',
        source: 'harness-spi-studio@0.1.0',
        subject: args.subject || null,
        data: args.data || { scope: 'global', harness: 'claude', synthetic: true },
      });
      const out = dispatchContractEvent(ev, { env, sync: true, ignoreCooldown: true });
      return { ok: true, contract: args.contract, subscriptionCount: subs.length, event: ev, ...out };
    }

    case 'doctor': {
      const home = resolveSpiHome(env);
      const providers = listProviders(null, { env });
      const issues = [];
      const pruned = [];

      for (const p of providers) {
        if (!p.permissions.ok) {
          issues.push({ severity: 'error', kind: 'permissions', contract: p.contract, id: p.id, file: p.file, detail: p.permissions.reason });
        }
        if (!p.health.ok) {
          issues.push({ severity: 'warn', kind: 'stale-provider', contract: p.contract, id: p.id, file: p.file, detail: p.health.reason });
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

      // Check stale sockets in run/
      const runDir = spiRunDir(env);
      const sockets = [];
      if (fs.existsSync(runDir)) {
        for (const ent of fs.readdirSync(runDir)) {
          if (ent.endsWith('.sock')) {
            const full = path.join(runDir, ent);
            const perm = checkDescriptorPermissions(full);
            sockets.push({ file: full, permissions: perm });
          }
        }
      }

      // Check cache dir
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
