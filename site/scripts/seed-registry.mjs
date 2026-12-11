#!/usr/bin/env node
// Builds dist-catalog/ and seeds all Official Core v0.1 artifacts into https://harness-spi.helms.ai
// (R2 immutable blobs + D1 metadata + D1 FTS5 BM25 + Workers AI embeddings -> Vectorize v2).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog } from '../../catalog/build-catalog.mjs';

const SITE_DIR = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const REPO_ROOT = path.resolve(SITE_DIR, '..');

async function main() {
  const targetBase = (process.env.HARNESS_SPI_SEED_URL || 'https://harness-spi.helms.ai').replace(/\/+$/, '');
  const adminToken = (process.env.REGISTRY_ADMIN_TOKEN || '').trim();
  if (!adminToken) {
    console.error('Missing REGISTRY_ADMIN_TOKEN environment variable.');
    process.exit(1);
  }

  const pkgVersion = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;

  // Wait up to 20s for the freshly deployed Worker version to propagate before seeding
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const probe = await fetch(`${targetBase}/.well-known/harness-spi.json`, { signal: AbortSignal.timeout(4000) });
      if (probe.ok) {
        const wk = await probe.json();
        if (wk?.catalogVersion === pkgVersion) break;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 2000));
  }

  const built = buildCatalog(path.join(REPO_ROOT, 'dist', 'catalog'));
  const distDir = built.outDir;
  const searchIdx = JSON.parse(fs.readFileSync(path.join(distDir, 'v0.1', 'search-index.json'), 'utf8'));
  const items = [];

  for (const doc of searchIdx.documents || []) {
    const cleanRel = doc.url.replace(/^\/+/, '');
    const rawContent = fs.readFileSync(path.join(distDir, cleanRel), 'utf8');
    let parsed = {};
    try {
      parsed = JSON.parse(rawContent);
    } catch {
      // non-json
    }
    items.push({
      chunkId: doc.chunkId,
      kind: doc.kind,
      itemId: doc.id,
      namespace: 'core',
      owner: null,
      revision: parsed.version || '1.0.0',
      status: parsed.status || 'stable',
      trust: 'official',
      cardinality: doc.facets?.cardinality || parsed.cardinality || null,
      failMode: doc.facets?.failMode || parsed.failMode || null,
      title: doc.title,
      summary: doc.summary,
      urlPath: doc.url,
      r2Key: cleanRel,
      rawContent,
      transports: doc.facets?.transports || [],
      languages: doc.facets?.languages || [],
      features: doc.facets?.features || [],
      tags: doc.facets?.tags || [],
      synonyms: parsed.synonyms || [],
      searchText: (doc.tokens || []).join(' '),
      sourceDomain: null,
      embed: true,
    });
  }

  const rawBlobs = [];
  for (const rel of ['openapi.json', 'v0.1/spec.json', 'v0.1/spec.md']) {
    const full = path.join(distDir, rel);
    if (fs.existsSync(full)) {
      rawBlobs.push({ r2Key: rel, content: fs.readFileSync(full, 'utf8') });
    }
  }

  const resp = await fetch(`${targetBase}/api/v0.1/admin/seed`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ items, rawBlobs }),
  });
  const out = await resp.json();
  console.log(JSON.stringify({ status: resp.status, target: targetBase, ...out }, null, 2));
  if (!resp.ok || !out.ok) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
