// Shared zero-dep BM25 + Faceted Search, Selective Field/Lang Hydration, and Markdown Renderer.
// Used identically by the Web-Standard HTTP server AND the thin client's offline search fallback.

export function tokenizeQuery(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9@._/-]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

export function searchCatalogIndex(
  index,
  {
    q = '',
    kind = null,
    cardinality = null,
    transport = null,
    lang = null,
    feature = null,
    tag = null,
    maxTokens = null,
    limit = 10,
  } = {},
) {
  if (!index || !Array.isArray(index.documents)) {
    return { ok: false, error: 'Invalid search index', results: [] };
  }
  const qTokens = tokenizeQuery(q);
  const k1 = 1.5;
  const b = 0.75;
  const N = Math.max(1, index.docCount || index.documents.length);
  const avgdl = Math.max(1, index.avgDocLen || 10);
  const dfMap = index.docFreq || {};

  const scored = [];
  for (const doc of index.documents) {
    const f = doc.facets || {};
    if (kind && doc.kind !== kind) continue;
    if (cardinality && f.cardinality !== cardinality) continue;
    if (transport && !(f.transports || []).includes(transport)) continue;
    if (lang && !(f.languages || []).includes(lang)) continue;
    if (feature && !(f.features || []).includes(feature)) continue;
    if (tag && !(f.tags || []).includes(tag)) continue;

    let score = 0;
    if (qTokens.length === 0) {
      // Pure facet browse: prioritize contracts, then patterns, then base-objects
      const kindWeight = { contract: 5, 'base-object': 4, pattern: 3, template: 2, tck: 2, schema: 1 };
      score = kindWeight[doc.kind] || 1;
    } else {
      const tf = new Map();
      for (const tok of doc.tokens || []) {
        tf.set(tok, (tf.get(tok) || 0) + 1);
      }
      const dl = Math.max(1, (doc.tokens || []).length);
      for (const qt of qTokens) {
        const freq = tf.get(qt) || 0;
        if (freq > 0) {
          const df = dfMap[qt] || 1;
          const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
          score += idf * ((freq * (k1 + 1)) / (freq + k1 * (1 - b + (b * dl) / avgdl)));
        }
        // Prefix / substring boost on id, title, and tags for exact contract/base-object lookups
        if (String(doc.id).toLowerCase().includes(qt)) score += 3.5;
        if (String(doc.title).toLowerCase().includes(qt)) score += 1.5;
        if ((f.tags || []).some((t) => String(t).toLowerCase().includes(qt))) score += 1.0;
      }
      if (score <= 0) continue;
    }

    scored.push({
      chunkId: doc.chunkId,
      kind: doc.kind,
      id: doc.id,
      title: doc.title,
      url: doc.url,
      summary: doc.summary,
      estimatedTokens: doc.estimatedTokens,
      facets: f,
      score: Number(score.toFixed(4)),
    });
  }

  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  const maxResults = Math.max(1, Math.min(50, Number(limit) || 10));
  const budget = maxTokens ? Math.max(100, Number(maxTokens)) : null;
  const final = [];
  let tokenTotal = 0;
  for (const item of scored) {
    if (final.length >= maxResults) break;
    if (budget && final.length > 0 && tokenTotal + item.estimatedTokens > budget) continue;
    final.push(item);
    tokenTotal += item.estimatedTokens || 0;
  }

  return {
    ok: true,
    query: q,
    filters: { kind, cardinality, transport, lang, feature, tag, maxTokens: budget },
    totalMatches: scored.length,
    returned: final.length,
    estimatedTokensTotal: tokenTotal,
    results: final,
  };
}

export function projectFields(obj, fieldsCsv) {
  if (!fieldsCsv || !obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const fields = String(fieldsCsv)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (fields.length === 0) return obj;
  const out = {};
  // Always keep id & spiVersion when present for contract binding safety
  if (obj.id !== undefined) out.id = obj.id;
  if (obj.spiVersion !== undefined) out.spiVersion = obj.spiVersion;
  for (const f of fields) {
    if (Object.prototype.hasOwnProperty.call(obj, f)) {
      out[f] = obj[f];
    }
  }
  return out;
}

export function filterBaseObjectLang(obj, lang) {
  if (!lang || !obj || typeof obj !== 'object' || !obj.implementations) return obj;
  const reqLangs = String(lang)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (reqLangs.length === 0) return obj;
  const filtered = {};
  for (const l of reqLangs) {
    if (obj.implementations[l]) filtered[l] = obj.implementations[l];
  }
  return {
    ...obj,
    languages: Object.keys(filtered),
    implementations: filtered,
  };
}

export function renderArtifactAsMarkdown(urlPath, data) {
  if (typeof data === 'string') return data;
  if (!data || typeof data !== 'object') return String(data);

  if (urlPath.startsWith('/v0.1/contracts/') && data.operations) {
    const lines = [
      `# Contract: \`${data.id}\` — ${data.name}`,
      '',
      `- **Cardinality:** \`${data.cardinality}\` | **Fail Mode:** \`${data.failMode}\``,
      `- **Transports:** ${(data.supportedTransports || []).map((t) => `\`${t}\``).join(', ')}`,
      `- **Required Features:** ${(data.features?.required || []).map((f) => `\`${f}\``).join(', ') || 'none'}`,
      `- **Optional Features:** ${(data.features?.optional || []).map((f) => `\`${f}\``).join(', ') || 'none'}`,
      '',
      data.summary || '',
      '',
      '## Operations',
    ];
    for (const [opName, op] of Object.entries(data.operations || {})) {
      lines.push(`- \`${opName}\` (${op.required ? 'required' : 'optional'}): ${op.summary}`);
    }
    if (Array.isArray(data.events) && data.events.length > 0) {
      lines.push('', '## Events');
      for (const ev of data.events) lines.push(`- \`${data.id}/${ev.type}\`: ${ev.summary}`);
    }
    if (data.aiHints?.constructorRecipe) {
      lines.push('', '## AI Constructor Recipe', data.aiHints.constructorRecipe);
    }
    return `${lines.join('\n')}\n`;
  }

  if (urlPath.startsWith('/v0.1/base-objects/') && data.implementations) {
    const lines = [`# Base Object: \`${data.id}\` — ${data.name}`, '', data.summary || '', ''];
    for (const [lang, impl] of Object.entries(data.implementations)) {
      lines.push(`## ${lang} (\`${impl.filename}\`)`, '', `\`\`\`${lang === 'esm' ? 'js' : lang}`, impl.code.trimEnd(), '```', '');
    }
    return `${lines.join('\n')}\n`;
  }

  return `# ${data.title || data.name || data.id || urlPath}\n\n\`\`\`json\n${JSON.stringify(data, null, 2)}\n\`\`\`\n`;
}

export function buildConstructionBundle(loadJson, { contractId, role = 'provider', lang = 'esm', transport = 'exec' }) {
  const contract = loadJson(`/v0.1/contracts/${contractId}.json`);
  if (!contract) return { ok: false, error: `Unknown contract "${contractId}"` };
  const tck = loadJson(`/v0.1/tck/${contractId}.tck.json`);
  const template = loadJson(`/v0.1/templates/${role}.json`) || loadJson('/v0.1/templates/provider.json');

  const baseObjectIds = new Set();
  if (role === 'consumer') {
    baseObjectIds.add('spi-container-lite');
    baseObjectIds.add('spi-container-full');
    if (contract.cardinality === 'collection') baseObjectIds.add('collection-extension');
    else if (contract.cardinality === 'pipeline') baseObjectIds.add('pipeline-middleware');
    else baseObjectIds.add('singleton-consumer');
  } else if (role === 'extension-contributor') {
    baseObjectIds.add('collection-extension');
  } else if (role === 'pipeline-guard') {
    baseObjectIds.add('pipeline-middleware');
    baseObjectIds.add('singleton-provider');
  } else {
    baseObjectIds.add('singleton-provider');
    if (transport === 'ipc' || transport === 'hybrid') baseObjectIds.add('wire-codec');
  }
  if (Array.isArray(contract.events) && contract.events.length > 0) {
    baseObjectIds.add('event-pubsub');
  }

  const baseObjects = {};
  for (const id of baseObjectIds) {
    const raw = loadJson(`/v0.1/base-objects/${id}.json`);
    if (!raw) continue;
    // Keep requested language (fallback to esm/json if requested lang not available on that base object)
    const filtered = filterBaseObjectLang(raw, lang);
    baseObjects[id] = Object.keys(filtered.implementations || {}).length > 0 ? filtered : raw;
  }

  const schemas = {
    capabilities: loadJson('/v0.1/schemas/capabilities.schema.json'),
    providerDescriptor: loadJson('/v0.1/schemas/provider-descriptor.schema.json'),
    wireEnvelope: loadJson('/v0.1/schemas/wire-envelope.schema.json'),
  };

  return {
    ok: true,
    spiVersion: '0.1',
    bundleType: 'plugin-construction-bundle',
    request: { contract: contractId, role, lang, transport },
    contract,
    template,
    baseObjects,
    schemas,
    tckSummary: tck
      ? { contract: tck.contract, checks: tck.checks.length, requiredFeatures: tck.requiredFeatures, tckUrl: `/v0.1/tck/${contractId}.tck.json` }
      : null,
  };
}
