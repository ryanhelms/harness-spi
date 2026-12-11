// Thin node:http adapter hosting the portable Web-Standard Fetch catalog handler locally (`harness-spi serve`).
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFsCatalogStore, handleCatalogRequest } from './handler.mts';

const DEFAULT_CATALOG_DIR = path.resolve(fileURLToPath(new URL('../dist/catalog', import.meta.url)));

export interface StartedCatalogServer {
  readonly server: http.Server;
  readonly host: string;
  readonly port: number;
  readonly baseUrl: string;
  readonly wellKnownUrl: string;
  close(): Promise<void>;
}

export function startCatalogServer({
  catalogDir = DEFAULT_CATALOG_DIR,
  host = '127.0.0.1',
  port = 4173,
}: { readonly catalogDir?: string; readonly host?: string; readonly port?: number } = {}): Promise<StartedCatalogServer> {
  const store = createFsCatalogStore(catalogDir);
  const server = http.createServer(async (req, res) => {
    try {
      const origin = `http://${req.headers.host || `${host}:${port}`}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(', '));
      }
      const webReq = new Request(`${origin}${req.url || '/'}`, {
        method: req.method || 'GET',
        headers,
      });
      const webRes = await handleCatalogRequest(webReq, store);
      const headerObj: Record<string, string> = {};
      webRes.headers.forEach((v, k) => {
        headerObj[k] = v;
      });
      res.writeHead(webRes.status, headerObj);
      if (req.method === 'HEAD' || webRes.status === 304 || webRes.status === 204) {
        res.end();
        return;
      }
      const text = await webRes.text();
      res.end(text);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({
        server,
        host,
        port: actualPort,
        baseUrl: `http://${host}:${actualPort}`,
        wellKnownUrl: `http://${host}:${actualPort}/.well-known/harness-spi.json`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}
