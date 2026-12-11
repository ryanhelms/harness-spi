#!/usr/bin/env node
// Example Unix domain socket (0600) NDJSON IPC provider implementing harness-discovery@1 in strict TypeScript.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export interface ExampleUnixServerHandle {
  readonly socketPath: string;
  readonly server: net.Server;
  close(): Promise<void>;
}

export function startExampleUnixDiscoveryServer(
  socketPath: string,
  { providerId = 'example-unix-ipc-discovery', env = process.env }: { readonly providerId?: string; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<ExampleUnixServerHandle> {
  const home = path.resolve(env.HOME || os.homedir());
  const harnesses = {
    claude: { configDir: path.join(home, '.claude'), adapter: 'claude' },
    codex: { configDir: path.join(home, '.codex'), adapter: 'codex' },
    windsurf: { configDir: path.join(home, '.codeium', 'windsurf'), adapter: 'windsurf' },
  };

  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);

  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let req: { id?: string; op?: string };
        try {
          req = JSON.parse(line) as { id?: string; op?: string };
        } catch {
          continue;
        }
        const reply = (payload: Record<string, unknown>) =>
          sock.write(`${JSON.stringify({ spi: '0.2', id: req.id, provider: providerId, ...payload })}\n`);
        if (req.op === 'spi.ping') reply({ ok: true, result: { pong: true } });
        else if (req.op === 'detect') reply({ ok: true, result: { detectedIds: ['claude', 'windsurf'], harnesses } });
        else if (req.op === 'resolve-homes') {
          reply({ ok: true, result: { homes: Object.fromEntries(Object.entries(harnesses).map(([k, v]) => [k, v.configDir])) } });
        } else {
          reply({ ok: false, error: { code: 'UNSUPPORTED_OP', message: `Unsupported op: ${req.op}`, retryable: false } });
        }
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(socketPath, () => {
      try {
        fs.chmodSync(socketPath, 0o600);
      } catch {
        // ignore
      }
      resolve({
        socketPath,
        server,
        close: () =>
          new Promise<void>((r) =>
            server.close(() => {
              try {
                fs.unlinkSync(socketPath);
              } catch {
                // ignore
              }
              r();
            }),
          ),
      });
    });
  });
}
