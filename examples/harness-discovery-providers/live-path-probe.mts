#!/usr/bin/env node
// Reference harness-discovery@1 provider performing live stateless $PATH binary + XDG config directory probing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, SpiOperationError, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  HarnessDiscoveryV1,
  HarnessDiscoveryV1DetectParams,
  HarnessDiscoveryV1DetectResult,
  HarnessDiscoveryV1GetHarnessParams,
  HarnessDiscoveryV1GetHarnessResult,
  HarnessDiscoveryV1ResolveHomesResult,
  HarnessDiscoveryV1ScanParams,
  HarnessDiscoveryV1ScanResult,
  HarnessInfo,
} from '../../lib/generated-contracts.mts';
import type { ExecTransportConfig } from '../../lib/types.mts';

interface HarnessProbeTarget {
  readonly id: string;
  readonly adapter: string;
  readonly homeRel: string;
  readonly xdgRel?: string;
  readonly bins: readonly string[];
  readonly projectMarkers: readonly string[];
}

const PROBE_TARGETS: readonly HarnessProbeTarget[] = [
  { id: 'claude', adapter: 'claude', homeRel: '.claude', bins: ['claude'], projectMarkers: ['.claude', 'CLAUDE.md'] },
  { id: 'codex', adapter: 'codex', homeRel: '.codex', bins: ['codex'], projectMarkers: ['.codex', 'AGENTS.md'] },
  { id: 'antigravity', adapter: 'antigravity', homeRel: '.gemini', bins: ['antigravity', 'agy'], projectMarkers: ['.gemini', 'GEMINI.md'] },
  { id: 'gemini-cli', adapter: 'gemini-cli', homeRel: '.gemini', bins: ['gemini'], projectMarkers: ['.gemini', 'GEMINI.md'] },
  { id: 'cursor', adapter: 'cursor', homeRel: '.cursor', bins: ['cursor'], projectMarkers: ['.cursor', '.cursorrules'] },
  { id: 'copilot', adapter: 'copilot', homeRel: '.copilot', xdgRel: 'github-copilot', bins: ['github-copilot-cli', 'gh'], projectMarkers: ['.github/copilot-instructions.md'] },
  { id: 'windsurf', adapter: 'windsurf', homeRel: '.codeium/windsurf', bins: ['windsurf'], projectMarkers: ['.windsurf', '.windsurfrules'] },
  { id: 'opencode', adapter: 'opencode', homeRel: '.opencode', xdgRel: 'opencode', bins: ['opencode'], projectMarkers: ['opencode.json'] },
  { id: 'cline', adapter: 'cline', homeRel: '.cline', bins: ['cline'], projectMarkers: ['.clinerules'] },
  { id: 'roo-code', adapter: 'roo-code', homeRel: '.roo', bins: ['roo'], projectMarkers: ['.roo', '.roorules'] },
  { id: 'aider', adapter: 'aider', homeRel: '.aider', bins: ['aider'], projectMarkers: ['.aider.conf.yml'] },
  { id: 'continue', adapter: 'continue', homeRel: '.continue', bins: ['cn'], projectMarkers: ['.continue', '.continuerules'] },
  { id: 'goose', adapter: 'goose', homeRel: '.config/goose', xdgRel: 'goose', bins: ['goose'], projectMarkers: ['.goosehints'] },
  { id: 'zed', adapter: 'zed', homeRel: '.config/zed', xdgRel: 'zed', bins: ['zed'], projectMarkers: ['.zed', '.rules'] },
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function resolveUserHome(): string {
  return path.resolve(process.env.HOME || process.env.USERPROFILE || os.homedir());
}

function resolveXdgConfig(): string {
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  return xdg ? path.resolve(xdg) : path.join(resolveUserHome(), '.config');
}

function findBin(bins: readonly string[]): string | null {
  const dirs = String(process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const bin of bins) {
    for (const dir of dirs) {
      const candidate = path.join(dir, bin);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Not executable here.
      }
    }
  }
  return null;
}

function probeSingleTarget(target: HarnessProbeTarget, scope: 'global' | 'project', repoRoot: string | null): HarnessInfo {
  const home = resolveUserHome();
  const xdg = resolveXdgConfig();
  const homeDir = path.join(home, target.homeRel);
  const xdgDir = target.xdgRel ? path.join(xdg, target.xdgRel) : null;
  const existingConfigDir = fs.existsSync(homeDir) ? homeDir : xdgDir && fs.existsSync(xdgDir) ? xdgDir : null;
  const binPath = findBin(target.bins);

  const matchedMarkers: string[] = [];
  if (scope === 'project' && repoRoot) {
    for (const marker of target.projectMarkers) {
      if (fs.existsSync(path.join(repoRoot, marker))) {
        matchedMarkers.push(marker);
      }
    }
  }

  const detected = scope === 'project' ? matchedMarkers.length > 0 : Boolean(existingConfigDir || binPath);
  return {
    id: target.id,
    configDir: existingConfigDir ?? homeDir,
    adapter: target.adapter,
    detected,
    metadata: {
      probeMode: 'live-path-filesystem',
      binaryPath: binPath,
      matchedProjectMarkers: matchedMarkers,
    },
  };
}

export class LivePathProbeDiscoveryProvider extends ExecProviderBase<HarnessDiscoveryV1> {
  readonly contract = 'harness-discovery@1' as const;
  readonly contractVersion = '1.0.0';
  readonly id = 'live-path-probe';
  override readonly name = 'Live $PATH & XDG Heuristic Probe';
  override readonly version = '1.0.0';
  override readonly priority = 80;
  override readonly features = ['detect', 'resolve-homes', 'get-harness', 'scan'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 5000,
  };

  public detect(params: HarnessDiscoveryV1DetectParams): HarnessDiscoveryV1DetectResult {
    const scope = params.scope === 'project' ? 'project' : 'global';
    const repoRoot = typeof params.repoRoot === 'string' && params.repoRoot.trim() ? path.resolve(params.repoRoot.trim()) : null;
    const harnesses: Record<string, HarnessInfo> = {};
    const detectedIds: string[] = [];

    for (const target of PROBE_TARGETS) {
      const info = probeSingleTarget(target, scope, repoRoot);
      if (info.detected) {
        detectedIds.push(target.id);
        harnesses[target.id] = info;
      }
    }
    return {
      detectedIds,
      harnesses,
      updatedAt: new Date().toISOString(),
    };
  }

  public resolveHomes(): HarnessDiscoveryV1ResolveHomesResult {
    const home = resolveUserHome();
    const xdg = resolveXdgConfig();
    const homes: Record<string, string> = {};
    for (const target of PROBE_TARGETS) {
      const primary = path.join(home, target.homeRel);
      const secondary = target.xdgRel ? path.join(xdg, target.xdgRel) : null;
      homes[target.id] = fs.existsSync(primary) || !secondary || !fs.existsSync(secondary) ? primary : secondary;
    }
    return {
      homes,
      updatedAt: new Date().toISOString(),
    };
  }

  public getHarness(params: HarnessDiscoveryV1GetHarnessParams): HarnessDiscoveryV1GetHarnessResult {
    if (typeof params.id !== 'string' || !params.id.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "id" must be a non-empty harness identifier.');
    }
    const target = PROBE_TARGETS.find((t) => t.id === params.id.trim());
    if (!target) {
      return { harness: null };
    }
    return {
      harness: probeSingleTarget(target, 'global', null),
    };
  }

  public scan(params: HarnessDiscoveryV1ScanParams): HarnessDiscoveryV1ScanResult {
    const detected = this.detect({ scope: params.scope, repoRoot: params.repoRoot });
    return {
      detectedIds: detected.detectedIds,
      updatedAt: detected.updatedAt ?? new Date().toISOString(),
    };
  }

  protected override getHandlers(): SpiOperationHandlers<HarnessDiscoveryV1> {
    return {
      detect: (params) => this.detect(params),
      'resolve-homes': () => this.resolveHomes(),
      'get-harness': (params) => this.getHarness(params),
      scan: (params) => this.scan(params),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new LivePathProbeDiscoveryProvider();
  await provider.serveStdio();
}
