// Contract-bound Plugin Construction Planner hydrated from HTTP /v0.1/bundle (or cached/local mirror).
import { createCatalogClient } from './catalog-client.mjs';
import { SPI_VERSION, contractSlug } from './paths.mjs';

const EXT_BY_LANG = {
  esm: 'mjs',
  js: 'mjs',
  ts: 'ts',
  python: 'py',
  go: 'go',
  bash: 'sh',
  json: 'json',
};

export async function planPluginConstruction({
  contractId,
  role = 'provider',
  pluginName = null,
  providerId = null,
  lang = 'esm',
  transport = 'exec',
  features = null,
  env = process.env,
} = {}) {
  const client = createCatalogClient({ env });
  const bundle = await client.getConstructionBundle({ contractId, role, lang, transport });
  if (!bundle.ok) return bundle;

  const contract = bundle.contract;
  const slug = contractSlug(contractId);
  const cleanName = pluginName || `my-${slug.replace(/@\d+$/, '')}-${role}`;
  const cleanProviderId = providerId || cleanName;
  const ext = EXT_BY_LANG[lang] || 'mjs';
  const selectedFeatures = Array.isArray(features) && features.length > 0
    ? features
    : [...(contract.features?.required || [])];

  const capabilities = {
    spiVersion: SPI_VERSION,
    plugin: cleanName,
    version: '0.1.0',
    ...(role === 'consumer'
      ? {
          consumes: [
            {
              contract: contractId,
              cardinality: contract.cardinality,
              required: false,
              requiredFeatures: contract.features?.required || [],
              optionalFeatures: contract.features?.optional || [],
              fallback: `builtin-${slug.replace(/@\d+$/, '')}-fallback`,
            },
          ],
          ...(Array.isArray(contract.events) && contract.events.length > 0
            ? { subscribes: [{ contract: contractId, events: contract.events.slice(0, 2).map((e) => e.type) }] }
            : {}),
        }
      : {
          provides: [
            {
              contract: contractId,
              id: cleanProviderId,
              priority: 100,
              stage: role === 'pipeline-guard' ? 'policy' : 'default',
              features: selectedFeatures,
              transports: [transport],
            },
          ],
        }),
  };

  let sampleDescriptor = null;
  if (role !== 'consumer') {
    sampleDescriptor = {
      spiVersion: SPI_VERSION,
      contract: contractId,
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

  const files = (bundle.template?.files || []).map((f) => ({
    path: f.path.replace('<ext>', ext).replace('<contract-slug>', slug).replace('<id>', cleanProviderId),
    purpose: f.purpose,
  }));

  return {
    ok: true,
    spiVersion: SPI_VERSION,
    source: bundle.meta?.source || 'catalog',
    plan: {
      pluginName: cleanName,
      providerId: role === 'consumer' ? null : cleanProviderId,
      contract: contractId,
      cardinality: contract.cardinality,
      failMode: contract.failMode,
      role,
      lang,
      transport,
      features: selectedFeatures,
      files,
      capabilities,
      sampleDescriptor,
      baseObjects: Object.entries(bundle.baseObjects || {}).map(([id, obj]) => ({
        id,
        name: obj.name,
        summary: obj.summary,
        implementations: obj.implementations,
      })),
      aiHints: contract.aiHints || {},
      verifyCommand:
        role === 'consumer'
          ? `harness-spi explain ${contractId} --json`
          : `harness-spi verify ${contractId} ${cleanProviderId} --json`,
      tckSummary: bundle.tckSummary,
    },
  };
}
