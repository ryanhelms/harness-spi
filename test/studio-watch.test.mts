import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { BuildStudioResult } from '../studio/build-studio.mts';
import {
  AntigravityMcpRefreshStrategy,
  DEFAULT_MCP_SERVER_NAME,
  StudioDevWatcher,
  classifyStudioChange,
  parseWatchCliArgs,
  type McpRefreshResult,
  type McpRefreshStrategy,
  type StudioBuildStrategy,
} from '../studio/watch-studio.mts';

test('classifyStudioChange routes UI, server, both, and unrelated paths accurately', () => {
  assert.equal(classifyStudioChange(['studio/main.ts']), 'ui');
  assert.equal(classifyStudioChange(['./studio/styles.css', 'studio/types.ts']), 'ui');
  assert.equal(classifyStudioChange(['lib/mcp.mts']), 'server');
  assert.equal(classifyStudioChange(['scripts\\harness-spi.mts', 'mcp_config.json']), 'server');
  assert.equal(classifyStudioChange(['studio/main.ts', 'lib/mcp.mts']), 'both');
  assert.equal(classifyStudioChange(['README.md', 'docs/log.md', 'assets/studio.html']), 'ignore');
});

test('parseWatchCliArgs parses flags safely with strict defaults', () => {
  assert.deepEqual(parseWatchCliArgs([]), {
    refreshOnly: false,
    refreshOnUi: false,
    initialBuild: true,
    serverName: DEFAULT_MCP_SERVER_NAME,
    debounceMs: 150,
  });
  assert.deepEqual(
    parseWatchCliArgs(['--refresh-only', '--refresh-on-ui', '--no-initial-build', '--server=custom_srv', '--debounce=300']),
    {
      refreshOnly: true,
      refreshOnUi: true,
      initialBuild: false,
      serverName: 'custom_srv',
      debounceMs: 300,
    },
  );
});

test('StudioDevWatcher executes build & refresh strategies in strict order without unnecessary restarts', async () => {
  const calls: string[] = [];

  const mockBuilder: StudioBuildStrategy = {
    async build(): Promise<BuildStudioResult> {
      calls.push('build');
      return { ok: true, outPath: '/tmp/studio.html', bytes: 1234 };
    },
  };

  const mockRefresher: McpRefreshStrategy = {
    async refresh(serverName: string): Promise<McpRefreshResult> {
      calls.push(`refresh:${serverName}`);
      return { ok: true, statusCode: 200, serverName };
    },
  };

  // 1. UI-only batch rebuilds once and skips MCP restart by default
  const watcher = new StudioDevWatcher({ builder: mockBuilder, refresher: mockRefresher });
  const uiEvent = await watcher.handleChangeBatch(['studio/main.ts', 'studio/styles.css']);
  assert.equal(uiEvent.kind, 'ui');
  assert.equal(uiEvent.built?.bytes, 1234);
  assert.equal(uiEvent.refreshed, undefined);
  assert.deepEqual(calls, ['build']);

  // 2. Server-only batch refreshes MCP server without running esbuild
  calls.length = 0;
  const serverEvent = await watcher.handleChangeBatch(['lib/mcp.mts']);
  assert.equal(serverEvent.kind, 'server');
  assert.equal(serverEvent.built, undefined);
  assert.equal(serverEvent.refreshed?.statusCode, 200);
  assert.deepEqual(calls, [`refresh:${DEFAULT_MCP_SERVER_NAME}`]);

  // 3. Mixed UI + server batch runs build BEFORE refresh
  calls.length = 0;
  const bothEvent = await watcher.handleChangeBatch(['scripts/harness-spi.mts', 'studio/types.ts']);
  assert.equal(bothEvent.kind, 'both');
  assert.deepEqual(calls, ['build', `refresh:${DEFAULT_MCP_SERVER_NAME}`]);

  // 4. Unrelated files are ignored completely
  calls.length = 0;
  const ignoreEvent = await watcher.handleChangeBatch(['assets/studio.html']);
  assert.equal(ignoreEvent.kind, 'ignore');
  assert.deepEqual(calls, []);

  // 5. Optional refreshOnUiBuild restarts MCP server on UI changes too
  calls.length = 0;
  const eagerWatcher = new StudioDevWatcher({
    builder: mockBuilder,
    refresher: mockRefresher,
    refreshOnUiBuild: true,
    serverName: 'custom_srv',
  });
  const eagerEvent = await eagerWatcher.handleChangeBatch(['studio/main.ts']);
  assert.equal(eagerEvent.kind, 'ui');
  assert.equal(eagerEvent.refreshed?.serverName, 'custom_srv');
  assert.deepEqual(calls, ['build', 'refresh:custom_srv']);
});

test('AntigravityMcpRefreshStrategy skips outside Antigravity and POSTs RefreshMcpServers with CSRF header', async () => {
  const noEnvStrategy = new AntigravityMcpRefreshStrategy({});
  const skipped = await noEnvStrategy.refresh();
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);

  let capturedMethod: string | undefined;
  let capturedPath: string | undefined;
  let capturedToken: string | string[] | undefined;
  let capturedBody = '';

  const server = http.createServer((req, res) => {
    capturedMethod = req.method;
    capturedPath = req.url;
    capturedToken = req.headers['x-codeium-csrf-token'];
    req.on('data', (chunk: Buffer) => {
      capturedBody += chunk.toString('utf8');
    });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  try {
    const liveStrategy = new AntigravityMcpRefreshStrategy({
      ANTIGRAVITY_CSRF_TOKEN: 'test-csrf-123',
      ANTIGRAVITY_LS_ADDRESS: `127.0.0.1:${addr.port}`,
    });
    const res = await liveStrategy.refresh('harness-spi_harness-spi');
    assert.equal(res.ok, true);
    assert.equal(res.statusCode, 200);
    assert.equal(capturedMethod, 'POST');
    assert.equal(capturedPath, '/exa.language_server_pb.LanguageServerService/RefreshMcpServers');
    assert.equal(capturedToken, 'test-csrf-123');
    assert.deepEqual(JSON.parse(capturedBody), { serverName: 'harness-spi_harness-spi' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
