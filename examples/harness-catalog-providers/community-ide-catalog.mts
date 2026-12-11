#!/usr/bin/env node
// Reference harness-catalog@1 contributor publishing community & AI-native IDE harness definitions.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  HarnessCatalogV1,
  HarnessCatalogV1ListDefinitionsResult,
  HarnessDefinition,
} from '../../lib/generated-contracts.mts';
import type { ExecTransportConfig } from '../../lib/types.mts';

const COMMUNITY_IDE_DEFINITIONS: readonly HarnessDefinition[] = [
  {
    id: 'zed-ai',
    name: 'Zed AI',
    vendor: 'Zed Industries',
    binaries: ['zed'],
    globalPaths: { configDir: '~/.config/zed', settingsFile: '~/.config/zed/settings.json' },
    projectMarkers: ['.zed', '.rules'],
    capabilities: { markdownRules: true, mcp: true, hooks: false, agentsMdNative: true },
    adapter: 'zed',
    metadata: { family: 'ide', contributedBy: 'harness-spi/community-ide-catalog' },
  },
  {
    id: 'void-editor',
    name: 'Void Editor',
    vendor: 'Void',
    binaries: ['void'],
    globalPaths: { configDir: '~/.void-editor' },
    projectMarkers: ['.voidrules'],
    capabilities: { markdownRules: true, mcp: true, hooks: false, agentsMdNative: false },
    adapter: 'void-editor',
    metadata: { family: 'ide', contributedBy: 'harness-spi/community-ide-catalog' },
  },
  {
    id: 'roo-code',
    name: 'Roo Code',
    vendor: 'RooVetGit',
    binaries: ['code'],
    globalPaths: { configDir: '~/.roo' },
    projectMarkers: ['.roo', '.roorules'],
    capabilities: { markdownRules: true, mcp: true, hooks: false, agentsMdNative: true },
    adapter: 'roo-code',
    metadata: { family: 'extension', contributedBy: 'harness-spi/community-ide-catalog' },
  },
  {
    id: 'continue-dev',
    name: 'Continue',
    vendor: 'Continue Dev',
    binaries: ['cn'],
    globalPaths: { configDir: '~/.continue', configFile: '~/.continue/config.yaml' },
    projectMarkers: ['.continue', '.continuerules'],
    capabilities: { markdownRules: true, mcp: true, hooks: false, agentsMdNative: true },
    adapter: 'continue',
    metadata: { family: 'extension', contributedBy: 'harness-spi/community-ide-catalog' },
  },
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);

export class CommunityIdeCatalogProvider extends ExecProviderBase<HarnessCatalogV1> {
  readonly contract = 'harness-catalog@1' as const;
  readonly contractVersion = '1.0.0';
  readonly id = 'community-ide-catalog';
  override readonly name = 'Community AI IDE Catalog Contributor';
  override readonly version = '1.0.0';
  override readonly priority = 90;
  override readonly features = ['list-definitions'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 5000,
  };

  public listDefinitions(): HarnessCatalogV1ListDefinitionsResult {
    return {
      definitions: COMMUNITY_IDE_DEFINITIONS.map((def) => ({ ...def })),
    };
  }

  protected override getHandlers(): SpiOperationHandlers<HarnessCatalogV1> {
    return {
      'list-definitions': () => this.listDefinitions(),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new CommunityIdeCatalogProvider();
  await provider.serveStdio();
}
