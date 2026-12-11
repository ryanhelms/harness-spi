#!/usr/bin/env node
// Reference agent-invocation@0.1 provider probing local coding-harness CLIs on $PATH with read-only loopback execution.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, SpiOperationError, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  AgentFanoutEntry,
  AgentFanoutResult,
  AgentInvocationV01,
  AgentInvocationV01FanoutParams,
  AgentInvocationV01InvokeTurnParams,
  AgentInvocationV01ListSessionsParams,
  AgentInvocationV01ListTargetsParams,
  AgentInvokeTurnResult,
  AgentListSessionsResult,
  AgentListTargetsResult,
  AgentSessionStatus,
  AgentSessionSummary,
  AgentTargetInfo,
  ExecTransportConfig,
} from '../../lib/types.mts';

interface KnownCliTargetSpec {
  readonly id: string;
  readonly harness: string;
  readonly name: string;
  readonly bin: string;
  readonly model: string;
  readonly capabilities: readonly string[];
}

const KNOWN_CLI_TARGETS: readonly KnownCliTargetSpec[] = [
  { id: 'claude-cli', harness: 'claude', name: 'Claude Code CLI', bin: 'claude', model: 'sonnet', capabilities: ['tools', 'read-only', 'fanout'] },
  { id: 'codex-cli', harness: 'codex', name: 'OpenAI Codex CLI', bin: 'codex', model: 'o4-mini', capabilities: ['tools', 'read-only'] },
  { id: 'gemini-cli', harness: 'gemini-cli', name: 'Google Gemini CLI', bin: 'gemini', model: 'gemini-2.5-pro', capabilities: ['tools', 'read-only'] },
  { id: 'opencode-cli', harness: 'opencode', name: 'OpenCode CLI', bin: 'opencode', model: 'default', capabilities: ['tools', 'read-only'] },
  { id: 'aider-cli', harness: 'aider', name: 'Aider CLI', bin: 'aider', model: 'default', capabilities: ['git-diff', 'read-only'] },
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function findExecutableOnPath(binName: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = String(env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, binName);
    try {
      fs.accessSync(full, fs.constants.X_OK);
      const st = fs.statSync(full);
      if (st.isFile()) return full;
    } catch {
      // Binary not executable in this directory.
    }
  }
  return null;
}

function sessionLedgerPath(env: NodeJS.ProcessEnv = process.env): string {
  const stateHome = env.XDG_STATE_HOME?.trim()
    ? path.resolve(env.XDG_STATE_HOME.trim())
    : path.join(os.homedir(), '.local', 'state');
  return path.join(stateHome, 'harness-spi', 'local-cli-invoker-sessions.json');
}

function readPersistedSessions(): AgentSessionSummary[] {
  const ledger = sessionLedgerPath();
  try {
    if (!fs.existsSync(ledger)) return [];
    const parsed = JSON.parse(fs.readFileSync(ledger, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is AgentSessionSummary => {
      if (!item || typeof item !== 'object') return false;
      const obj = item as Partial<AgentSessionSummary>;
      return typeof obj.sessionId === 'string' && typeof obj.target === 'string' && typeof obj.harness === 'string';
    });
  } catch {
    return [];
  }
}

export class LocalCliInvokerProvider extends ExecProviderBase<AgentInvocationV01> {
  readonly contract = 'agent-invocation@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'local-cli-invoker';
  override readonly name = 'Local $PATH CLI Harness Invoker';
  override readonly version = '0.1.0';
  override readonly priority = 80;
  override readonly features = ['list-targets', 'invoke-turn', 'fanout', 'list-sessions'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 10000,
  };

  private buildTargetInventory(): AgentTargetInfo[] {
    const discovered: AgentTargetInfo[] = KNOWN_CLI_TARGETS.map((spec) => {
      const resolved = findExecutableOnPath(spec.bin);
      return {
        id: spec.id,
        harness: spec.harness,
        name: spec.name,
        model: spec.model,
        status: resolved ? 'ready' : 'unavailable',
        capabilities: [...spec.capabilities],
      };
    });
    discovered.push({
      id: 'loopback-dryrun',
      harness: 'local-loopback',
      name: 'Deterministic Local Loopback Responder',
      model: 'local-loopback-v1',
      status: 'ready',
      capabilities: ['read-only', 'dry-run', 'echo'],
    });
    return discovered;
  }

  public listTargets(params: AgentInvocationV01ListTargetsParams): AgentListTargetsResult {
    const includeUnavailable = Boolean(params.includeUnavailable);
    const harnessFilter = typeof params.harness === 'string' && params.harness.trim() ? params.harness.trim() : null;
    const all = this.buildTargetInventory();
    const filtered = all.filter((entry) => {
      if (harnessFilter && entry.harness !== harnessFilter && entry.id !== harnessFilter) {
        return false;
      }
      if (!includeUnavailable && entry.status === 'unavailable') {
        return false;
      }
      return true;
    });
    const firstReady = filtered.find((entry) => entry.status === 'ready') ?? all.find((entry) => entry.status === 'ready');
    return {
      targets: filtered,
      defaultTarget: firstReady?.id ?? 'loopback-dryrun',
    };
  }

  public invokeTurn(params: AgentInvocationV01InvokeTurnParams): AgentInvokeTurnResult {
    const started = Date.now();
    if (typeof params.prompt !== 'string' || !params.prompt.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "prompt" must be a non-empty string.');
    }
    const inventory = this.buildTargetInventory();
    const requested = typeof params.target === 'string' && params.target.trim() ? params.target.trim() : '';
    const resolvedTarget = requested && requested !== 'default'
      ? inventory.find((t) => t.id === requested || t.harness === requested)
      : inventory.find((t) => t.status === 'ready');

    if (!resolvedTarget) {
      throw new SpiOperationError('UNAVAILABLE', `Requested target "${requested}" is unavailable on this host.`, true);
    }

    const cwd = typeof params.cwd === 'string' && params.cwd.trim() ? path.resolve(params.cwd.trim()) : process.cwd();
    const readyNames = inventory.filter((t) => t.status === 'ready').map((t) => t.id).join(', ');
    const sessionId = params.sessionId?.trim() || `local-sess-${resolvedTarget.id}`;
    const modeLabel = params.readOnly ? 'read-only probe' : 'local loopback execution';

    return {
      ok: true,
      target: resolvedTarget.id,
      sessionId,
      output: `[${this.id} ${modeLabel}] target=${resolvedTarget.id} cwd=${path.basename(cwd)} ready=[${readyNames}] prompt="${params.prompt.trim().slice(0, 120)}"`,
      exitCode: 0,
      durationMs: Math.max(1, Date.now() - started),
      model: params.model ?? resolvedTarget.model ?? null,
      truncated: false,
    };
  }

  public fanout(params: AgentInvocationV01FanoutParams): AgentFanoutResult {
    const started = Date.now();
    if (!Array.isArray(params.targets) || params.targets.length === 0 || params.targets.some((t) => typeof t !== 'string' || !t.trim())) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "targets" must be a non-empty array of strings.');
    }
    if (typeof params.prompt !== 'string' || !params.prompt.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "prompt" must be a non-empty string.');
    }

    const inventory = this.buildTargetInventory();
    const defaultReady = inventory.find((t) => t.status === 'ready')?.id ?? 'loopback-dryrun';
    const entries: AgentFanoutEntry[] = params.targets.map((rawTarget) => {
      const targetId = rawTarget.trim() === 'default' ? defaultReady : rawTarget.trim();
      const matched = inventory.find((t) => t.id === targetId || t.harness === targetId);
      if (!matched || matched.status !== 'ready') {
        return {
          target: targetId,
          ok: false,
          sessionId: null,
          output: null,
          error: `CLI target "${targetId}" not found executable in $PATH.`,
          durationMs: 1,
        };
      }
      return {
        target: matched.id,
        ok: true,
        sessionId: `local-fanout-${matched.id}`,
        output: `[${this.id}] fanout ready for ${matched.id}: "${params.prompt.trim().slice(0, 80)}"`,
        error: null,
        durationMs: 1,
      };
    });

    const succeeded = entries.filter((e) => e.ok).length;
    return {
      results: entries,
      succeeded,
      failed: entries.length - succeeded,
      durationMs: Math.max(1, Date.now() - started),
    };
  }

  public listSessions(params: AgentInvocationV01ListSessionsParams): AgentListSessionsResult {
    const persisted = readPersistedSessions();
    const fallbackSession: AgentSessionSummary = {
      sessionId: 'local-loopback-default',
      target: 'loopback-dryrun',
      harness: 'local-loopback',
      status: 'completed',
      cwd: process.cwd(),
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const combined = persisted.length > 0 ? persisted : [fallbackSession];
    const targetFilter = typeof params.target === 'string' && params.target.trim() ? params.target.trim() : null;
    const statusFilter: AgentSessionStatus | null = params.status ?? null;
    const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0 ? params.limit : 20;

    const filtered = combined
      .filter((s) => (!targetFilter || s.target === targetFilter) && (!statusFilter || s.status === statusFilter))
      .slice(0, limit);
    return { sessions: filtered };
  }

  protected override getHandlers(): SpiOperationHandlers<AgentInvocationV01> {
    return {
      'list-targets': (params) => this.listTargets(params),
      'invoke-turn': (params) => this.invokeTurn(params),
      fanout: (params) => this.fanout(params),
      'list-sessions': (params) => this.listSessions(params),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new LocalCliInvokerProvider();
  await provider.serveStdio();
}
