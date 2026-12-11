// Harness SPI Studio — SEP-1865 MCP App built with @modelcontextprotocol/ext-apps in strict TypeScript.
// Strictly uses app.callServerTool() for all server/HTTP operations (CSP default-src 'none').
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  BaseObjectImplementation,
  ContractOperationSpec,
  ContractSpecification,
  SearchResultItem,
  StudioCatalogSourceInfo,
  StudioComparisonRun,
  StudioContractSummary,
  StudioHostContext,
  StudioOperationSchema,
  StudioOutputDiff,
  StudioProviderSummary,
  StudioState,
  StudioTab,
  StudioTckCheck,
  StudioToolInputParams,
  StudioToolMap,
  StudioToolName,
  StudioToolPayload,
  StudioToolResultParams,
  StudioVoicePreviewOutput,
} from './types.ts';

const app = new App({ name: 'Harness SPI Studio', version: '0.8.0' }, {});

let historySeq = 1;

const state: StudioState = {
  tab: 'explorer',
  focusContract: 'harness-discovery@1',
  catalog: null,
  contractDetail: null,
  contractCache: {},
  baseObjectDetail: null,
  baseObjectLang: 'ts',
  searchQuery: '',
  searchResults: null,
  providers: null,
  explain: null,
  explainRange: '',
  playgroundContract: 'harness-discovery@1',
  playgroundOp: 'detect',
  playgroundProvider: 'auto',
  playgroundRange: '',
  playgroundParamsText: JSON.stringify({ scope: 'global' }, null, 2),
  playgroundParamsError: null,
  playgroundUseMock: false,
  playgroundMockText: JSON.stringify(
    { detectedIds: ['claude', 'codex'], harnesses: { claude: { configDir: '~/.claude', adapter: 'claude' } }, updatedAt: null },
    null,
    2,
  ),
  playgroundCompareIds: [],
  playgroundValidateOutput: true,
  playgroundLastRun: null,
  playgroundPrevRun: null,
  playgroundComparison: null,
  playgroundHistory: [],
  constructForm: { contract: 'harness-discovery@1', role: 'provider', lang: 'ts', transport: 'exec', pluginName: '' },
  constructPlan: null,
  tckContract: 'harness-discovery@1',
  tckProvider: '',
  tckResult: null,
  eventResult: null,
  hostCaps: undefined,
  statusMsg: '',
  loading: false,
};

function esc(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setStatus(msg: string): void {
  state.statusMsg = msg;
  render();
}

function isStudioTab(val: unknown): val is StudioTab {
  return val === 'explorer' || val === 'graph' || val === 'playground' || val === 'constructor' || val === 'tck';
}

function sampleParamsForOp(contractId: string, opName: string, opDef?: ContractOperationSpec): Record<string, unknown> {
  if (contractId === 'harness-discovery@1') {
    if (opName === 'detect') return { scope: 'global' };
    if (opName === 'resolve-homes') return {};
    if (opName === 'get-harness') return { id: 'claude' };
    if (opName === 'scan') return { scope: 'global' };
  }
  if (contractId === 'policy-guard@1') {
    if (opName === 'evaluate-command') return { command: 'git status', cwd: '.', harness: 'claude' };
    if (opName === 'evaluate-network') return { url: 'https://example.com', method: 'GET', harness: 'claude' };
    if (opName === 'evaluate-file-write') return { path: 'README.md', harness: 'claude' };
  }
  if (contractId === 'context-provider@1' && opName === 'collect') {
    return { repoRoot: '.', harness: 'claude', maxTokens: 1500 };
  }
  if (contractId === 'agent-messaging@1') {
    if (opName === 'status') return {};
    if (opName === 'send') return { to: '__tck_probe__', body: 'Hello from Harness SPI Studio Playground' };
    if (opName === 'inbox') return { limit: 20 };
    if (opName === 'rooms') return { includeArchived: false, limit: 20 };
    if (opName === 'peers') return { status: 'online', limit: 50 };
    if (opName === 'ack') return { messageId: 'tck-msg-1', status: 'handled' };
    if (opName === 'webhook-verify') {
      return {
        payload: '{"event":"ping"}',
        signature: 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
        timestamp: '1700000000',
        maxSkewSeconds: 300,
      };
    }
  }
  if (contractId === 'rulebook-engine@0.1') {
    if (opName === 'status') return { repoRoot: '.' };
    if (opName === 'effective-rules') return { repoRoot: '.', harness: 'claude', scope: 'merged' };
    if (opName === 'sync') return { repoRoot: '.', checkOnly: true };
    if (opName === 'subscribe') return { source: '__tck_probe__', repoRoot: '.' };
    if (opName === 'explain') return { ruleId: 'strict-typescript', repoRoot: '.' };
  }
  if (contractId === 'secret-provider@0.1') {
    if (opName === 'resolve-env') return { names: ['__TCK_PROBE_SECRET__'], namespace: 'ci' };
    if (opName === 'list-names') return {};
    if (opName === 'provision') return { names: ['__TCK_PROBE_SECRET__'], target: '__tck_probe__', dryRun: true };
    if (opName === 'health') return {};
  }
  if (contractId === 'dlp-sanitizer@0.1') {
    if (opName === 'scan-payload') {
      return {
        text: 'Deployment notification for ops-oncall@example.com on host 10.24.0.12 (password=${VAULT_PASS})',
        payload: { actor: 'devops@example.com', service: 'harness-spi', env: 'staging' },
        direction: 'egress',
        channel: 'cli',
        failOnSeverity: 'high',
      };
    }
    if (opName === 'redact-payload') {
      return {
        text: 'Notify devops@example.com after verification at https://status.example.com.',
        payload: { contact: 'ops-oncall@example.org', service: 'harness-spi' },
        replacement: '[REDACTED]',
        direction: 'egress',
        channel: 'cli',
      };
    }
  }
  if (contractId === 'agent-invocation@0.1') {
    if (opName === 'list-targets') return { harness: null, includeUnavailable: true };
    if (opName === 'invoke-turn') return { prompt: 'TCK health ping', cwd: '.', readOnly: true, timeoutMs: 5000 };
    if (opName === 'fanout') return { targets: ['default'], prompt: 'TCK fanout ping', cwd: '.', readOnly: true, timeoutMs: 5000, maxConcurrency: 2 };
    if (opName === 'list-sessions') return { limit: 10 };
  }
  if (contractId === 'plugin-lifecycle@0.1') {
    if (opName === 'audit') return { repoRoot: '.', strict: false };
    if (opName === 'scaffold') {
      return {
        name: 'sample-plugin',
        dir: '/tmp/harness-spi-scaffold-preview',
        template: 'minimal',
        description: 'Sample scaffold validation preview',
      };
    }
    if (opName === 'validate-deploy') return { repoRoot: '.' };
    if (opName === 'configure-deploy') return { repoRoot: '.', dryRun: true };
    if (opName === 'bump-version') return { repoRoot: '.', version: 'patch', dryRun: true };
    if (opName === 'vendor') return { repoRoot: '.', checkOnly: true };
  }
  if (contractId === 'harness-catalog@1') {
    if (opName === 'list-definitions') return {};
  }
  if (contractId === 'voice-profile@0.1') {
    if (opName === 'get-profile') return {};
    if (opName === 'render-directives') {
      return {
        audience: 'software engineers',
        channel: 'cli',
        task: 'explain how to verify and roll back a failed production deployment',
        intensity: 1.0,
      };
    }
    if (opName === 'transform-text') {
      return {
        text: 'Prior to commencing the deployment procedure, it is important to note that personnel must utilize the verification script in order to ascertain whether the configuration was validated properly — because in the event that any check fails, the rollback pipeline will be automatically triggered to facilitate rapid remediation.',
        audience: 'developers',
        contentType: 'procedural',
      };
    }
    if (opName === 'audit-text') {
      return {
        text: 'Please be advised that at this point in time personnel are required to utilize the verification script prior to commencing a deployment, and could potentially circle back later to conduct an evaluation of the remediation.',
        contentType: 'procedural',
      };
    }
  }
  const inputSchema = opDef?.inputSchema as StudioOperationSchema | undefined;
  const props = inputSchema?.properties || {};
  const required = inputSchema?.required || [];
  const sample: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(props)) {
    if (def?.default !== undefined) sample[k] = def.default;
    else if (Array.isArray(def?.enum) && def.enum.length > 0) sample[k] = def.enum[0];
    else if (required.includes(k)) {
      const t = Array.isArray(def?.type) ? def.type[0] : def?.type;
      if (t === 'boolean') sample[k] = true;
      else if (t === 'number' || t === 'integer') sample[k] = 1;
      else if (t === 'array') sample[k] = [];
      else if (t === 'object') sample[k] = {};
      else sample[k] = `sample-${k}`;
    }
  }
  return sample;
}

function sampleOutputForOp(contractId: string, opName: string, opDef?: ContractOperationSpec): Record<string, unknown> {
  if (contractId === 'harness-discovery@1') {
    if (opName === 'detect') {
      return {
        detectedIds: ['claude', 'cursor'],
        harnesses: {
          claude: { configDir: '~/.claude', adapter: 'claude' },
          cursor: { configDir: '~/.cursor', adapter: 'cursor' },
        },
        updatedAt: null,
      };
    }
    if (opName === 'resolve-homes') return { homes: { claude: '~/.claude', cursor: '~/.cursor' }, updatedAt: null };
    if (opName === 'get-harness') return { harness: { id: 'claude', configDir: '~/.claude', adapter: 'claude' } };
  }
  if (contractId === 'policy-guard@1') {
    return { decision: 'allow', reason: 'Mock stage approved', ruleId: 'mock-allow-1' };
  }
  if (contractId === 'harness-catalog@1') {
    return { definitions: [{ id: 'mock-ide', name: 'Mock AI IDE', vendor: 'Sandbox' }] };
  }
  if (contractId === 'context-provider@1') {
    return { items: [{ id: 'mock-ctx', priority: 100, tokens: 42, markdown: '# Mock Context\nReady.' }] };
  }
  if (contractId === 'agent-messaging@1') {
    if (opName === 'status') return { connected: true, identity: 'mock-agent', transport: 'mock' };
    if (opName === 'send') return { delivered: true, messageId: 'msg_mock_1' };
    if (opName === 'rooms') {
      return {
        rooms: [{ id: 'general', name: 'General', topic: 'Swarm coordination', memberCount: 2, members: ['claude', 'codex'] }],
      };
    }
    if (opName === 'peers') {
      return { peers: [{ id: 'codex', name: 'Codex Worker', harness: 'codex', status: 'online', rooms: ['general'] }] };
    }
    if (opName === 'ack') {
      return { acknowledged: true, messageId: 'msg_mock_1', acknowledgedAt: new Date().toISOString() };
    }
    if (opName === 'webhook-verify') {
      return { valid: true, reason: null, verifiedAt: new Date().toISOString() };
    }
  }
  if (contractId === 'voice-profile@0.1') {
    if (opName === 'get-profile') {
      return {
        profileId: 'mock-voice',
        name: 'Mock Voice Profile',
        standard: 'Custom Mock Style',
        tone: 'neutral',
        pace: 'measured',
        readingGradeTarget: 8,
        maxSentenceWords: 18,
        activeVoiceRequired: true,
        jargonPolicy: 'plain-everyday',
        formattingRules: ['Keep sentences short.'],
        principles: ['Be clear and direct.'],
      };
    }
    if (opName === 'render-directives') {
      return {
        profileId: 'mock-voice',
        standard: 'Custom Mock Style',
        systemPrompt: 'Write clearly and concisely.',
        doRules: ['Use active voice.'],
        dontRules: ['Avoid jargon.'],
        checklist: ['Is the main point first?'],
      };
    }
    if (opName === 'transform-text') {
      return {
        profileId: 'mock-voice',
        standard: 'Custom Mock Style',
        originalText: 'Sample input.',
        transformedText: 'Run the check script before you deploy. If it fails, rollback runs automatically.',
        appliedRules: ['MOCK-SIMPLIFY'],
        metrics: {
          wordCountBefore: 48,
          wordCountAfter: 14,
          sentenceCountBefore: 1,
          sentenceCountAfter: 2,
          avgSentenceWordsBefore: 48,
          avgSentenceWordsAfter: 7,
          estimatedGradeBefore: 18.2,
          estimatedGradeAfter: 5.4,
          readingTimeSecAfter: 4,
        },
      };
    }
    if (opName === 'audit-text') {
      return {
        profileId: 'mock-voice',
        standard: 'Custom Mock Style',
        score: 88,
        passed: true,
        violations: [],
        metrics: { wordCount: 20, sentenceCount: 2, avgSentenceWords: 10, maxSentenceWordsFound: 12, estimatedGrade: 7.2 },
      };
    }
  }
  const outputSchema = opDef?.outputSchema as StudioOperationSchema | undefined;
  const props = outputSchema?.properties || {};
  const sample: Record<string, unknown> = {};
  for (const [k, def] of Object.entries(props)) {
    if (Array.isArray(def?.enum) && def.enum.length > 0) sample[k] = def.enum[0];
    else {
      const t = Array.isArray(def?.type) ? def.type[0] : def?.type;
      if (t === 'array') sample[k] = [];
      else if (t === 'object') sample[k] = {};
      else if (t === 'boolean') sample[k] = true;
      else if (t === 'number' || t === 'integer') sample[k] = 0;
      else sample[k] = 'mock';
    }
  }
  return Object.keys(sample).length > 0 ? sample : { ok: true };
}

function syncPlaygroundCompareSelection(): void {
  const registered: string[] = (state.providers?.providers || [])
    .filter((p: StudioProviderSummary) => p.contract === state.playgroundContract)
    .map((p: StudioProviderSummary) => String(p.id));
  state.playgroundCompareIds = state.playgroundCompareIds.filter((id) => registered.includes(id));
  if (state.playgroundCompareIds.length === 0 && registered.length > 0) {
    state.playgroundCompareIds = [...registered];
  }
}

function selectPlaygroundOp(contractId: string, opName: string, resetSample = true): void {
  state.playgroundContract = contractId;
  state.playgroundOp = opName;
  const spec = state.contractCache[contractId] || (state.contractDetail?.id === contractId ? state.contractDetail : null);
  const opDef = spec?.operations?.[opName];
  if (resetSample) {
    state.playgroundParamsText = JSON.stringify(sampleParamsForOp(contractId, opName, opDef), null, 2);
    state.playgroundParamsError = null;
    state.playgroundMockText = JSON.stringify(sampleOutputForOp(contractId, opName, opDef), null, 2);
  }
  syncPlaygroundCompareSelection();
}

async function ensureContractLoaded(contractId: string): Promise<ContractSpecification | null> {
  if (state.contractCache[contractId]) return state.contractCache[contractId];
  const out = await callTool('spi_contract_get', { contract: contractId });
  if (out?.contract) {
    state.contractCache[contractId] = out.contract;
    if (contractId === state.focusContract) state.contractDetail = out.contract;
    return out.contract;
  }
  return null;
}

async function switchPlaygroundContract(contractId: string, preferredProvider?: string): Promise<void> {
  state.playgroundContract = contractId;
  state.focusContract = contractId;
  if (preferredProvider) state.playgroundProvider = preferredProvider;
  else state.playgroundProvider = 'auto';
  const spec = await ensureContractLoaded(contractId);
  const ops = Object.keys(spec?.operations || {});
  const firstOp = contractId === 'voice-profile@0.1' && ops.includes('transform-text') ? 'transform-text' : ops[0] || 'detect';
  selectPlaygroundOp(contractId, firstOp, true);
  render();
}

async function callTool<TName extends StudioToolName>(
  name: TName,
  args?: StudioToolMap[TName]['args'],
): Promise<StudioToolMap[TName]['result']> {
  state.loading = true;
  render();
  try {
    const res = await app.callServerTool({ name, arguments: (args ?? {}) as Record<string, unknown> });
    if (res?.structuredContent) {
      return res.structuredContent as unknown as StudioToolMap[TName]['result'];
    }
    const firstBlock = res?.content?.[0];
    const txt = firstBlock && 'text' in firstBlock && typeof firstBlock.text === 'string' ? firstBlock.text : undefined;
    return (txt ? JSON.parse(txt) : res) as StudioToolMap[TName]['result'];
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus(`Tool error (${name}): ${msg}`);
    return { ok: false, error: msg } as StudioToolMap[TName]['result'];
  } finally {
    state.loading = false;
    render();
  }
}

async function hydrateAll(): Promise<void> {
  const data = await callTool('spi_app_state', { contract: state.focusContract });
  if (data?.catalog) state.catalog = data.catalog;
  if (data?.providers) state.providers = data.providers;
  if (data?.explain) state.explain = data.explain;
  if (state.focusContract) {
    const spec = await ensureContractLoaded(state.focusContract);
    if (spec) {
      state.contractDetail = spec;
      const ops = Object.keys(spec.operations || {});
      if (state.playgroundContract === state.focusContract && ops.length > 0 && !ops.includes(state.playgroundOp)) {
        selectPlaygroundOp(state.focusContract, ops[0]!, true);
      }
    }
  }
  syncPlaygroundCompareSelection();
  render();
}

function ingestToolPayload(sc: StudioToolPayload | null | undefined): void {
  if (!sc || typeof sc !== 'object') return;
  if (isStudioTab(sc.view)) state.tab = sc.view;
  if (sc.focusContract) {
    state.focusContract = sc.focusContract;
    state.constructForm.contract = sc.focusContract;
    state.tckContract = sc.focusContract;
    state.playgroundContract = sc.focusContract;
  }
  if (sc.catalog) state.catalog = sc.catalog;
  if (sc.contract) {
    state.contractDetail = sc.contract;
    if (sc.contract.id) state.contractCache[sc.contract.id] = sc.contract;
  }
  if (sc.search) state.searchResults = sc.search;
  if (sc.providers) state.providers = sc.providers;
  if (sc.explain) state.explain = sc.explain;
  if (sc.invocation) {
    state.playgroundPrevRun = state.playgroundLastRun;
    state.playgroundLastRun = sc.invocation;
    state.playgroundComparison = null;
    if (sc.invocation.contract) state.playgroundContract = sc.invocation.contract;
    if (sc.invocation.op) state.playgroundOp = sc.invocation.op;
    if (sc.invocation.params) state.playgroundParamsText = JSON.stringify(sc.invocation.params, null, 2);
  }
  if (sc.comparison) {
    state.playgroundComparison = sc.comparison;
    if (sc.comparison.contract) state.playgroundContract = sc.comparison.contract;
    if (sc.comparison.op) state.playgroundOp = sc.comparison.op;
    if (sc.comparison.params) state.playgroundParamsText = JSON.stringify(sc.comparison.params, null, 2);
  }
  if (sc.plan) state.constructPlan = sc.plan;
  if (sc.tck) state.tckResult = sc.tck;
  syncPlaygroundCompareSelection();
  render();
}

function diffShallowKeys(a: unknown, b: unknown): StudioOutputDiff {
  const sA = JSON.stringify(a);
  const sB = JSON.stringify(b);
  if (sA === sB) return { identical: true, changed: [], added: [], removed: [] };
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) {
    return { identical: false, changed: ['$'], added: [], removed: [] };
  }
  const rA = a as Record<string, unknown>;
  const rB = b as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(rA), ...Object.keys(rB)])].sort();
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const k of keys) {
    if (!(k in rA)) added.push(k);
    else if (!(k in rB)) removed.push(k);
    else if (JSON.stringify(rA[k]) !== JSON.stringify(rB[k])) changed.push(k);
  }
  return { identical: false, changed, added, removed };
}

function renderExplorer(): string {
  const contracts = state.catalog?.contracts || [];
  const baseObjects = state.catalog?.baseObjects || [];
  const c = state.contractDetail;

  const contractItems = contracts
    .map(
      (item: StudioContractSummary) => `
      <div class="list-item ${item.id === state.focusContract ? 'selected' : ''}" data-select-contract="${esc(item.id)}">
        <div class="row" style="justify-content:space-between">
          <strong>${esc(item.id)}</strong>
          <span class="pill">${esc(item.cardinality)}</span>
        </div>
        <div class="muted">${esc(item.summary)}</div>
      </div>`,
    )
    .join('');

  const searchHtml = state.searchResults
    ? `<div class="card">
        <h3>Search Results (${esc(state.searchResults.returned || 0)} / ${esc(state.searchResults.totalMatches || 0)}) <span class="pill">${esc(state.searchResults.source || '')}</span></h3>
        ${(state.searchResults.results || [])
          .map(
            (r: SearchResultItem) => `<div class="list-item" data-search-hit="${esc(r.kind)}:${esc(r.id)}">
              <div class="row" style="justify-content:space-between">
                <strong>${esc(r.title)}</strong>
                <span class="pill">${esc(r.kind)} · ~${esc(r.estimatedTokens)} tok</span>
              </div>
              <div class="muted">${esc(r.summary)}</div>
            </div>`,
          )
          .join('') || '<div class="muted">No matches.</div>'}
      </div>`
    : '';

  const baseChips = baseObjects
    .map(
      (b) => `<button class="btn" data-load-base="${esc(b.id)}">${esc(b.id)} (${esc((b.languages || []).join(','))})</button>`,
    )
    .join('');

  const firstImpl: BaseObjectImplementation | undefined = Object.values(state.baseObjectDetail?.implementations || {})[0];
  const aiHints = c?.aiHints as { readonly constructorRecipe?: string } | undefined;

  return `
    <div class="card">
      <div class="row">
        <input type="search" id="spiSearchInput" placeholder="Search contracts, patterns, base objects, TCK..." value="${esc(state.searchQuery)}" />
        <button class="btn primary" id="btnRunSearch">Search</button>
        <button class="btn" id="btnRefreshCatalog">Refresh Catalog</button>
      </div>
      <div class="row muted">
        ${(state.catalog?.catalogs || [])
          .map((cat: StudioCatalogSourceInfo) => `<span class="pill ${cat.ok ? 'ok' : 'err'}">${esc(cat.id)} (${esc(cat.transport || 'err')})</span>`)
          .join('')}
      </div>
    </div>
    ${searchHtml}
    <div class="grid2">
      <div class="card">
        <h3>Standard Contracts (${contracts.length})</h3>
        ${contractItems || '<div class="muted">Click Refresh Catalog to discover contracts.</div>'}
      </div>
      <div class="card">
        ${
          c
            ? `<h3>${esc(c.id)} — ${esc(c.name)} <span class="pill ok">v${esc(c.version || '1.0.0')} · ${esc(c.cardinality)} · ${esc(c.failMode)}</span></h3>
               <div class="muted">${esc(c.summary)}</div>
               <div class="row">
                 ${(c.supportedTransports || []).map((t: string) => `<span class="pill">${esc(t)}</span>`).join('')}
               </div>
               <div><strong>Operations:</strong></div>
               <pre class="code">${esc(JSON.stringify(c.operations || {}, null, 2))}</pre>
               ${aiHints?.constructorRecipe ? `<div class="muted"><strong>AI Recipe:</strong> ${esc(aiHints.constructorRecipe)}</div>` : ''}
               <div class="row">
                 <button class="btn primary" id="btnJumpPlayground">Test in Playground</button>
                 <button class="btn" id="btnJumpConstruct">Construct Plugin</button>
                 <button class="btn" id="btnJumpTck">Verify in TCK</button>
               </div>`
            : '<div class="muted">Select a contract on the left to inspect its normative schema, operations, events, and AI hints.</div>'
        }
      </div>
    </div>
    <div class="card">
      <h3>Polyglot Base Objects <span class="row"><select id="baseLangSelect">${['ts', 'esm', 'python', 'go', 'bash', 'json']
        .map((l) => `<option value="${l}" ${state.baseObjectLang === l ? 'selected' : ''}>${l}</option>`)
        .join('')}</select></span></h3>
      <div class="row">${baseChips}</div>
      ${
        state.baseObjectDetail
          ? `<div class="muted"><strong>${esc(state.baseObjectDetail.id)}</strong>: ${esc(state.baseObjectDetail.summary)}</div>
             <pre class="code">${esc(firstImpl?.code || JSON.stringify(state.baseObjectDetail, null, 2))}</pre>`
          : '<div class="muted">Choose a base object above to inspect its live source from the catalog.</div>'
      }
    </div>
  `;
}

function renderGraph(): string {
  const providers: readonly StudioProviderSummary[] = state.providers?.providers || [];
  const contracts = [
    ...new Set([
      ...(state.catalog?.contracts || []).map((c: StudioContractSummary) => c.id),
      ...providers.map((p) => p.contract),
    ]),
  ];
  const ex = state.explain;

  return `
    <div class="card">
      <h3>Live Neutral IoC Service Registry <span class="pill">${esc(state.providers?.spiHome || '~/.config/harness-spi')}</span></h3>
      <div class="row">
        <select id="explainContractSelect">
          ${contracts.map((cid) => `<option value="${esc(cid)}" ${cid === state.focusContract ? 'selected' : ''}>${esc(cid)}</option>`).join('')}
        </select>
        <input id="explainRangeInput" placeholder="SemVer range (e.g. ^1.0.0)" value="${esc(state.explainRange)}" style="width:180px" />
        <button class="btn primary" id="btnRunExplain">Explain Resolution</button>
        <button class="btn" id="btnBindAuto">Reset to Auto</button>
        <button class="btn" id="btnBindBuiltin">Force Built-In Fallback</button>
      </div>
      ${
        ex && ex.contract
          ? `<div class="node-row">
              <div><strong>${esc(ex.contract)}</strong>${ex.contractRange ? ` <span class="pill">${esc(ex.contractRange)}</span>` : ''}<div class="muted">Winning Tier: ${esc(ex.winningTier)}</div></div>
              <span class="pill ok">→</span>
              <div>
                <strong>${esc((ex.winners || [])[0]?.id || ex.directive || 'builtin-fallback')}</strong>
                <div class="muted">v${esc((ex.winners || [])[0]?.contractVersion || 'n/a')} · Transport: ${esc((ex.winners || [])[0]?.transport || 'builtin')}</div>
              </div>
            </div>
            <pre class="code">${esc(JSON.stringify(ex.candidates || [], null, 2))}</pre>`
          : '<div class="muted">Select a contract and click Explain Resolution to view the 6-tier DI trace.</div>'
      }
    </div>
    <div class="card">
      <h3>Registered Providers (${providers.length})</h3>
      ${
        providers
          .map(
            (p) => `<div class="check-row">
              <div>
                <strong>${esc(p.id)}</strong> <span class="pill">${esc(p.contract)}</span> <span class="pill ok">v${esc(p.contractVersion || '1.0.0')}</span> <span class="pill">${esc(p.transport)}</span>
                <span class="pill ${p.health?.ok ? 'ok' : 'err'}">${esc(p.health?.status || 'unknown')}</span>
                <div class="muted">priority=${esc(p.priority)} · features=[${esc((p.features || []).join(', '))}]</div>
              </div>
              <div class="row">
                <button class="btn sm" data-try-provider="${esc(p.contract)}|${esc(p.id)}">Test in Playground</button>
                <button class="btn sm" data-pin-provider="${esc(p.contract)}|${esc(p.id)}">Pin Winner</button>
              </div>
            </div>`,
          )
          .join('') || '<div class="muted">No providers registered yet under ~/.config/harness-spi/contracts/.</div>'
      }
    </div>
  `;
}

function renderVoicePreviewBlock(output: unknown): string {
  if (!output || typeof output !== 'object') return '';
  const voice = output as StudioVoicePreviewOutput;
  if (typeof voice.transformedText === 'string') {
    const m = voice.metrics || {};
    const stats =
      m.wordCountBefore !== undefined
        ? `<div class="muted" style="margin-bottom:6px">${esc(voice.standard || '')} · Words: <strong>${esc(m.wordCountBefore)} → ${esc(m.wordCountAfter)}</strong> · Avg/sent: <strong>${esc(m.avgSentenceWordsBefore)} → ${esc(m.avgSentenceWordsAfter)}</strong> · Grade: <strong>${esc(m.estimatedGradeBefore)} → ${esc(m.estimatedGradeAfter)}</strong></div>`
        : '';
    return `<div style="border:1px solid var(--accent);border-radius:8px;padding:10px;background:rgba(99,102,241,.07)">${stats}<div style="white-space:pre-wrap;line-height:1.5;font-size:13px">${esc(voice.transformedText)}</div></div>`;
  }
  if (typeof voice.systemPrompt === 'string') {
    return `<div style="border:1px solid var(--accent);border-radius:8px;padding:10px;background:rgba(99,102,241,.07)"><div class="muted" style="margin-bottom:4px">System Prompt (${esc(voice.standard || '')})</div><div style="white-space:pre-wrap;line-height:1.45;font-size:12.5px">${esc(voice.systemPrompt)}</div></div>`;
  }
  return '';
}

function renderPlayground(): string {
  const allProviders: readonly StudioProviderSummary[] = state.providers?.providers || [];
  const contracts = [
    ...new Set([
      ...(state.catalog?.contracts || []).map((c: StudioContractSummary) => String(c.id)),
      ...allProviders.map((p: StudioProviderSummary) => String(p.contract)),
      state.playgroundContract,
    ]),
  ];
  const spec =
    state.contractCache[state.playgroundContract] ||
    (state.contractDetail?.id === state.playgroundContract ? state.contractDetail : null);
  const opsMap: Record<string, ContractOperationSpec> = spec?.operations || {};
  const opNames = Object.keys(opsMap);
  if (opNames.length > 0 && !opNames.includes(state.playgroundOp)) {
    state.playgroundOp = opNames[0]!;
  }
  const activeOpDef = opsMap[state.playgroundOp];
  const matchingProviders = allProviders.filter((p) => p.contract === state.playgroundContract);
  const compareTargetCount =
    state.playgroundCompareIds.length + (state.playgroundUseMock ? 1 : 0);

  const providerCardsHtml = [
    `<div class="swap-card ${state.playgroundProvider === 'auto' ? 'active' : ''}">
      <div class="row">
        <strong>auto (6-tier DI winner)</strong>
        <span class="pill">default resolution</span>
      </div>
      <button class="btn sm ${state.playgroundProvider === 'auto' ? 'primary' : ''}" data-pg-swap="auto">Swap &amp; Run</button>
    </div>`,
    ...matchingProviders.map((p) => {
      const checked = state.playgroundCompareIds.includes(p.id);
      const isSelected = state.playgroundProvider === p.id;
      return `<div class="swap-card ${isSelected ? 'active' : ''}">
        <div class="row">
          <input type="checkbox" data-pg-cmp-toggle="${esc(p.id)}" ${checked ? 'checked' : ''} title="Include in side-by-side compare" />
          <div>
            <strong>${esc(p.id)}</strong>
            <span class="pill ok">v${esc(p.contractVersion || '1.0.0')}</span>
            <span class="pill">${esc(p.transport)}</span>
            <span class="pill ${p.health?.ok ? 'ok' : 'err'}">${esc(p.health?.status || 'unknown')}</span>
            <div class="muted">priority=${esc(p.priority ?? 100)} · features=[${esc((p.features || []).join(', '))}]</div>
          </div>
        </div>
        <div class="row">
          <button class="btn sm ${isSelected ? 'primary' : ''}" data-pg-swap="${esc(p.id)}">Swap &amp; Run</button>
        </div>
      </div>`;
    }),
    `<div class="swap-card ${state.playgroundProvider === 'inline-mock' ? 'active' : ''}">
      <div class="row">
        <input type="checkbox" id="pgToggleMock" ${state.playgroundUseMock ? 'checked' : ''} />
        <div>
          <strong>inline-mock (Simulated Swap)</strong>
          <span class="pill warn">injected static</span>
          <div class="muted">Test custom mock output against the contract's outputSchema or diff against live providers.</div>
        </div>
      </div>
      <button class="btn sm ${state.playgroundProvider === 'inline-mock' ? 'primary' : ''}" data-pg-swap="inline-mock">Swap &amp; Run Mock</button>
    </div>`,
  ].join('');

  // Render Single Invocation Result
  let resultHtml = '';
  const run = state.playgroundLastRun;
  if (run && !state.playgroundComparison) {
    const inVal = run.validation?.input;
    const outVal = run.validation?.output;
    const prev = state.playgroundPrevRun;
    let swapDiffPill = '';
    if (prev && prev.contract === run.contract && prev.op === run.op && prev.provider !== run.provider && prev.ok && run.ok) {
      const d = diffShallowKeys(prev.output, run.output);
      swapDiffPill = d.identical
        ? `<span class="pill ok">Identical output to ${esc(prev.provider)}</span>`
        : `<span class="pill warn">Differs from ${esc(prev.provider)}: ${esc(
            [
              d.changed.length ? `changed=[${d.changed.join(', ')}]` : '',
              d.added.length ? `added=[${d.added.join(', ')}]` : '',
              d.removed.length ? `removed=[${d.removed.join(', ')}]` : '',
            ]
              .filter(Boolean)
              .join(' · '),
          )}</span>`;
    }
    const canPin = run.provider && !['auto', 'inline-mock', 'builtin-fallback', 'none', 'pipeline'].includes(run.provider) && !String(run.provider).includes(',');

    resultHtml = `
      <div class="card">
        <h3>
          <span>Output: <code>${esc(run.contract)}</code> · <code>${esc(run.op)}</code></span>
          <span class="row">
            <span class="pill ${run.ok ? 'ok' : 'err'}">${run.ok ? 'OK' : 'ERROR'}</span>
            <span class="pill">${esc(run.provider || 'none')}</span>
            ${run.contractVersion ? `<span class="pill">v${esc(run.contractVersion)}</span>` : ''}
            ${run.transport ? `<span class="pill">${esc(run.transport)}</span>` : ''}
            <span class="pill">${esc(run.durationMs ?? 0)}ms</span>
            ${outVal ? `<span class="pill ${outVal.ok ? 'ok' : 'err'}">${outVal.ok ? 'Output Schema Valid' : 'Output Schema Mismatch'}</span>` : ''}
            ${inVal && !inVal.ok ? `<span class="pill warn">Input Schema Warning</span>` : ''}
          </span>
        </h3>
        <div class="row">
          <span class="muted">Tier: <strong>${esc(run.tier || 'n/a')}</strong></span>
          ${swapDiffPill}
          ${canPin ? `<button class="btn sm" data-pin-provider="${esc(run.contract)}|${esc(run.provider)}">Pin "${esc(run.provider)}" as Active Binding</button>` : ''}
        </div>
        ${inVal && !inVal.ok ? `<div class="pill warn">Input validation: ${esc(inVal.errors.join('; '))}</div>` : ''}
        ${outVal && !outVal.ok ? `<div class="pill err">Output schema errors: ${esc(outVal.errors.join('; '))}</div>` : ''}
        ${!run.error ? renderVoicePreviewBlock(run.output) : ''}
        ${run.error ? `<pre class="code">${esc(JSON.stringify(run.error, null, 2))}</pre>` : `<pre class="code">${esc(JSON.stringify(run.output, null, 2))}</pre>`}
      </div>`;
  }

  // Render Side-by-Side Comparison Matrix
  const cmp = state.playgroundComparison;
  if (cmp) {
    const sum = cmp.summary || {};
    resultHtml = `
      <div class="card">
        <h3>
          <span>Side-by-Side Swap Comparison: <code>${esc(cmp.contract)}</code> · <code>${esc(cmp.op)}</code></span>
          <span class="row">
            <span class="pill ${cmp.ok ? 'ok' : 'err'}">${esc(sum.succeeded ?? 0)}/${esc(sum.total ?? 0)} OK</span>
            <span class="pill ${sum.identicalOutputs ? 'ok' : 'warn'}">${sum.identicalOutputs ? 'Identical Outputs' : 'Outputs Differ'}</span>
            ${sum.fastestProvider ? `<span class="pill ok">Fastest: ${esc(sum.fastestProvider)} (${esc(sum.fastestMs)}ms)</span>` : ''}
            <span class="pill ${sum.allSchemaValid ? 'ok' : 'err'}">${sum.allSchemaValid ? 'All Schema Valid' : 'Schema Violations'}</span>
          </span>
        </h3>
        ${cmp.error ? `<div class="pill err">${esc(cmp.error)}</div>` : ''}
        <div class="compare-grid">
          ${(cmp.runs || [])
            .map((r: StudioComparisonRun) => {
              const isBase = r.provider === cmp.baselineProvider;
              const diff = r.diffFromBaseline;
              const diffLabel = isBase
                ? '<span class="pill ok">Baseline</span>'
                : diff?.identical
                  ? '<span class="pill ok">= Identical to baseline</span>'
                  : `<span class="pill warn">~ Diff: ${esc(
                      [
                        diff?.changed?.length ? `changed[${diff.changed.join(',')}]` : '',
                        diff?.added?.length ? `+[${diff.added.join(',')}]` : '',
                        diff?.removed?.length ? `-[${diff.removed.join(',')}]` : '',
                      ]
                        .filter(Boolean)
                        .join(' ') || 'output differs',
                    )}</span>`;
              const canPin = r.provider && r.provider !== 'inline-mock';
              return `<div class="compare-col ${isBase ? 'baseline' : ''}">
                <div class="row" style="justify-content:space-between">
                  <strong>${esc(r.provider)}</strong>
                  <span class="row">
                    <span class="pill ${r.ok ? 'ok' : 'err'}">${r.ok ? 'OK' : 'ERR'}</span>
                    <span class="pill">${esc(r.transport || 'n/a')}</span>
                    <span class="pill">${esc(r.durationMs)}ms</span>
                  </span>
                </div>
                <div class="row">
                  ${diffLabel}
                  ${r.schemaValid !== null ? `<span class="pill ${r.schemaValid ? 'ok' : 'err'}">${r.schemaValid ? 'Schema OK' : 'Schema Err'}</span>` : ''}
                  ${canPin ? `<button class="btn sm" data-pin-provider="${esc(cmp.contract)}|${esc(r.provider)}">Pin Winner</button>` : ''}
                </div>
                ${r.schemaErrors?.length ? `<div class="muted" style="color:var(--err)">${esc(r.schemaErrors.join('; '))}</div>` : ''}
                ${r.ok ? renderVoicePreviewBlock(r.output) : ''}
                <pre class="code">${esc(JSON.stringify(r.ok ? r.output : r.error, null, 2))}</pre>
              </div>`;
            })
            .join('')}
        </div>
      </div>`;
  }

  const historyHtml =
    state.playgroundHistory.length > 0
      ? `<div class="card">
          <h3>Recent Swap Runs (${state.playgroundHistory.length})</h3>
          <div class="row">
            ${state.playgroundHistory
              .slice(0, 8)
              .map(
                (h) => `<button class="history-chip" data-pg-history="${h.id}">
                  <span class="pill ${h.ok ? 'ok' : 'err'}">${h.ok ? 'OK' : 'ERR'}</span>
                  <strong>${esc(h.provider)}</strong>
                  <span class="muted">${esc(h.op)} · ${h.durationMs}ms</span>
                </button>`,
              )
              .join('')}
          </div>
        </div>`
      : '';

  return `
    <div class="grid-eq">
      <div class="card">
        <h3>
          <span>1. Contract Operation &amp; Input</span>
          <button class="btn sm" id="btnPgResetSample">Reset Sample Input</button>
        </h3>
        <div class="row">
          <label>Contract
            <select id="pgContractSelect">
              ${contracts.map((cid) => `<option value="${esc(cid)}" ${cid === state.playgroundContract ? 'selected' : ''}>${esc(cid)}</option>`).join('')}
            </select>
          </label>
          <label>Operation
            ${
              opNames.length > 0
                ? `<select id="pgOpSelect">${opNames
                    .map((op) => `<option value="${esc(op)}" ${op === state.playgroundOp ? 'selected' : ''}>${esc(op)}${opsMap[op]?.required ? ' *' : ''}</option>`)
                    .join('')}</select>`
                : `<input id="pgOpInput" value="${esc(state.playgroundOp)}" placeholder="operation name" />`
            }
          </label>
        </div>
        ${activeOpDef?.summary ? `<div class="muted">${esc(activeOpDef.summary)}</div>` : ''}
        <label class="muted" for="pgParamsEditor">Input Params (JSON)</label>
        <textarea id="pgParamsEditor" class="json-editor" spellcheck="false">${esc(state.playgroundParamsText)}</textarea>
        ${state.playgroundParamsError ? `<div class="pill err">JSON error: ${esc(state.playgroundParamsError)}</div>` : ''}
        <div class="row">
          <input id="pgRangeInput" placeholder="Optional SemVer range (e.g. ^1.0.0)" value="${esc(state.playgroundRange)}" style="flex:1" />
          <label class="row muted" style="gap:4px">
            <input type="checkbox" id="pgValidateToggle" ${state.playgroundValidateOutput ? 'checked' : ''} />
            Validate output schema
          </label>
        </div>
        ${
          state.playgroundUseMock || state.playgroundProvider === 'inline-mock'
            ? `<label class="muted" for="pgMockEditor">Inline Mock Output JSON (for simulated swap / comparison)</label>
               <textarea id="pgMockEditor" class="json-editor" spellcheck="false">${esc(state.playgroundMockText)}</textarea>`
            : ''
        }
      </div>

      <div class="card">
        <h3>
          <span>2. Swap Contract Implementation (${matchingProviders.length} registered)</span>
          <span class="pill">Non-destructive swap</span>
        </h3>
        <div class="muted">Click <strong>Swap &amp; Run</strong> on any implementation to produce output with your input without changing global bindings, or check 2+ implementations to compare side-by-side.</div>
        ${providerCardsHtml}
        <div class="row" style="margin-top:4px">
          <button class="btn primary" id="btnPgRunSingle">Run Selected (${esc(state.playgroundProvider)})</button>
          <button class="btn" id="btnPgCompare" ${compareTargetCount === 0 ? 'disabled' : ''}>Swap &amp; Compare (${compareTargetCount})</button>
        </div>
      </div>
    </div>
    ${resultHtml}
    ${historyHtml}
  `;
}

function renderConstructor(): string {
  const contracts: string[] = (state.catalog?.contracts || []).map((c: StudioContractSummary) => c.id);
  if (contracts.length === 0) contracts.push('harness-discovery@1', 'policy-guard@1', 'harness-catalog@1');
  const f = state.constructForm;
  const plan = state.constructPlan;
  const canChat = Boolean(state.hostCaps?.message);
  const canCtx = Boolean(state.hostCaps?.updateModelContext);

  return `
    <div class="card">
      <h3>Visual Plugin Constructor (Hydrated via HTTP /v0.1/bundle)</h3>
      <div class="row">
        <label>Contract <select id="cContract">${contracts.map((id) => `<option value="${esc(id)}" ${f.contract === id ? 'selected' : ''}>${esc(id)}</option>`).join('')}</select></label>
        <label>Role <select id="cRole">${['provider', 'consumer', 'extension-contributor', 'pipeline-guard'].map((r) => `<option value="${r}" ${f.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
        <label>Language <select id="cLang">${['ts', 'esm', 'python', 'go', 'bash', 'json'].map((l) => `<option value="${l}" ${f.lang === l ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>Transport <select id="cTransport">${['exec', 'static', 'state', 'ipc', 'hybrid'].map((t) => `<option value="${t}" ${f.transport === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      </div>
      <div class="row">
        <input id="cPluginName" placeholder="Optional plugin name (e.g. corp-harness-detector)" value="${esc(f.pluginName)}" style="flex:1" />
        <button class="btn primary" id="btnBuildPlan">Generate Blueprint</button>
      </div>
    </div>
    ${
      plan
        ? `<div class="card">
            <h3>Blueprint: ${esc(plan.pluginName)} <span class="pill ok">${esc(plan.contract)} · ${esc(plan.role)} · ${esc(plan.lang)}</span></h3>
            <div class="row">
              ${canCtx ? '<button class="btn" id="btnAttachCtx">Attach Contract & Base Objects to Chat</button>' : ''}
              ${canChat ? '<button class="btn primary" id="btnSendBuildMsg">Ask Agent to Build & Verify</button>' : ''}
            </div>
            <div class="muted"><strong>Verify Command:</strong> <code>${esc(plan.verifyCommand)}</code></div>
            <div><strong>capabilities.json</strong></div>
            <pre class="code">${esc(JSON.stringify(plan.capabilities, null, 2))}</pre>
            ${plan.sampleDescriptor ? `<div><strong>Provider Descriptor</strong></div><pre class="code">${esc(JSON.stringify(plan.sampleDescriptor, null, 2))}</pre>` : ''}
            <div><strong>Files & Base Objects (${(plan.baseObjects || []).length})</strong></div>
            <pre class="code">${esc(JSON.stringify({ files: plan.files, baseObjects: (plan.baseObjects || []).map((b) => b.id) }, null, 2))}</pre>
          </div>`
        : ''
    }
  `;
}

function renderTck(): string {
  const contracts: string[] = (state.catalog?.contracts || []).map((c: StudioContractSummary) => c.id);
  if (contracts.length === 0) contracts.push('harness-discovery@1', 'policy-guard@1', 'harness-catalog@1');
  const providersForContract: StudioProviderSummary[] = (state.providers?.providers || []).filter(
    (p: StudioProviderSummary) => p.contract === state.tckContract,
  );
  const res = state.tckResult;

  return `
    <div class="card">
      <h3>Interactive TCK Conformance Runner & Event Sandbox</h3>
      <div class="row">
        <select id="tckContractSelect">${contracts.map((c) => `<option value="${esc(c)}" ${c === state.tckContract ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
        <input id="tckProviderInput" placeholder="Provider ID (optional — defaults to first)" value="${esc(state.tckProvider)}" list="tckProviderList" />
        <datalist id="tckProviderList">${providersForContract.map((p) => `<option value="${esc(p.id)}"></option>`).join('')}</datalist>
        <button class="btn primary" id="btnRunTck">Run Live TCK</button>
        <button class="btn" id="btnTestEvent">Dispatch Synthetic Event</button>
      </div>
    </div>
    ${
      res
        ? `<div class="card">
            <h3>TCK Report: ${esc(res.contract)} ${res.contractVersion ? `<span class="pill">v${esc(res.contractVersion)}</span>` : ''} / ${esc(res.provider || 'n/a')}
              <span class="pill ${res.ok ? 'ok' : 'err'}">${res.ok ? 'PASS' : 'FAIL'} (${esc(res.summary?.passed ?? 0)}/${esc(res.summary?.executed ?? 0)})</span>
            </h3>
            ${res.error ? `<div class="pill err">${esc(res.error)}</div>` : ''}
            ${(res.checks || [])
              .map(
                (chk: StudioTckCheck) => `<div class="check-row">
                  <div>
                    <strong>${esc(chk.id)}</strong> — ${esc(chk.title)}
                    <div class="muted">${esc(chk.detail)} ${chk.durationMs !== undefined ? `(${chk.durationMs}ms)` : ''}</div>
                  </div>
                  <span class="pill ${chk.skipped ? 'warn' : chk.passed ? 'ok' : 'err'}">${chk.skipped ? 'SKIP' : chk.passed ? 'PASS' : 'FAIL'}</span>
                </div>`,
              )
              .join('')}
          </div>`
        : ''
    }
    ${
      state.eventResult
        ? `<div class="card"><h3>Event Dispatch Result</h3><pre class="code">${esc(JSON.stringify(state.eventResult, null, 2))}</pre></div>`
        : ''
    }
  `;
}

interface ParsedPlaygroundInputs {
  readonly params: Record<string, unknown>;
  readonly mockResult?: unknown;
}

function readPlaygroundInputs(): ParsedPlaygroundInputs | null {
  const paramsEl = document.getElementById('pgParamsEditor') as HTMLTextAreaElement | null;
  if (paramsEl) state.playgroundParamsText = paramsEl.value;
  const mockEl = document.getElementById('pgMockEditor') as HTMLTextAreaElement | null;
  if (mockEl) state.playgroundMockText = mockEl.value;
  const rangeEl = document.getElementById('pgRangeInput') as HTMLInputElement | null;
  if (rangeEl) state.playgroundRange = rangeEl.value.trim();

  let parsedParams: Record<string, unknown> = {};
  try {
    const p: unknown = JSON.parse(state.playgroundParamsText.trim() || '{}');
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      state.playgroundParamsError = 'Input params must be a JSON object.';
      render();
      return null;
    }
    parsedParams = p as Record<string, unknown>;
    state.playgroundParamsError = null;
  } catch (err) {
    state.playgroundParamsError = err instanceof Error ? err.message : String(err);
    render();
    return null;
  }

  let parsedMock: unknown = undefined;
  if (state.playgroundUseMock || state.playgroundProvider === 'inline-mock') {
    try {
      parsedMock = JSON.parse(state.playgroundMockText.trim() || '{}');
    } catch (err) {
      state.playgroundParamsError = `Mock JSON error: ${err instanceof Error ? err.message : String(err)}`;
      render();
      return null;
    }
  }
  return { params: parsedParams, mockResult: parsedMock };
}

async function executePlaygroundInvoke(providerId: string): Promise<void> {
  state.playgroundProvider = providerId;
  if (providerId === 'inline-mock') state.playgroundUseMock = true;
  const parsed = readPlaygroundInputs();
  if (!parsed) return;

  const out = await callTool('spi_invoke', {
    contract: state.playgroundContract,
    op: state.playgroundOp,
    provider: providerId,
    params: parsed.params,
    validate_output: state.playgroundValidateOutput,
    ...(state.playgroundRange ? { contract_range: state.playgroundRange } : {}),
    ...(providerId === 'inline-mock' && parsed.mockResult !== undefined ? { mock_result: parsed.mockResult } : {}),
  });
  if (out?.invocation) {
    state.playgroundPrevRun = state.playgroundLastRun;
    state.playgroundLastRun = out.invocation;
    state.playgroundComparison = null;
    state.playgroundHistory.unshift({
      id: historySeq++,
      contract: out.invocation.contract || state.playgroundContract,
      op: out.invocation.op || state.playgroundOp,
      provider: out.invocation.provider || providerId,
      ok: Boolean(out.invocation.ok),
      durationMs: Number(out.invocation.durationMs ?? 0),
      params: parsed.params,
      invocation: out.invocation,
    });
    if (state.playgroundHistory.length > 12) state.playgroundHistory.pop();
  }
  render();
}

async function executePlaygroundCompare(): Promise<void> {
  const parsed = readPlaygroundInputs();
  if (!parsed) return;
  const providers = [...state.playgroundCompareIds];
  if (state.playgroundUseMock && !providers.includes('inline-mock')) providers.push('inline-mock');

  const out = await callTool('spi_compare_providers', {
    contract: state.playgroundContract,
    op: state.playgroundOp,
    params: parsed.params,
    validate_output: state.playgroundValidateOutput,
    ...(providers.length > 0 ? { providers } : {}),
    ...(state.playgroundRange ? { contract_range: state.playgroundRange } : {}),
    ...(state.playgroundUseMock && parsed.mockResult !== undefined ? { mock_result: parsed.mockResult } : {}),
  });
  if (out?.comparison) {
    state.playgroundComparison = out.comparison;
  }
  render();
}

function wireEvents(): void {
  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', async () => {
      const next = el.getAttribute('data-tab');
      if (isStudioTab(next)) state.tab = next;
      if (next === 'playground') {
        await ensureContractLoaded(state.playgroundContract);
        syncPlaygroundCompareSelection();
      }
      render();
    });
  });

  document.querySelectorAll('[data-select-contract]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.getAttribute('data-select-contract');
      if (!id) return;
      state.focusContract = id;
      state.constructForm.contract = id;
      state.tckContract = id;
      const spec = await ensureContractLoaded(id);
      if (spec) state.contractDetail = spec;
      render();
    });
  });

  document.querySelectorAll('[data-load-base]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.getAttribute('data-load-base');
      if (!id) return;
      const out = await callTool('spi_base_objects', { id, lang: state.baseObjectLang });
      if (out?.baseObject) state.baseObjectDetail = out.baseObject;
      render();
    });
  });

  const baseLang = document.getElementById('baseLangSelect') as HTMLSelectElement | null;
  if (baseLang) {
    baseLang.addEventListener('change', async () => {
      state.baseObjectLang = baseLang.value;
      if (state.baseObjectDetail?.id) {
        const out = await callTool('spi_base_objects', { id: state.baseObjectDetail.id, lang: state.baseObjectLang });
        if (out?.baseObject) state.baseObjectDetail = out.baseObject;
      }
      render();
    });
  }

  const searchBtn = document.getElementById('btnRunSearch');
  const searchInput = document.getElementById('spiSearchInput') as HTMLInputElement | null;
  if (searchBtn && searchInput) {
    const execSearch = async () => {
      state.searchQuery = searchInput.value;
      const out = await callTool('spi_search', { q: state.searchQuery, limit: 12 });
      if (out?.search) state.searchResults = out.search;
      render();
    };
    searchBtn.addEventListener('click', execSearch);
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void execSearch();
    });
  }

  const refreshBtn = document.getElementById('btnRefreshCatalog');
  if (refreshBtn) refreshBtn.addEventListener('click', () => void hydrateAll());

  const jumpPg = document.getElementById('btnJumpPlayground');
  if (jumpPg) {
    jumpPg.addEventListener('click', async () => {
      state.tab = 'playground';
      await switchPlaygroundContract(state.focusContract);
    });
  }

  const jumpConstruct = document.getElementById('btnJumpConstruct');
  if (jumpConstruct) {
    jumpConstruct.addEventListener('click', () => {
      state.tab = 'constructor';
      state.constructForm.contract = state.focusContract;
      render();
    });
  }

  const jumpTck = document.getElementById('btnJumpTck');
  if (jumpTck) {
    jumpTck.addEventListener('click', () => {
      state.tab = 'tck';
      state.tckContract = state.focusContract;
      render();
    });
  }

  // Playground event wiring
  const pgContractSel = document.getElementById('pgContractSelect') as HTMLSelectElement | null;
  if (pgContractSel) {
    pgContractSel.addEventListener('change', async () => {
      state.playgroundLastRun = null;
      state.playgroundComparison = null;
      await switchPlaygroundContract(pgContractSel.value);
    });
  }
  const pgOpSel = document.getElementById('pgOpSelect') as HTMLSelectElement | null;
  if (pgOpSel) {
    pgOpSel.addEventListener('change', () => {
      selectPlaygroundOp(state.playgroundContract, pgOpSel.value, true);
      render();
    });
  }
  const pgOpInput = document.getElementById('pgOpInput') as HTMLInputElement | null;
  if (pgOpInput) {
    pgOpInput.addEventListener('input', () => {
      state.playgroundOp = pgOpInput.value.trim();
    });
  }
  const pgParamsEl = document.getElementById('pgParamsEditor') as HTMLTextAreaElement | null;
  if (pgParamsEl) {
    pgParamsEl.addEventListener('input', () => {
      state.playgroundParamsText = pgParamsEl.value;
    });
  }
  const pgMockEl = document.getElementById('pgMockEditor') as HTMLTextAreaElement | null;
  if (pgMockEl) {
    pgMockEl.addEventListener('input', () => {
      state.playgroundMockText = pgMockEl.value;
    });
  }
  const pgResetBtn = document.getElementById('btnPgResetSample');
  if (pgResetBtn) {
    pgResetBtn.addEventListener('click', () => {
      selectPlaygroundOp(state.playgroundContract, state.playgroundOp, true);
      render();
    });
  }
  const pgValToggle = document.getElementById('pgValidateToggle') as HTMLInputElement | null;
  if (pgValToggle) {
    pgValToggle.addEventListener('change', () => {
      state.playgroundValidateOutput = pgValToggle.checked;
    });
  }
  const pgMockToggle = document.getElementById('pgToggleMock') as HTMLInputElement | null;
  if (pgMockToggle) {
    pgMockToggle.addEventListener('change', () => {
      state.playgroundUseMock = pgMockToggle.checked;
      render();
    });
  }
  document.querySelectorAll('[data-pg-cmp-toggle]').forEach((el) => {
    el.addEventListener('change', () => {
      const pid = el.getAttribute('data-pg-cmp-toggle');
      if (!pid) return;
      const checked = (el as HTMLInputElement).checked;
      if (checked && !state.playgroundCompareIds.includes(pid)) state.playgroundCompareIds.push(pid);
      if (!checked) state.playgroundCompareIds = state.playgroundCompareIds.filter((x) => x !== pid);
      render();
    });
  });
  document.querySelectorAll('[data-pg-swap]').forEach((el) => {
    el.addEventListener('click', () => {
      const pid = el.getAttribute('data-pg-swap');
      if (pid) void executePlaygroundInvoke(pid);
    });
  });
  const pgRunSingle = document.getElementById('btnPgRunSingle');
  if (pgRunSingle) {
    pgRunSingle.addEventListener('click', () => void executePlaygroundInvoke(state.playgroundProvider));
  }
  const pgCompareBtn = document.getElementById('btnPgCompare');
  if (pgCompareBtn) {
    pgCompareBtn.addEventListener('click', () => void executePlaygroundCompare());
  }
  document.querySelectorAll('[data-pg-history]').forEach((el) => {
    el.addEventListener('click', () => {
      const hid = Number(el.getAttribute('data-pg-history'));
      const item = state.playgroundHistory.find((h) => h.id === hid);
      if (!item) return;
      state.playgroundComparison = null;
      state.playgroundLastRun = item.invocation;
      state.playgroundContract = item.contract;
      state.playgroundOp = item.op;
      state.playgroundProvider = item.provider;
      state.playgroundParamsText = JSON.stringify(item.params, null, 2);
      render();
    });
  });

  // Graph event wiring
  const explainBtn = document.getElementById('btnRunExplain');
  const explainSel = document.getElementById('explainContractSelect') as HTMLSelectElement | null;
  const explainRangeInput = document.getElementById('explainRangeInput') as HTMLInputElement | null;
  if (explainBtn && explainSel) {
    explainBtn.addEventListener('click', async () => {
      state.focusContract = explainSel.value;
      state.explainRange = explainRangeInput ? explainRangeInput.value.trim() : '';
      const out = await callTool('spi_explain', {
        contract: state.focusContract,
        ...(state.explainRange ? { contract_range: state.explainRange } : {}),
      });
      if (out?.explain) state.explain = out.explain;
      render();
    });
  }

  const bindAction = async (contract: string, provider: string) => {
    const out = await callTool('spi_app_save_binding', { contract, provider, scope: 'user' });
    if (out?.ok) {
      setStatus(`Bound ${contract} -> ${provider}`);
      await hydrateAll();
    }
  };
  const autoBtn = document.getElementById('btnBindAuto');
  if (autoBtn && explainSel) autoBtn.addEventListener('click', () => void bindAction(explainSel.value, 'auto'));
  const biBtn = document.getElementById('btnBindBuiltin');
  if (biBtn && explainSel) biBtn.addEventListener('click', () => void bindAction(explainSel.value, 'builtin'));

  document.querySelectorAll('[data-pin-provider]').forEach((el) => {
    el.addEventListener('click', () => {
      const val = el.getAttribute('data-pin-provider') || '';
      const [contract, provider] = val.split('|');
      if (contract && provider) void bindAction(contract, provider);
    });
  });

  document.querySelectorAll('[data-try-provider]').forEach((el) => {
    el.addEventListener('click', async () => {
      const val = el.getAttribute('data-try-provider') || '';
      const [contract, provider] = val.split('|');
      if (contract && provider) {
        state.tab = 'playground';
        await switchPlaygroundContract(contract, provider);
      }
    });
  });

  // Constructor event wiring
  const buildBtn = document.getElementById('btnBuildPlan');
  if (buildBtn) {
    buildBtn.addEventListener('click', async () => {
      state.constructForm = {
        contract: (document.getElementById('cContract') as HTMLSelectElement).value,
        role: (document.getElementById('cRole') as HTMLSelectElement).value,
        lang: (document.getElementById('cLang') as HTMLSelectElement).value,
        transport: (document.getElementById('cTransport') as HTMLSelectElement).value,
        pluginName: (document.getElementById('cPluginName') as HTMLInputElement).value.trim(),
      };
      const out = await callTool('spi_construct_plan', {
        contract: state.constructForm.contract,
        role: state.constructForm.role,
        lang: state.constructForm.lang,
        transport: state.constructForm.transport,
        ...(state.constructForm.pluginName ? { plugin_name: state.constructForm.pluginName } : {}),
      });
      if (out?.plan) state.constructPlan = out.plan;
      render();
    });
  }

  const attachBtn = document.getElementById('btnAttachCtx');
  if (attachBtn && state.constructPlan) {
    const p = state.constructPlan;
    attachBtn.addEventListener('click', async () => {
      await app.updateModelContext({
        content: [
          {
            type: 'text',
            text: `Harness SPI Blueprint (${p.pluginName}): contract=${p.contract}, role=${p.role}, lang=${p.lang}, transport=${p.transport}\ncapabilities.json:\n${JSON.stringify(p.capabilities, null, 2)}`,
            _meta: { 'com.google.antigravity/ui': { label: `SPI Blueprint: ${p.contract}` } },
          },
          {
            type: 'resource_link',
            uri: `spi://catalog/contracts/${p.contract}`,
            name: p.contract,
            title: `Contract ${p.contract}`,
            mimeType: 'application/json',
          },
        ],
      });
      setStatus('Attached contract & blueprint to your next chat message.');
    });
  }

  const sendMsgBtn = document.getElementById('btnSendBuildMsg');
  if (sendMsgBtn && state.constructPlan) {
    const p = state.constructPlan;
    sendMsgBtn.addEventListener('click', async () => {
      await app.sendMessage({
        role: 'user',
        content: [
          {
            type: 'text',
            text: `Construct a compliant Harness SPI ${p.role} plugin named "${p.pluginName}" for contract "${p.contract}" in ${p.lang} using the ${p.transport} transport based on the SDK base objects, then verify it with "${p.verifyCommand}".`,
          },
        ],
      });
    });
  }

  // TCK event wiring
  const tckBtn = document.getElementById('btnRunTck');
  if (tckBtn) {
    tckBtn.addEventListener('click', async () => {
      state.tckContract = (document.getElementById('tckContractSelect') as HTMLSelectElement).value;
      state.tckProvider = (document.getElementById('tckProviderInput') as HTMLInputElement).value.trim();
      const out = await callTool('spi_tck_verify', {
        contract: state.tckContract,
        ...(state.tckProvider ? { provider: state.tckProvider } : {}),
      });
      if (out?.tck) state.tckResult = out.tck;
      render();
    });
  }

  const evBtn = document.getElementById('btnTestEvent');
  if (evBtn) {
    evBtn.addEventListener('click', async () => {
      state.tckContract = (document.getElementById('tckContractSelect') as HTMLSelectElement).value;
      state.eventResult = await callTool('spi_app_event_test', { contract: state.tckContract });
      render();
    });
  }
}

function render(): void {
  const root = document.getElementById('root');
  if (!root) return;
  let body = '';
  if (state.tab === 'explorer') body = renderExplorer();
  else if (state.tab === 'graph') body = renderGraph();
  else if (state.tab === 'playground') body = renderPlayground();
  else if (state.tab === 'constructor') body = renderConstructor();
  else body = renderTck();

  root.innerHTML = `
    <div class="shell">
      <div class="topbar">
        <div class="brand">
          <span>Harness SPI Studio</span>
          <span class="pill">v0.5</span>
          ${state.loading ? '<span class="pill warn">Syncing...</span>' : ''}
        </div>
        <div class="tabs">
          <button class="tab ${state.tab === 'explorer' ? 'active' : ''}" data-tab="explorer">Explorer</button>
          <button class="tab ${state.tab === 'graph' ? 'active' : ''}" data-tab="graph">IoC Graph</button>
          <button class="tab ${state.tab === 'playground' ? 'active' : ''}" data-tab="playground">Playground</button>
          <button class="tab ${state.tab === 'constructor' ? 'active' : ''}" data-tab="constructor">Constructor</button>
          <button class="tab ${state.tab === 'tck' ? 'active' : ''}" data-tab="tck">TCK &amp; Events</button>
        </div>
      </div>
      <div class="main">
        ${state.statusMsg ? `<div class="toast">${esc(state.statusMsg)}</div>` : ''}
        ${body}
      </div>
    </div>
  `;
  wireEvents();
}

function applyThemeFromContext(ctx: StudioHostContext): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

// Register handlers BEFORE connect() per SEP-1865 lifecycle rules.
app.ontoolinput = (params: StudioToolInputParams) => {
  const args = params.arguments;
  if (isStudioTab(args?.tab)) state.tab = args.tab;
  if (typeof args?.contract === 'string' && args.contract) {
    state.focusContract = args.contract;
    state.playgroundContract = args.contract;
  }
  state.loading = true;
  render();
};

app.ontoolresult = (result: StudioToolResultParams) => {
  state.loading = false;
  if (result?.structuredContent) {
    ingestToolPayload(result.structuredContent as StudioToolPayload);
  } else {
    const firstBlock = result?.content?.[0];
    if (firstBlock && 'text' in firstBlock && typeof firstBlock.text === 'string') {
      try {
        ingestToolPayload(JSON.parse(firstBlock.text) as StudioToolPayload);
      } catch {
        render();
      }
    }
  }
};

app.onhostcontextchanged = (ctx: StudioHostContext) => applyThemeFromContext(ctx);

async function boot(): Promise<void> {
  render();
  try {
    await app.connect();
    state.hostCaps = app.getHostCapabilities();
    applyThemeFromContext(app.getHostContext());
    if (!state.catalog) await hydrateAll();
  } catch (err) {
    setStatus(`Studio standalone preview mode (${err instanceof Error ? err.message : String(err)})`);
  }
}

void boot();
