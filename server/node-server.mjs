// Thin node:http adapter hosting the portable Web-Standard Fetch catalog handler locally (`harness-spi serve`).
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFsCatalogStore, handleCatalogRequest } from './handler.mjs';

const DEFAULT_CATALOG_DIR = path.resolve(fileURLToPath(new URL('../dist/catalog', import.meta.url)));

export function startCatalogServer({
  catalogDir = DEFAULT_CATALOG_DIR,
  host = '127.0.0.1',
  port = 4173,
} = {}) {
  const store = createFsCatalogStore(catalogDir);
  const server = http.createServer(async (req, res) => {
    try {
      const origin = `http://${req.headers.host || `${host}:${port}`}`;
      const webReq = new Request(`${origin}${req.url || '/'}`, {
        method: req.method || 'GET',
        headers: req.headers,
      });
      const webRes = await handleCatalogRequest(webReq, store);
      const headerObj = {};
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
      res.end(JSON.stringify({ ok: false, error: err.message }));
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
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
