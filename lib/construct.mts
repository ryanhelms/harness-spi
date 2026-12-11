// Contract-bound Plugin Construction Planner hydrated from HTTP /v0.1/bundle (or cached/local mirror).
import { createCatalogClient } from './catalog-client.mts';
import { SPI_VERSION, contractSlug } from './paths.mts';
import type { BaseObjectArtifact } from './search-engine.mts';
import { channelToDefaultVersion, parseContractRef } from './semver.mts';
import type { ContractSpecification } from './types.mts';

const EXT_BY_LANG: Record<string, string> = {
  esm: 'mjs',
  js: 'mjs',
  ts: 'mts',
  mts: 'mts',
  python: 'py',
  go: 'go',
  bash: 'sh',
  json: 'json',
};

export interface PlanPluginConstructionOptions {
  readonly contractId: string;
  readonly version?: string | null;
  readonly role?: string;
  readonly pluginName?: string | null;
  readonly providerId?: string | null;
  readonly lang?: string;
  readonly transport?: string;
  readonly features?: readonly string[] | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}

export async function planPluginConstruction({
  contractId,
  version = null,
  role = 'provider',
  pluginName = null,
  providerId = null,
  lang = 'esm',
  transport = 'exec',
  features = null,
  env = process.env,
  cwd = process.cwd(),
}: PlanPluginConstructionOptions): Promise<Record<string, unknown>> {
  const ref = parseContractRef(contractId);
  const targetVersion = version || ref?.contractVersion || null;

  const client = createCatalogClient({ env });
  const bundle = await client.getConstructionBundle({ contractId, version: targetVersion, role, lang, transport, cwd });
  if (!bundle.ok) return bundle;

  const contract = bundle.contract as ContractSpecification;
  const channel = contract.id || ref?.contract || contractId;
  const resolvedContractVersion = contract.version || targetVersion || channelToDefaultVersion(channel);
  const slug = contractSlug(channel);
  const baseStem = slug.replace(/@(?:[1-9][0-9]*|0\.(?:0|[1-9][0-9]*))$/, '');
  const cleanName = pluginName || `my-${baseStem}-${role}`;
  const cleanProviderId = providerId || cleanName;
  const ext = EXT_BY_LANG[lang] || 'mjs';
  const selectedFeatures =
    Array.isArray(features) && features.length > 0 ? [...features] : [...(contract.features?.required || [])];

  const capabilities = {
    spiVersion: SPI_VERSION,
    plugin: cleanName,
    version: '0.1.0',
    ...(role === 'consumer'
      ? {
          consumes: [
            {
              contract: channel,
              contractRange: ref?.contractRange || `^${resolvedContractVersion}`,
              cardinality: contract.cardinality,
              required: false,
              requiredFeatures: contract.features?.required || [],
              optionalFeatures: contract.features?.optional || [],
              fallback: `builtin-${baseStem}-fallback`,
            },
          ],
          ...(Array.isArray(contract.events) && contract.events.length > 0
            ? { subscribes: [{ contract: channel, events: contract.events.slice(0, 2).map((e) => e.type) }] }
            : {}),
        }
      : {
          provides: [
            {
              contract: channel,
              contractVersion: resolvedContractVersion,
              id: cleanProviderId,
              priority: 100,
              stage: role === 'pipeline-guard' ? 'policy' : 'default',
              features: selectedFeatures,
              transports: [transport],
            },
          ],
        }),
  };

  let sampleDescriptor: Record<string, unknown> | null = null;
  if (role !== 'consumer') {
    sampleDescriptor = {
      spiVersion: SPI_VERSION,
      contract: channel,
      contractVersion: resolvedContractVersion,
      id: cleanProviderId,
      name: cleanName,
      version: '0.1.0',
      enabled: true,
      priority: 100,
      features: selectedFeatures,
      transport,
      ...(transport === 'static'
        ? { static: Object.fromEntries((contract.features?.required || []).map((op) => [op, {}])) }
        : transport === 'exec'
          ? {
              exec: {
                command: lang === 'python' ? 'python3' : lang === 'bash' ? 'bash' : 'node',
                args: [`/path/to/${cleanName}/scripts/spi-provider.${ext}`],
                timeoutMs: 3000,
              },
            }
          : transport === 'ipc'
            ? {
                ipc: {
                  protocol: 'unix',
                  socketPath: `~/.config/harness-spi/run/${cleanProviderId}.sock`,
                  timeoutMs: 1500,
                },
              }
            : {
                state: { registryFile: `~/.config/${cleanProviderId}/registry.json` },
              }),
    };
  }

  const template = bundle.template as { files?: Array<{ path: string; purpose: string }> } | undefined;
  const files = (template?.files || []).map((f) => ({
    path: f.path.replace('<ext>', ext).replace('<contract-slug>', slug).replace('<id>', cleanProviderId),
    purpose: f.purpose,
  }));

  const baseObjectsMap = (bundle.baseObjects || {}) as Record<string, BaseObjectArtifact>;
  const meta = bundle.meta as { source?: string } | undefined;

  return {
    ok: true,
    spiVersion: SPI_VERSION,
    source: meta?.source || 'catalog',
    plan: {
      pluginName: cleanName,
      providerId: role === 'consumer' ? null : cleanProviderId,
      contract: channel,
      contractVersion: resolvedContractVersion,
      cardinality: contract.cardinality,
      failMode: contract.failMode,
      role,
      lang,
      transport,
      features: selectedFeatures,
      files,
      capabilities,
      sampleDescriptor,
      baseObjects: Object.entries(baseObjectsMap).map(([id, obj]) => ({
        id,
        name: obj.name,
        summary: obj.summary,
        implementations: obj.implementations,
      })),
      aiHints: contract.aiHints || {},
      verifyCommand:
        role === 'consumer'
          ? `harness-spi explain ${channel} --range "^${resolvedContractVersion}" --json`
          : `harness-spi verify ${channel} ${cleanProviderId} --contract-version ${resolvedContractVersion} --json`,
      tckSummary: bundle.tckSummary,
    },
  };
}
