#!/usr/bin/env node
// Bundles studio/main.ts + @modelcontextprotocol/ext-apps + studio/styles.css into a single self-contained HTML file
// at assets/studio.html (strict CSP default-src 'none' compatible, served at ui://harness-spi/studio.html).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { refreshAntigravityMcpServer, type McpRefreshResult } from './watch-studio.mts';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export interface BuildStudioOptions {
  readonly refresh?: boolean;
  readonly serverName?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface BuildStudioResult {
  readonly ok: true;
  readonly outPath: string;
  readonly bytes: number;
  readonly refreshed?: McpRefreshResult;
}

export async function buildStudio(opts: BuildStudioOptions = {}): Promise<BuildStudioResult> {
  const css = fs.readFileSync(path.join(ROOT, 'studio', 'styles.css'), 'utf8');
  const bundled = await esbuild.build({
    entryPoints: [path.join(ROOT, 'studio', 'main.ts')],
    bundle: true,
    format: 'esm',
    minify: true,
    write: false,
    platform: 'browser',
    target: ['es2022'],
  });
  const js = bundled.outputFiles[0]?.text ?? '';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Harness SPI Studio</title>
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script type="module">${js.replace(/<\/script>/gi, '<\\/script>')}</script>
</body>
</html>
`;
  const outPath = path.join(ROOT, 'assets', 'studio.html');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');

  const env = opts.env ?? process.env;
  const shouldRefresh = opts.refresh ?? env.HARNESS_SPI_AUTO_REFRESH === '1';
  const refreshed = shouldRefresh
    ? await refreshAntigravityMcpServer({ serverName: opts.serverName, env })
    : undefined;

  return {
    ok: true,
    outPath,
    bytes: Buffer.byteLength(html, 'utf8'),
    ...(refreshed ? { refreshed } : {}),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = await buildStudio({ refresh: process.argv.includes('--refresh') });
  console.log(JSON.stringify(res, null, 2));
}
