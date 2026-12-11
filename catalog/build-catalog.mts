#!/usr/bin/env node
// Deterministic compiler building the AI-optimized HTTP Framework Data Source into dist/catalog/.
// Generates /.well-known/harness-spi.json, /llms.txt, /llms-full.txt, /openapi.json,
// /v0.1/integrity.json, /v0.1/search-index.json (BM25 + facets), /v0.1/chunks/index.json,
// and all /v0.1/{spec,schemas,contracts,base-objects,patterns,tck,templates}/ artifacts.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBaseObjects } from './src/base-objects.mts';
import { CONTRACTS } from './src/contracts.mts';
import { PATTERNS } from './src/patterns.mts';
import { SCHEMAS } from './src/schemas.mts';
import { KERNEL_TCK } from './src/kernel-tck.mts';
import { TCK_SUITES } from './src/tck.mts';
import { TEMPLATES } from './src/templates.mts';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const OUT = path.join(ROOT, 'dist', 'catalog');
const CATALOG_VERSION = '0.9.0';
const SPI_VERSION = '0.2';

function sha256(str: string): string {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function estimateTokens(value: unknown): number {
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  return Math.max(1, Math.ceil(str.length / 4));
}

function tokenize(text: unknown): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9@._/-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export interface BuildCatalogResult {
  readonly ok: true;
  readonly outDir: string;
  readonly contracts: number;
  readonly baseObjects: number;
  readonly patterns: number;
  readonly schemas: number;
  readonly tckSuites: number;
  readonly templates: number;
  readonly indexedFiles: number;
}

export function buildCatalog(outDir: string = OUT): BuildCatalogResult {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const integrity: Record<string, string> = {};
  const chunks: Array<Record<string, unknown>> = [];
  const searchDocs: Array<{
    chunkId: string;
    kind: string;
    id: string;
    title: string;
    url: string;
    summary: string;
    estimatedTokens: number;
    facets: Record<string, unknown>;
    tokens: string[];
  }> = [];

  const writeArtifact = (relUrlPath: string, content: unknown, { isJson = true }: { readonly isJson?: boolean } = {}) => {
    const cleanRel = relUrlPath.replace(/^\/+/, '');
    const abs = path.join(outDir, cleanRel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const serialized = isJson ? `${JSON.stringify(content, null, 2)}\n` : String(content);
    fs.writeFileSync(abs, serialized, 'utf8');
    const hash = sha256(serialized);
    if (!cleanRel.endsWith('integrity.json') && !cleanRel.endsWith('.well-known/harness-spi.json')) {
      integrity[`/${cleanRel}`] = hash;
    }
    return {
      path: `/${cleanRel}`,
      sha256: hash,
      bytes: Buffer.byteLength(serialized, 'utf8'),
      estimatedTokens: estimateTokens(serialized),
    };
  };

  const baseObjects = buildBaseObjects();

  // 1. Schemas
  const schemaIndex: Array<Record<string, unknown>> = [];
  for (const [id, schema] of Object.entries(SCHEMAS)) {
    const meta = writeArtifact(`/v0.1/schemas/${id}.schema.json`, schema);
    schemaIndex.push({ id, title: schema.title, url: meta.path, sha256: meta.sha256, estimatedTokens: meta.estimatedTokens });
    const text = `${id} ${schema.title} schema ${Object.keys(schema.properties || {}).join(' ')}`;
    searchDocs.push({
      chunkId: `schema:${id}`,
      kind: 'schema',
      id,
      title: schema.title,
      url: meta.path,
      summary: `JSON Schema for ${schema.title}`,
      estimatedTokens: meta.estimatedTokens,
      facets: { kind: 'schema', tags: ['schema', id] },
      tokens: tokenize(text),
    });
    chunks.push({
      chunkId: `schema:${id}`,
      kind: 'schema',
      id,
      url: meta.path,
      sha256: meta.sha256,
      estimatedTokens: meta.estimatedTokens,
      summary: schema.title,
      tags: ['schema', id],
    });
  }
  writeArtifact('/v0.1/schemas/index.json', { spiVersion: SPI_VERSION, items: schemaIndex });

  // 2. Contracts (floating channel endpoint + immutable SemVer revision + versions.json)
  const contractIndex: Array<{
    id: string;
    version: string;
    name: string;
    cardinality: string;
    failMode: string;
    summary: string;
    features: unknown;
    supportedTransports: readonly string[] | undefined;
    tags: readonly string[] | undefined;
    url: string;
    immutableUrl: string;
    versionsUrl: string;
    tckUrl: string;
    estimatedTokens: number;
    sha256: string;
  }> = [];
  for (const contract of CONTRACTS) {
    const rev = contract.version || '1.0.0';
    const slug = contract.id.replace(/\//g, '__');
    const enriched = {
      ...contract,
      spiVersion: SPI_VERSION,
      chunkId: `contract:${contract.id}`,
      estimatedTokens: estimateTokens(contract),
      tckUrl: `/v0.1/tck/${slug}.tck.json`,
      immutableUrl: `/v0.1/contracts/${slug}/${rev}/contract.json`,
      immutableTckUrl: `/v0.1/contracts/${slug}/${rev}/tck.json`,
      versionsUrl: `/v0.1/contracts/${slug}/versions.json`,
    };
    const meta = writeArtifact(`/v0.1/contracts/${slug}.json`, enriched);
    const immMeta = writeArtifact(`/v0.1/contracts/${slug}/${rev}/contract.json`, enriched);
    const rawSuite = TCK_SUITES[contract.id];
    const suite = rawSuite ? { ...rawSuite, version: rev } : null;
    const immTckMeta = suite ? writeArtifact(`/v0.1/contracts/${slug}/${rev}/tck.json`, suite) : null;
    writeArtifact(`/v0.1/contracts/${slug}/versions.json`, {
      spiVersion: SPI_VERSION,
      contract: contract.id,
      latest: rev,
      latestStable: rev.includes('-') ? null : rev,
      versions: [
        {
          version: rev,
          status: contract.status || 'stable',
          trust: 'official',
          contractUrl: immMeta.path,
          contractSha256: immMeta.sha256,
          tckUrl: immTckMeta ? immTckMeta.path : null,
          tckSha256: immTckMeta ? immTckMeta.sha256 : null,
        },
      ],
    });
    contractIndex.push({
      id: contract.id,
      version: rev,
      name: contract.name,
      cardinality: contract.cardinality,
      failMode: contract.failMode,
      summary: contract.summary,
      features: contract.features,
      supportedTransports: contract.supportedTransports,
      tags: contract.tags,
      url: meta.path,
      immutableUrl: immMeta.path,
      versionsUrl: `/v0.1/contracts/${slug}/versions.json`,
      tckUrl: enriched.tckUrl,
      estimatedTokens: meta.estimatedTokens,
      sha256: meta.sha256,
    });
    const text = [
      contract.id,
      contract.name,
      contract.cardinality,
      contract.failMode,
      contract.summary,
      ...(contract.tags || []),
      ...(contract.synonyms || []),
      ...Object.keys(contract.operations || {}),
      ...(contract.features?.required || []),
      ...(contract.features?.optional || []),
      ...(contract.supportedTransports || []),
      ...(contract.events || []).map((e) => `${e.type} ${e.summary || ''}`),
    ].join(' ');
    searchDocs.push({
      chunkId: `contract:${contract.id}`,
      kind: 'contract',
      id: contract.id,
      title: `${contract.name} (${contract.id})`,
      url: meta.path,
      summary: contract.summary,
      estimatedTokens: meta.estimatedTokens,
      facets: {
        kind: 'contract',
        cardinality: contract.cardinality,
        failMode: contract.failMode,
        transports: contract.supportedTransports,
        features: [...(contract.features?.required || []), ...(contract.features?.optional || [])],
        tags: contract.tags,
      },
      tokens: tokenize(text),
    });
    chunks.push({
      chunkId: `contract:${contract.id}`,
      kind: 'contract',
      id: contract.id,
      url: meta.path,
      sha256: meta.sha256,
      estimatedTokens: meta.estimatedTokens,
      summary: contract.summary,
      tags: contract.tags,
    });
  }
  writeArtifact('/v0.1/contracts/index.json', { spiVersion: SPI_VERSION, count: contractIndex.length, items: contractIndex });

  // 3. Base Objects
  const baseIndex: Array<{
    id: string;
    name: string;
    pattern: unknown;
    languages: readonly string[];
    summary: string;
    tags: unknown;
    url: string;
    estimatedTokens: number;
    sha256: string;
  }> = [];
  for (const obj of baseObjects) {
    const enriched = { ...obj, chunkId: `base-object:${obj.id}`, estimatedTokens: estimateTokens(obj) };
    const meta = writeArtifact(`/v0.1/base-objects/${obj.id}.json`, enriched);
    const langs = obj.languages || [];
    const tags = Array.isArray(obj.tags) ? (obj.tags as string[]) : [];
    baseIndex.push({
      id: obj.id,
      name: obj.name,
      pattern: obj.pattern,
      languages: langs,
      summary: obj.summary || '',
      tags,
      url: meta.path,
      estimatedTokens: meta.estimatedTokens,
      sha256: meta.sha256,
    });
    const text = [obj.id, obj.name, String(obj.pattern || ''), obj.summary || '', ...langs, ...tags].join(' ');
    searchDocs.push({
      chunkId: `base-object:${obj.id}`,
      kind: 'base-object',
      id: obj.id,
      title: obj.name,
      url: meta.path,
      summary: obj.summary || '',
      estimatedTokens: meta.estimatedTokens,
      facets: { kind: 'base-object', pattern: obj.pattern, languages: langs, tags },
      tokens: tokenize(text),
    });
    chunks.push({
      chunkId: `base-object:${obj.id}`,
      kind: 'base-object',
      id: obj.id,
      url: meta.path,
      sha256: meta.sha256,
      estimatedTokens: meta.estimatedTokens,
      summary: obj.summary || '',
      tags,
    });
  }
  writeArtifact('/v0.1/base-objects/index.json', { spiVersion: SPI_VERSION, count: baseIndex.length, items: baseIndex });

  // 4. Patterns
  const patternIndex: Array<{
    id: string;
    name: string;
    cardinality: string;
    summary: string;
    tags: readonly string[];
    url: string;
    estimatedTokens: number;
  }> = [];
  for (const pat of PATTERNS) {
    const enriched = { ...pat, chunkId: `pattern:${pat.id}`, estimatedTokens: estimateTokens(pat) };
    const meta = writeArtifact(`/v0.1/patterns/${pat.id}.json`, enriched);
    patternIndex.push({
      id: pat.id,
      name: pat.name,
      cardinality: pat.cardinality,
      summary: pat.summary,
      tags: pat.tags,
      url: meta.path,
      estimatedTokens: meta.estimatedTokens,
    });
    const text = [pat.id, pat.name, pat.cardinality, pat.languageAnalogue, pat.summary, pat.whenToUse, ...pat.tags].join(' ');
    searchDocs.push({
      chunkId: `pattern:${pat.id}`,
      kind: 'pattern',
      id: pat.id,
      title: pat.name,
      url: meta.path,
      summary: pat.summary,
      estimatedTokens: meta.estimatedTokens,
      facets: { kind: 'pattern', cardinality: pat.cardinality, tags: pat.tags },
      tokens: tokenize(text),
    });
    chunks.push({
      chunkId: `pattern:${pat.id}`,
      kind: 'pattern',
      id: pat.id,
      url: meta.path,
      sha256: meta.sha256,
      estimatedTokens: meta.estimatedTokens,
      summary: pat.summary,
      tags: pat.tags,
    });
  }
  writeArtifact('/v0.1/patterns/index.json', { spiVersion: SPI_VERSION, count: patternIndex.length, items: patternIndex });

  // 5. TCK Suites
  const tckIndex: Array<Record<string, unknown>> = [];
  const contractVersionById = Object.fromEntries(CONTRACTS.map((c) => [c.id, c.version || '1.0.0']));
  for (const [contractId, suite] of Object.entries(TCK_SUITES)) {
    const rev = suite.version || contractVersionById[contractId] || '1.0.0';
    const enrichedSuite = { ...suite, spiVersion: SPI_VERSION, version: rev };
    const meta = writeArtifact(`/v0.1/tck/${contractId}.tck.json`, enrichedSuite);
    tckIndex.push({
      contract: contractId,
      version: rev,
      checks: suite.checks.length,
      url: meta.path,
      sha256: meta.sha256,
      estimatedTokens: meta.estimatedTokens,
    });
    searchDocs.push({
      chunkId: `tck:${contractId}`,
      kind: 'tck',
      id: contractId,
      title: `TCK Conformance Suite for ${contractId}`,
      url: meta.path,
      summary: suite.summary,
      estimatedTokens: meta.estimatedTokens,
      facets: { kind: 'tck', contract: contractId, tags: ['tck', 'conformance', 'verify', contractId] },
      tokens: tokenize(`tck conformance verify test ${contractId} ${suite.summary}`),
    });
  }
  writeArtifact('/v0.1/tck/index.json', { spiVersion: SPI_VERSION, count: tckIndex.length, items: tckIndex });
  const kernelTckMeta = writeArtifact('/v0.1/tck/kernel-tck.json', KERNEL_TCK);
  searchDocs.push({
    chunkId: 'tck:kernel',
    kind: 'tck',
    id: 'kernel-tck',
    title: 'Portable Kernel TCK Conformance Fixtures',
    url: kernelTckMeta.path,
    summary: KERNEL_TCK.summary,
    estimatedTokens: kernelTckMeta.estimatedTokens,
    facets: { kind: 'tck', contract: 'kernel', tags: ['tck', 'kernel', 'semver', 'codegen', 'polyglot'] },
    tokens: tokenize(`kernel tck conformance semver binding ndjson pipeline collection ${KERNEL_TCK.summary}`),
  });

  // 6. Templates
  const templateIndex: Array<Record<string, unknown>> = [];
  for (const [id, tpl] of Object.entries(TEMPLATES)) {
    const meta = writeArtifact(`/v0.1/templates/${id}.json`, tpl);
    templateIndex.push({ id, name: tpl.name, summary: tpl.summary, url: meta.path, estimatedTokens: meta.estimatedTokens });
    searchDocs.push({
      chunkId: `template:${id}`,
      kind: 'template',
      id,
      title: tpl.name,
      url: meta.path,
      summary: tpl.summary,
      estimatedTokens: meta.estimatedTokens,
      facets: { kind: 'template', role: id, tags: ['template', 'scaffold', id] },
      tokens: tokenize(`template scaffold construct ${id} ${tpl.name} ${tpl.summary}`),
    });
  }
  writeArtifact('/v0.1/templates/index.json', { spiVersion: SPI_VERSION, count: templateIndex.length, items: templateIndex });

  // 7. Spec metadata
  const rfcPath = path.join(ROOT, 'docs', 'reference', 'rfc-0001.md');
  const rfcMd = fs.existsSync(rfcPath) ? fs.readFileSync(rfcPath, 'utf8') : '# Harness SPI v0.2\n';
  writeArtifact('/v0.1/spec.md', rfcMd, { isJson: false });
  writeArtifact('/v0.1/spec.json', {
    spiVersion: SPI_VERSION,
    catalogVersion: CATALOG_VERSION,
    title: 'RFC-0001: Harness SPI — Open Service Provider Interface',
    accessStack: ['mcp', 'cli', 'http'],
    transports: ['static', 'state', 'exec', 'ipc', 'injected', 'hybrid'],
    cardinalities: ['singleton', 'collection', 'pipeline', 'pubsub'],
    registryRootDefault: '~/.config/harness-spi',
    specMarkdownUrl: '/v0.1/spec.md',
  });

  // 8. Vector-ready chunks manifest & BM25 search index
  writeArtifact('/v0.1/chunks/index.json', {
    spiVersion: SPI_VERSION,
    catalogVersion: CATALOG_VERSION,
    count: chunks.length,
    chunks,
  });

  const avgDocLen =
    searchDocs.length > 0 ? searchDocs.reduce((sum, d) => sum + d.tokens.length, 0) / searchDocs.length : 1;
  const docFreq: Record<string, number> = {};
  for (const doc of searchDocs) {
    for (const tok of new Set(doc.tokens)) {
      docFreq[tok] = (docFreq[tok] || 0) + 1;
    }
  }
  writeArtifact('/v0.1/search-index.json', {
    spiVersion: SPI_VERSION,
    catalogVersion: CATALOG_VERSION,
    algorithm: 'bm25-faceted-v1',
    docCount: searchDocs.length,
    avgDocLen,
    docFreq,
    documents: searchDocs,
  });

  // 9. /openapi.json
  writeArtifact('/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Harness SPI HTTP Base Access API', version: CATALOG_VERSION },
    paths: {
      '/.well-known/harness-spi.json': { get: { summary: 'Root discovery manifest' } },
      '/llms.txt': { get: { summary: 'Compact L0 LLM navigation map' } },
      '/v0.1/search': {
        get: {
          summary: 'AI-optimized lexical BM25 + faceted search',
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' } },
            { name: 'kind', in: 'query', schema: { type: 'string' } },
            { name: 'cardinality', in: 'query', schema: { type: 'string' } },
            { name: 'transport', in: 'query', schema: { type: 'string' } },
            { name: 'lang', in: 'query', schema: { type: 'string' } },
            { name: 'feature', in: 'query', schema: { type: 'string' } },
            { name: 'maxTokens', in: 'query', schema: { type: 'integer' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
          ],
        },
      },
      '/v0.1/bundle': {
        get: {
          summary: 'Single-shot construction bundle (contract + schemas + language base objects + TCK summary)',
          parameters: [
            { name: 'contract', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'version', in: 'query', schema: { type: 'string' } },
            { name: 'role', in: 'query', schema: { enum: ['provider', 'consumer', 'extension-contributor', 'pipeline-guard'] } },
            { name: 'lang', in: 'query', schema: { type: 'string' } },
          ],
        },
      },
      '/v0.1/contracts/{id}.json': {
        get: {
          summary: 'Retrieve canonical contract (supports ?fields= and Accept: text/markdown)',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'fields', in: 'query', schema: { type: 'string' } },
          ],
        },
      },
      '/v0.1/contracts/{id}/versions.json': {
        get: {
          summary: 'List all immutable SemVer revisions published under a compatibility-epoch channel',
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        },
      },
      '/v0.1/contracts/{id}/{semver}/contract.json': {
        get: {
          summary: 'Retrieve immutable SemVer-pinned contract specification',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'semver', in: 'path', required: true, schema: { type: 'string' } },
          ],
        },
      },
      '/v0.1/contracts/{id}/{semver}/tck.json': {
        get: {
          summary: 'Retrieve immutable SemVer-pinned TCK conformance suite',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'semver', in: 'path', required: true, schema: { type: 'string' } },
          ],
        },
      },
      '/v0.1/base-objects/{id}.json': {
        get: {
          summary: 'Retrieve polyglot base object (supports ?lang= and ?fields=)',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'lang', in: 'query', schema: { type: 'string' } },
          ],
        },
      },
      '/v0.1/tck/{contract}.tck.json': { get: { summary: 'Retrieve contract TCK conformance test vectors' } },
      '/v0.1/tck/kernel-tck.json': { get: { summary: 'Retrieve portable Smithy-style golden kernel conformance fixtures' } },
    },
  });

  // 10. /llms.txt & /llms-full.txt
  const llmsTxt = [
    '# Harness SPI — Open Service Provider Interface (v0.2 / TypeScript SDK v0.4)',
    '',
    '> Deterministic Plugin-to-Plugin IoC / DI, Extension Points, Pipelines, IPC, and Typed Events for AI Coding Harnesses.',
    '> Access Stack: MCP / MCP Apps -> Contract-Bound CLI (`harness-spi`) -> HTTP Base Access Model.',
    '',
    '## Discovery & AI Search',
    '- Discovery Manifest: `/.well-known/harness-spi.json`',
    '- OpenAPI Contract: `/openapi.json`',
    '- Faceted BM25 Search: `/v0.1/search?q=<query>&kind=<contract|base-object|pattern|tck|template>&lang=<ts|esm|python|go|bash>`',
    '- Single-Shot Construction Bundle: `/v0.1/bundle?contract=<id>&role=<provider|consumer>&lang=<lang>`',
    '- SHA-256 Integrity Manifest: `/v0.1/integrity.json`',
    '',
    '## Standard Contracts (v0.2)',
    ...contractIndex.map((c) => `- \`${c.id}\` (${c.cardinality}, ${c.failMode}): ${c.summary} — \`${c.url}\``),
    '',
    '## Base Objects',
    ...baseIndex.map((b) => `- \`${b.id}\` (${b.languages.join(', ')}): ${b.summary} — \`${b.url}\``),
    '',
    '## Pluggability Patterns',
    ...patternIndex.map((p) => `- \`${p.id}\` (${p.cardinality}): ${p.summary} — \`${p.url}\``),
    '',
  ].join('\n');
  writeArtifact('/llms.txt', llmsTxt, { isJson: false });
  writeArtifact('/llms-full.txt', [llmsTxt, '---', '', rfcMd].join('\n'), { isJson: false });

  // 11. /v0.1/integrity.json
  const integritySorted: Record<string, string> = {};
  for (const key of Object.keys(integrity).sort()) {
    integritySorted[key] = integrity[key]!;
  }
  const integrityMeta = writeArtifact('/v0.1/integrity.json', {
    spiVersion: SPI_VERSION,
    catalogVersion: CATALOG_VERSION,
    algorithm: 'sha256',
    files: integritySorted,
  });

  // 12. /.well-known/harness-spi.json
  const wellKnown = {
    spiVersion: SPI_VERSION,
    registryId: 'open-harness-spi',
    name: 'Harness SPI Official Framework Catalog',
    catalogVersion: CATALOG_VERSION,
    updatedAt: new Date().toISOString(),
    integrity: {
      algorithm: 'sha256',
      manifestUrl: '/v0.1/integrity.json',
      manifestSha256: integrityMeta.sha256,
    },
    endpoints: {
      llms: '/llms.txt',
      llmsFull: '/llms-full.txt',
      openapi: '/openapi.json',
      spec: '/v0.1/spec.json',
      specMarkdown: '/v0.1/spec.md',
      search: '/v0.1/search',
      searchIndex: '/v0.1/search-index.json',
      bundle: '/v0.1/bundle',
      chunks: '/v0.1/chunks/index.json',
      schemas: '/v0.1/schemas/index.json',
      contracts: '/v0.1/contracts/index.json',
      baseObjects: '/v0.1/base-objects/index.json',
      patterns: '/v0.1/patterns/index.json',
      tck: '/v0.1/tck/index.json',
      kernelTck: '/v0.1/tck/kernel-tck.json',
      templates: '/v0.1/templates/index.json',
    },
    capabilities: {
      cors: true,
      etag: true,
      contentNegotiation: ['application/json', 'text/markdown'],
      fieldProjection: true,
      serverSearch: ['lexical-bm25', 'faceted'],
      offlineSearchIndex: true,
      bundleHydration: true,
      semverRanges: true,
      versionedTck: true,
      preReleaseChannels: true,
      strictTypeScriptSdk: true,
    },
  };
  writeArtifact('/.well-known/harness-spi.json', wellKnown);

  return {
    ok: true,
    outDir,
    contracts: contractIndex.length,
    baseObjects: baseIndex.length,
    patterns: patternIndex.length,
    schemas: schemaIndex.length,
    tckSuites: tckIndex.length,
    templates: templateIndex.length,
    indexedFiles: Object.keys(integritySorted).length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = buildCatalog();
  console.log(JSON.stringify(res, null, 2));
}
