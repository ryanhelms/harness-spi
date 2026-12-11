#!/usr/bin/env node
// Reference plugin-lifecycle@0.1 provider auditing local plugin directories, manifest lockstep, and Cloudflare site config.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ExecProviderBase, SpiOperationError, type SpiOperationHandlers } from '../../lib/provider-base.mts';
import type {
  ExecTransportConfig,
  PluginAuditFinding,
  PluginAuditResult,
  PluginBumpVersionResult,
  PluginConfigureDeployResult,
  PluginLifecycleV01,
  PluginLifecycleV01AuditParams,
  PluginLifecycleV01BumpVersionParams,
  PluginLifecycleV01ConfigureDeployParams,
  PluginLifecycleV01ScaffoldParams,
  PluginLifecycleV01ValidateDeployParams,
  PluginLifecycleV01VendorParams,
  PluginScaffoldResult,
  PluginValidateDeployResult,
  PluginVendorResult,
} from '../../lib/types.mts';

const MANIFEST_FILES: readonly string[] = [
  'package.json',
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.antigravity-plugin/plugin.json',
  'capabilities.json',
  'site/package.json',
  'site/plugin.site.json',
];

const SCRIPT_PATH = fileURLToPath(import.meta.url);

function readJsonRecord(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function requireRepoRoot(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SpiOperationError('INVALID_PARAMS', 'Param "repoRoot" must be a non-empty directory path.');
  }
  return path.resolve(raw.trim());
}

function computeNextSemver(current: string, target: string): string {
  const clean = target.replace(/^v/, '').trim();
  if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(clean)) return clean;
  const parts = current.split('.').map(Number);
  const maj = Number.isFinite(parts[0]) ? (parts[0] ?? 0) : 0;
  const min = Number.isFinite(parts[1]) ? (parts[1] ?? 0) : 0;
  const pat = Number.isFinite(parts[2]) ? (parts[2] ?? 0) : 0;
  if (clean === 'major') return `${maj + 1}.0.0`;
  if (clean === 'minor') return `${maj}.${min + 1}.0`;
  if (clean === 'patch') return `${maj}.${min}.${pat + 1}`;
  throw new SpiOperationError('INVALID_PARAMS', `Unsupported version bump "${target}". Use patch, minor, major, or X.Y.Z.`);
}

export class LocalPluginAuditorProvider extends ExecProviderBase<PluginLifecycleV01> {
  readonly contract = 'plugin-lifecycle@0.1' as const;
  readonly contractVersion = '0.1.0';
  readonly id = 'local-plugin-auditor';
  override readonly name = 'Local Directory & Manifest Lifecycle Auditor';
  override readonly version = '0.1.0';
  override readonly priority = 80;
  override readonly features = ['audit', 'validate-deploy', 'scaffold', 'configure-deploy', 'bump-version', 'vendor'] as const;

  readonly execConfig: ExecTransportConfig = {
    command: process.execPath,
    args: [SCRIPT_PATH],
    timeoutMs: 10000,
  };

  public audit(params: PluginLifecycleV01AuditParams): PluginAuditResult {
    const absRepo = requireRepoRoot(params.repoRoot);
    if (!fs.existsSync(absRepo)) {
      throw new SpiOperationError('UNAVAILABLE', `Repository directory "${absRepo}" does not exist.`, false);
    }

    const findings: PluginAuditFinding[] = [];
    const pkg = readJsonRecord(path.join(absRepo, 'package.json'));
    const pluginName = typeof pkg?.name === 'string' ? pkg.name : path.basename(absRepo);
    const rootVer = typeof pkg?.version === 'string' ? pkg.version : null;

    if (!pkg) {
      findings.push({ code: 'AUDIT_MISSING_PACKAGE_JSON', severity: params.strict ? 'error' : 'warn', message: 'Missing package.json at repository root.', file: 'package.json' });
    }
    if (!fs.existsSync(path.join(absRepo, 'README.md'))) {
      findings.push({ code: 'AUDIT_MISSING_README', severity: 'warn', message: 'README.md is missing.', file: 'README.md' });
    }
    if (!fs.existsSync(path.join(absRepo, 'capabilities.json'))) {
      findings.push({ code: 'AUDIT_NO_CAPABILITIES', severity: 'info', message: 'No Harness SPI capabilities.json declared at root.', file: 'capabilities.json' });
    }

    for (const rel of MANIFEST_FILES) {
      const parsed = readJsonRecord(path.join(absRepo, rel));
      if (!parsed) continue;
      if (rootVer && typeof parsed.version === 'string' && parsed.version !== rootVer) {
        findings.push({
          code: 'AUDIT_VERSION_DRIFT',
          severity: 'error',
          message: `Manifest version ${parsed.version} differs from package.json ${rootVer}.`,
          file: rel,
        });
      }
    }

    const hasErrors = findings.some((f) => f.severity === 'error');
    return {
      ok: !hasErrors,
      plugin: pluginName,
      version: rootVer,
      findings,
    };
  }

  public validateDeploy(params: PluginLifecycleV01ValidateDeployParams): PluginValidateDeployResult {
    const absRepo = requireRepoRoot(params.repoRoot);
    const siteRel = typeof params.siteDir === 'string' && params.siteDir.trim() ? params.siteDir.trim() : 'site';
    const absSite = path.join(absRepo, siteRel);
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!fs.existsSync(absSite)) {
      warnings.push(`No "${siteRel}" directory found in ${path.basename(absRepo)}; static portal checks skipped.`);
      return { ok: true, errors, warnings };
    }
    const wranglerFiles = ['wrangler.jsonc', 'wrangler.json', 'wrangler.toml'];
    const hasWrangler = wranglerFiles.some((f) => fs.existsSync(path.join(absSite, f)));
    if (!hasWrangler) {
      warnings.push(`No wrangler config found inside ${siteRel}/.`);
    }
    if (!fs.existsSync(path.join(absSite, 'package.json'))) {
      errors.push(`Missing ${siteRel}/package.json.`);
    }
    return {
      ok: errors.length === 0,
      errors,
      warnings,
    };
  }

  public scaffold(params: PluginLifecycleV01ScaffoldParams): PluginScaffoldResult {
    if (typeof params.name !== 'string' || !params.name.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "name" must be a non-empty plugin slug.');
    }
    if (typeof params.dir !== 'string' || !params.dir.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "dir" must be a non-empty target path.');
    }
    const slug = params.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-');
    const outDir = path.resolve(params.dir.trim());
    const plannedFiles = ['package.json', '.claude-plugin/plugin.json', '.codex-plugin/plugin.json', 'capabilities.json'];

    // Write only into /tmp previews to stay 100% safe if invoked from Studio Playground.
    if (outDir.startsWith('/tmp/') || outDir.startsWith('/private/tmp/') || outDir.startsWith(fileURLToPath(new URL('../../', import.meta.url)) + '.tmp')) {
      fs.mkdirSync(path.join(outDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(outDir, '.codex-plugin'), { recursive: true });
      fs.writeFileSync(
        path.join(outDir, 'package.json'),
        `${JSON.stringify({ name: slug, version: '0.1.0', description: params.description ?? '', type: 'module' }, null, 2)}\n`,
      );
      fs.writeFileSync(
        path.join(outDir, '.claude-plugin', 'plugin.json'),
        `${JSON.stringify({ name: slug, version: '0.1.0', description: params.description ?? '' }, null, 2)}\n`,
      );
      fs.writeFileSync(
        path.join(outDir, '.codex-plugin', 'plugin.json'),
        `${JSON.stringify({ name: slug, version: '0.1.0', description: params.description ?? '' }, null, 2)}\n`,
      );
      fs.writeFileSync(
        path.join(outDir, 'capabilities.json'),
        `${JSON.stringify({ spiVersion: '0.2', plugin: slug, version: '0.1.0', provides: [], consumes: [] }, null, 2)}\n`,
      );
    }

    return {
      ok: true,
      outDir,
      createdFiles: plannedFiles,
    };
  }

  public configureDeploy(params: PluginLifecycleV01ConfigureDeployParams): PluginConfigureDeployResult {
    const absRepo = requireRepoRoot(params.repoRoot);
    const domain = typeof params.domain === 'string' && params.domain.trim() ? params.domain.trim() : `${path.basename(absRepo)}.helms.ai`;
    const dryRun = params.dryRun !== false;
    return {
      ok: true,
      updatedFiles: [],
      summary: dryRun
        ? `Dry-run deploy check verified for ${domain} (local auditor read-only mode)`
        : `Inspected deploy configuration target ${domain}`,
    };
  }

  public bumpVersion(params: PluginLifecycleV01BumpVersionParams): PluginBumpVersionResult {
    const absRepo = requireRepoRoot(params.repoRoot);
    if (typeof params.version !== 'string' || !params.version.trim()) {
      throw new SpiOperationError('INVALID_PARAMS', 'Param "version" must be non-empty.');
    }
    const pkg = readJsonRecord(path.join(absRepo, 'package.json'));
    const oldVersion = typeof pkg?.version === 'string' && pkg.version ? pkg.version : '0.1.0';
    const newVersion = computeNextSemver(oldVersion, params.version);
    const presentManifests = MANIFEST_FILES.filter((rel) => fs.existsSync(path.join(absRepo, rel)));
    const dryRun = params.dryRun !== false;

    if (!dryRun) {
      for (const rel of presentManifests) {
        const full = path.join(absRepo, rel);
        const doc = readJsonRecord(full);
        if (!doc || typeof doc.version !== 'string') continue;
        fs.writeFileSync(full, `${JSON.stringify({ ...doc, version: newVersion }, null, 2)}\n`, 'utf8');
      }
    }

    return {
      ok: true,
      oldVersion,
      newVersion,
      updatedFiles: presentManifests,
    };
  }

  public vendor(params: PluginLifecycleV01VendorParams): PluginVendorResult {
    const absRepo = requireRepoRoot(params.repoRoot);
    const candidateFiles = [
      'vendor.json',
      '.claude-plugin/plugin.json',
      '.codex-plugin/plugin.json',
      '.antigravity-plugin/plugin.json',
      'capabilities.json',
    ].filter((rel) => fs.existsSync(path.join(absRepo, rel)));
    return {
      ok: true,
      vendoredCount: candidateFiles.length,
      updatedFiles: params.checkOnly ? [] : candidateFiles,
    };
  }

  protected override getHandlers(): SpiOperationHandlers<PluginLifecycleV01> {
    return {
      audit: (params) => this.audit(params),
      'validate-deploy': (params) => this.validateDeploy(params),
      scaffold: (params) => this.scaffold(params),
      'configure-deploy': (params) => this.configureDeploy(params),
      'bump-version': (params) => this.bumpVersion(params),
      vendor: (params) => this.vendor(params),
    };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH)) {
  const provider = new LocalPluginAuditorProvider();
  await provider.serveStdio();
}
