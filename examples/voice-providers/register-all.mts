#!/usr/bin/env node
// Registers all 4 reference voice-profile@0.1 providers into ~/.config/harness-spi/ (or HARNESS_SPI_HOME).
import { fileURLToPath } from 'node:url';
import type { RegisterProviderResult } from '../../lib/container.mts';
import { AsdSte100Provider } from './asd-ste100.mts';
import { ExecutiveBlufProvider } from './executive-bluf.mts';
import { Iso24495PlainEnglishProvider } from './iso-24495-plain-english.mts';
import { W3cCogaClearProvider } from './w3c-coga-clear.mts';

export type ReferenceVoiceProviders = readonly [
  Iso24495PlainEnglishProvider,
  AsdSte100Provider,
  ExecutiveBlufProvider,
  W3cCogaClearProvider,
];

export function createReferenceVoiceProviders(): ReferenceVoiceProviders {
  return [
    new Iso24495PlainEnglishProvider(),
    new AsdSte100Provider(),
    new ExecutiveBlufProvider(),
    new W3cCogaClearProvider(),
  ] as const;
}

export function registerAllVoiceProviders(opts?: { readonly env?: NodeJS.ProcessEnv }): RegisterProviderResult[] {
  return createReferenceVoiceProviders().map((provider) => provider.register(opts));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const results = registerAllVoiceProviders();
  process.stdout.write(
    `${JSON.stringify(
      {
        ok: true,
        contract: 'voice-profile@0.1',
        registered: results.map((r) => ({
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
