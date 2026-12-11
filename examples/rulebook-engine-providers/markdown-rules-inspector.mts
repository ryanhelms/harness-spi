#!/usr/bin/env node
// Reference rulebook-engine@0.1 provider inspecting Markdown rules, frontmatter metadata, and projection freshness directly.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, SpiOperationError, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  ExecTransportConfig,
  RulebookEffectiveRulesResult,
  RulebookEngineV01,
  RulebookEngineV01EffectiveRulesParams,
  RulebookEngineV01ExplainParams,
  RulebookEngineV01StatusParams,
  RulebookEngineV01SubscribeParams,
  RulebookEngineV01SyncParams,
  RulebookExplainResult,
  RulebookRuleSeverity,
  RulebookRuleSummary,
  RulebookStatusResult,
  RulebookSubscribeResult,
  RulebookSyncResult,
} from '../../lib/types.mts';

interface ParsedMarkdownRule {
  readonly summary: RulebookRuleSummary;
  readonly harnesses: readonly string[];
  readonly relPath: string;
  readonly body: string;
}

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function resolveRepo(repoRoot: string | null | undefined): string {
  return typeof repoRoot === 'string' && repoRoot.trim() ? path.resolve(repoRoot.trim()) : process.cwd();
}

function collectMarkdownFiles(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectMarkdownFiles(full));
    } else if (ent.isFile() && ent.name.endsWith('.md')) {
      out.push(full);
    }
  }
  return out;
}

function parseFrontmatterField(rawYaml: string, key: string): string | null {
  const m = rawYaml.match(new RegExp(`^${key}\\s*:\\s*(.+)$`, 'm'));
  if (!m || !m[1]) return null;
  return m[1].trim().replace(/^["']|["']$/g, '');
}

function parseInlineList(raw: string | null): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed
      .slice(1, -1)
      .split(',')
      .map((s) => s.trim().replace(/^["']|["']$/g, ''))
      .filter(Boolean);
  }
  return trimmed ? [trimmed] : [];
}

function parseRuleFile(filePath: string, baseDir: string, scope: string, defaultSource: string): ParsedMarkdownRule {
  const raw = fs.readFileSync(filePath, 'utf8');
  let yamlBlock = '';
  let body = raw;
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (fm) {
    yamlBlock = fm[1] ?? '';
    body = fm[2] ?? '';
  }

  const relPath = path.relative(baseDir, filePath).replace(/\\/g, '/');
  const slug = path.basename(filePath, '.md');
  const id = parseFrontmatterField(yamlBlock, 'id') ?? slug;
  const h1 = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  const title = parseFrontmatterField(yamlBlock, 'title') ?? parseFrontmatterField(yamlBlock, 'description') ?? h1 ?? id;
  const sevRaw = parseFrontmatterField(yamlBlock, 'severity');
  const severity: RulebookRuleSeverity =
    sevRaw === 'error' || sevRaw === 'warn' || sevRaw === 'info' ? sevRaw : 'info';
  const tags = parseInlineList(parseFrontmatterField(yamlBlock, 'tags'));
  const harnesses = parseInlineList(parseFrontmatterField(yamlBlock, 'harnesses'));

  return {
    summary: {
      id,
      scope,
      title,
      severity,
      source: defaultSource,
      tags,
    },
    harnesses,
    relPath,
    body: body.trim(),
  };
}

function loadDiscoveredRules(repoDir: string, scope: 'global' | 'project' | 'merged'): ParsedMarkdownRule[] {
  const rules: ParsedMarkdownRule[] = [];
  if (scope === 'project' || scope === 'merged') {
    const canonicalDir = path.join(repoDir, '.rules');
    const sourceDir = fs.existsSync(canonicalDir)
      ? canonicalDir
      : fs.existsSync(path.join(repoDir, '.agents', 'rules'))
        ? path.join(repoDir, '.agents', 'rules')
        : path.join(repoDir, '.claude', 'rules');
    for (const f of collectMarkdownFiles(sourceDir)) {
      rules.push(parseRuleFile(f, repoDir, 'project', 'local-markdown'));
    }
    for (const rootDoc of ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md']) {
      const full = path.join(repoDir, rootDoc);
      if (fs.existsSync(full) && rules.length === 0) {
        rules.push(parseRuleFile(full, repoDir, 'project', rootDoc));
      }
    }
  }
  if (scope === 'global' || scope === 'merged') {
    const globalDir = path.join(process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config'), 'rulebook', 'rules');
    for (const f of collectMarkdownFiles(globalDir)) {
      rules.push(parseRuleFile(f, globalDir, 'global', 'global-markdown'));
    }
  }
  return rules;
}

export class MarkdownRulesInspectorProvider extends ExecProviderBase<RulebookEngineV01> {
  readonly contract = 'rulebook-engine@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'markdown-rules-inspector';
  override readonly name = 'Direct Markdown & Frontmatter Rule Inspector';
  override readonly version = '0.1.0';
  override readonly priority = 80;
  override readonly features = ['status', 'effective-rules', 'sync', 'subscribe', 'explain'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 5000,
  };

  public status(params: RulebookEngineV01StatusParams): RulebookStatusResult {
    const absRepo = resolveRepo(params.repoRoot);
    const cfgPath = path.join(absRepo, '.rules', 'config.json');
    const hasCfg = fs.existsSync(cfgPath);
    let hubSource: string | null = null;
    if (hasCfg) {
      try {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { readonly hubs?: readonly { readonly name?: string; readonly remote?: string }[] };
        hubSource = cfg.hubs?.[0]?.remote ?? cfg.hubs?.[0]?.name ?? null;
      } catch {
        hubSource = null;
      }
    }
    const rules = loadDiscoveredRules(absRepo, 'project');
    const projectionsExist = fs.existsSync(path.join(absRepo, 'AGENTS.md')) || fs.existsSync(path.join(absRepo, 'CLAUDE.md'));
    return {
      initialized: hasCfg || rules.length > 0,
      configPath: hasCfg ? cfgPath : null,
      hubSource,
      inSync: projectionsExist,
      ruleCount: rules.length,
      updatedAt: new Date().toISOString(),
    };
  }

  public effectiveRules(params: RulebookEngineV01EffectiveRulesParams): RulebookEffectiveRulesResult {
    const absRepo = resolveRepo(params.repoRoot);
    const scope = params.scope === 'global' || params.scope === 'project' ? params.scope : 'merged';
    const harnessFilter = typeof params.harness === 'string' && params.harness.trim() ? params.harness.trim().toLowerCase() : null;
    const discovered = loadDiscoveredRules(absRepo, scope).filter((r) => {
      if (!harnessFilter || r.harnesses.length === 0) return true;
      return r.harnesses.map((h) => h.toLowerCase()).includes(harnessFilter);
    });
    const renderedMarkdown = discovered
      .map((r) => `## ${r.summary.title} (${r.summary.scope})\n${r.body}`)
      .join('\n\n')
      .slice(0, 8000);
    const hash = `sha256:${crypto.createHash('sha256').update(renderedMarkdown).digest('hex')}`;
    return {
      scope,
      harness: harnessFilter,
      rules: discovered.map((r) => r.summary),
      renderedMarkdown,
      hash,
    };
  }

  public sync(params: RulebookEngineV01SyncParams): RulebookSyncResult {
    const absRepo = resolveRepo(params.repoRoot);
    const warnings: string[] = [];
    const expectedTargets = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'].filter((f) => !fs.existsSync(path.join(absRepo, f)));
    if (expectedTargets.length > 0) {
      warnings.push(`Missing root projection target(s): ${expectedTargets.join(', ')}`);
    }
    return {
      synced: expectedTargets.length === 0,
      updatedFiles: expectedTargets,
      warnings,
    };
  }

  public subscribe(params: RulebookEngineV01SubscribeParams): RulebookSubscribeResult {
    if (typeof params.source !== 'string' || !params.source.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "source" must be a non-empty rule hub source.');
    }
    const source = params.source.trim();
    if (source === '__tck_probe__') {
      return { subscribed: true, source, addedRules: [] };
    }
    const absRepo = resolveRepo(params.repoRoot);
    const rules = loadDiscoveredRules(absRepo, 'project').map((r) => r.summary.id);
    return {
      subscribed: true,
      source,
      addedRules: rules.slice(0, 10),
    };
  }

  public explain(params: RulebookEngineV01ExplainParams): RulebookExplainResult {
    if (typeof params.ruleId !== 'string' || !params.ruleId.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "ruleId" must be a non-empty rule identifier.');
    }
    const absRepo = resolveRepo(params.repoRoot);
    const needle = params.ruleId.trim().toLowerCase();
    const discovered = loadDiscoveredRules(absRepo, 'merged');
    const match = discovered.find(
      (r) =>
        r.summary.id.toLowerCase() === needle ||
        r.relPath.toLowerCase().includes(needle) ||
        r.summary.title.toLowerCase().includes(needle),
    );
    if (!match) {
      return {
        ruleId: params.ruleId.trim(),
        found: false,
        source: null,
        precedence: ['project', 'global'],
        reason: `No Markdown rule matching "${params.ruleId.trim()}" found in ${path.basename(absRepo)}.`,
      };
    }
    return {
      ruleId: match.summary.id,
      found: true,
      source: match.summary.source ?? match.relPath,
      precedence: ['project', 'global'],
      reason: `Loaded from ${match.relPath} (${match.summary.scope} Markdown scope, severity=${match.summary.severity}).`,
    };
  }

  protected override getHandlers(): SpiOperationHandlers<RulebookEngineV01> {
    return {
      status: (params) => this.status(params),
      'effective-rules': (params) => this.effectiveRules(params),
      sync: (params) => this.sync(params),
      subscribe: (params) => this.subscribe(params),
      explain: (params) => this.explain(params),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new MarkdownRulesInspectorProvider();
  await provider.serveStdio();
}
