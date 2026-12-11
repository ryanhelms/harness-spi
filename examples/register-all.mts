#!/usr/bin/env node
// Registers reference providers across all 9 contract families covered by built-in reference implementations.
import { fileURLToPath } from 'node:url';
import type { RegisterProviderResult } from '../lib/container.mts';
import type { RegisterProviderOptions } from '../lib/provider-base.mts';
import type { ExecTransportConfig } from '../lib/types.mts';
import { LocalCliInvokerProvider } from './agent-invocation-providers/local-cli-invoker.mts';
import { XdgMaildirSpoolProvider } from './agent-messaging-providers/xdg-maildir-spool.mts';
import { StructuredPiiDlpProvider } from './dlp-providers/structured-pii-dlp.mts';
import { CommunityIdeCatalogProvider } from './harness-catalog-providers/community-ide-catalog.mts';
import { LivePathProbeDiscoveryProvider } from './harness-discovery-providers/live-path-probe.mts';
import { LocalPluginAuditorProvider } from './plugin-lifecycle-providers/local-plugin-auditor.mts';
import { MarkdownRulesInspectorProvider } from './rulebook-engine-providers/markdown-rules-inspector.mts';
import { LocalKeychainVaultProvider } from './secret-providers/local-keychain-vault.mts';
import { registerAllVoiceProviders } from './voice-providers/register-all.mts';

export type ReferenceExtendedProviders = readonly [
  StructuredPiiDlpProvider,
  LocalCliInvokerProvider,
  XdgMaildirSpoolProvider,
  CommunityIdeCatalogProvider,
  LivePathProbeDiscoveryProvider,
  LocalPluginAuditorProvider,
  MarkdownRulesInspectorProvider,
  LocalKeychainVaultProvider,
];

export interface RegisterReferenceProvidersOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly includeVoice?: boolean;
}

export function createReferenceExtendedProviders(): ReferenceExtendedProviders {
  return [
    new StructuredPiiDlpProvider(),
    new LocalCliInvokerProvider(),
    new XdgMaildirSpoolProvider(),
    new CommunityIdeCatalogProvider(),
    new LivePathProbeDiscoveryProvider(),
    new LocalPluginAuditorProvider(),
    new MarkdownRulesInspectorProvider(),
    new LocalKeychainVaultProvider(),
  ] as const;
}

export interface ExecRegistrableProvider {
  readonly execConfig: ExecTransportConfig;
  register(opts?: RegisterProviderOptions): RegisterProviderResult;
}

function registerExecInstance(
  provider: ExecRegistrableProvider,
  env?: NodeJS.ProcessEnv,
): RegisterProviderResult {
  const scriptPath = provider.execConfig.args?.[0];
  return provider.register({
    env,
    overrides: {
      ...(scriptPath ? { health: { mode: 'file-exists', path: scriptPath } } : {}),
      metadata: {
        registeredBy: 'ryanhelms/harness-spi@0.7.1',
        registeredAt: new Date().toISOString(),
      },
    },
  });
}

export function registerAllReferenceProviders(
  opts?: RegisterReferenceProvidersOptions,
): RegisterProviderResult[] {
  const results = createReferenceExtendedProviders().map((p) => registerExecInstance(p, opts?.env));
  if (opts?.includeVoice !== false) {
    results.push(...registerAllVoiceProviders(opts?.env ? { env: opts.env } : undefined));
  }
  return results;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const results = registerAllReferenceProviders({ includeVoice: true });
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        count: results.length,
        registered: results.map((r) => ({
          contract: r.descriptor.contract,
          id: r.descriptor.id,
          name: r.descriptor.name,
          priority: r.descriptor.priority,
          file: r.file,
        })),
      },
      null,
      2,
    )}\n`,
  );
}
