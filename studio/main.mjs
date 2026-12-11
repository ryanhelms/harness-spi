// Harness SPI Studio — SEP-1865 MCP App built with @modelcontextprotocol/ext-apps.
// Strictly uses app.callServerTool() for all server/HTTP operations (CSP default-src 'none').
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

const app = new App({ name: 'Harness SPI Studio', version: '0.2.0' }, {});

const state = {
  tab: 'explorer',
  focusContract: 'harness-discovery@1',
  catalog: null,
  contractDetail: null,
  baseObjectDetail: null,
  baseObjectLang: 'esm',
  searchQuery: '',
  searchResults: null,
  providers: null,
  explain: null,
  explainRange: '',
  constructForm: { contract: 'harness-discovery@1', role: 'provider', lang: 'esm', transport: 'exec', pluginName: '' },
  constructPlan: null,
  tckContract: 'harness-discovery@1',
  tckProvider: '',
  tckResult: null,
  eventResult: null,
  hostCaps: {},
  statusMsg: '',
  loading: false,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function setStatus(msg) {
  state.statusMsg = msg;
  render();
}

async function callTool(name, args = {}) {
  state.loading = true;
  render();
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res?.structuredContent) return res.structuredContent;
    const txt = res?.content?.[0]?.text;
    return txt ? JSON.parse(txt) : res;
  } catch (err) {
    setStatus(`Tool error (${name}): ${err.message}`);
    return { ok: false, error: err.message };
  } finally {
    state.loading = false;
    render();
  }
}

async function hydrateAll() {
  const data = await callTool('spi_app_state', { contract: state.focusContract });
  if (data?.catalog) state.catalog = data.catalog;
  if (data?.providers) state.providers = data.providers;
  if (data?.explain) state.explain = data.explain;
  if (state.focusContract) {
    const c = await callTool('spi_contract_get', { contract: state.focusContract });
    if (c?.contract) state.contractDetail = c.contract;
  }
  render();
}

function ingestToolPayload(sc) {
  if (!sc || typeof sc !== 'object') return;
  if (sc.view) state.tab = sc.view;
  if (sc.focusContract) {
    state.focusContract = sc.focusContract;
    state.constructForm.contract = sc.focusContract;
    state.tckContract = sc.focusContract;
  }
  if (sc.catalog) state.catalog = sc.catalog;
  if (sc.contract) state.contractDetail = sc.contract;
  if (sc.search) state.searchResults = sc.search;
  if (sc.providers) state.providers = sc.providers;
  if (sc.explain) state.explain = sc.explain;
  if (sc.plan) state.constructPlan = sc.plan;
  if (sc.tck) state.tckResult = sc.tck;
  render();
}

function renderExplorer() {
  const contracts = state.catalog?.contracts || [];
  const baseObjects = state.catalog?.baseObjects || [];
  const c = state.contractDetail;

  const contractItems = contracts
    .map(
      (item) => `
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
            (r) => `<div class="list-item" data-search-hit="${esc(r.kind)}:${esc(r.id)}">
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

  return `
    <div class="card">
      <div class="row">
        <input type="search" id="spiSearchInput" placeholder="Search contracts, patterns, base objects, TCK..." value="${esc(state.searchQuery)}" />
        <button class="btn primary" id="btnRunSearch">Search</button>
        <button class="btn" id="btnRefreshCatalog">Refresh Catalog</button>
      </div>
      <div class="row muted">
        ${(state.catalog?.catalogs || [])
          .map((cat) => `<span class="pill ${cat.ok ? 'ok' : 'err'}">${esc(cat.id)} (${esc(cat.transport || 'err')})</span>`)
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
                 ${(c.supportedTransports || []).map((t) => `<span class="pill">${esc(t)}</span>`).join('')}
               </div>
               <div><strong>Operations:</strong></div>
               <pre class="code">${esc(JSON.stringify(c.operations || {}, null, 2))}</pre>
               ${c.aiHints?.constructorRecipe ? `<div class="muted"><strong>AI Recipe:</strong> ${esc(c.aiHints.constructorRecipe)}</div>` : ''}
               <div class="row">
                 <button class="btn primary" id="btnJumpConstruct">Construct Plugin for ${esc(c.id)}</button>
                 <button class="btn" id="btnJumpTck">Verify in TCK</button>
               </div>`
            : '<div class="muted">Select a contract on the left to inspect its normative schema, operations, events, and AI hints.</div>'
        }
      </div>
    </div>
    <div class="card">
      <h3>Polyglot Base Objects <span class="row"><select id="baseLangSelect">${['esm', 'ts', 'python', 'go', 'bash', 'json']
        .map((l) => `<option value="${l}" ${state.baseObjectLang === l ? 'selected' : ''}>${l}</option>`)
        .join('')}</select></span></h3>
      <div class="row">${baseChips}</div>
      ${
        state.baseObjectDetail
          ? `<div class="muted"><strong>${esc(state.baseObjectDetail.id)}</strong>: ${esc(state.baseObjectDetail.summary)}</div>
             <pre class="code">${esc(
               Object.values(state.baseObjectDetail.implementations || {})[0]?.code ||
                 JSON.stringify(state.baseObjectDetail, null, 2),
             )}</pre>`
          : '<div class="muted">Choose a base object above to inspect its live source from the catalog.</div>'
      }
    </div>
  `;
}

function renderGraph() {
  const providers = state.providers?.providers || [];
  const contracts = [...new Set([...(state.catalog?.contracts || []).map((c) => c.id), ...providers.map((p) => p.contract)])];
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
              <button class="btn" data-pin-provider="${esc(p.contract)}|${esc(p.id)}">Pin Winner</button>
            </div>`,
          )
          .join('') || '<div class="muted">No providers registered yet under ~/.config/harness-spi/contracts/.</div>'
      }
    </div>
  `;
}

function renderConstructor() {
  const contracts = (state.catalog?.contracts || []).map((c) => c.id);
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
        <label>Language <select id="cLang">${['esm', 'ts', 'python', 'go', 'bash', 'json'].map((l) => `<option value="${l}" ${f.lang === l ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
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

function renderTck() {
  const contracts = (state.catalog?.contracts || []).map((c) => c.id);
  if (contracts.length === 0) contracts.push('harness-discovery@1', 'policy-guard@1', 'harness-catalog@1');
  const providersForContract = (state.providers?.providers || []).filter((p) => p.contract === state.tckContract);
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
                (chk) => `<div class="check-row">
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

function wireEvents() {
  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.tab = el.getAttribute('data-tab');
      render();
    });
  });

  document.querySelectorAll('[data-select-contract]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.getAttribute('data-select-contract');
      state.focusContract = id;
      state.constructForm.contract = id;
      state.tckContract = id;
      const out = await callTool('spi_contract_get', { contract: id });
      if (out?.contract) state.contractDetail = out.contract;
      render();
    });
  });

  document.querySelectorAll('[data-load-base]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.getAttribute('data-load-base');
      const out = await callTool('spi_base_objects', { id, lang: state.baseObjectLang });
      if (out?.baseObject) state.baseObjectDetail = out.baseObject;
      render();
    });
  });

  const baseLang = document.getElementById('baseLangSelect');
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
  const searchInput = document.getElementById('spiSearchInput');
  if (searchBtn && searchInput) {
    const execSearch = async () => {
      state.searchQuery = searchInput.value;
      const out = await callTool('spi_search', { q: state.searchQuery, limit: 12 });
      if (out?.search) state.searchResults = out.search;
      render();
    };
    searchBtn.addEventListener('click', execSearch);
    searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') execSearch();
    });
  }

  const refreshBtn = document.getElementById('btnRefreshCatalog');
  if (refreshBtn) refreshBtn.addEventListener('click', () => hydrateAll());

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

  const explainBtn = document.getElementById('btnRunExplain');
  const explainSel = document.getElementById('explainContractSelect');
  const explainRangeInput = document.getElementById('explainRangeInput');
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

  const bindAction = async (contract, provider) => {
    const out = await callTool('spi_app_save_binding', { contract, provider, scope: 'user' });
    if (out?.ok) {
      setStatus(`Bound ${contract} -> ${provider}`);
      await hydrateAll();
    }
  };
  const autoBtn = document.getElementById('btnBindAuto');
  if (autoBtn && explainSel) autoBtn.addEventListener('click', () => bindAction(explainSel.value, 'auto'));
  const biBtn = document.getElementById('btnBindBuiltin');
  if (biBtn && explainSel) biBtn.addEventListener('click', () => bindAction(explainSel.value, 'builtin'));

  document.querySelectorAll('[data-pin-provider]').forEach((el) => {
    el.addEventListener('click', () => {
      const [contract, provider] = el.getAttribute('data-pin-provider').split('|');
      bindAction(contract, provider);
    });
  });

  const buildBtn = document.getElementById('btnBuildPlan');
  if (buildBtn) {
    buildBtn.addEventListener('click', async () => {
      state.constructForm = {
        contract: document.getElementById('cContract').value,
        role: document.getElementById('cRole').value,
        lang: document.getElementById('cLang').value,
        transport: document.getElementById('cTransport').value,
        pluginName: document.getElementById('cPluginName').value.trim(),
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
    attachBtn.addEventListener('click', async () => {
      const p = state.constructPlan;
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
    sendMsgBtn.addEventListener('click', async () => {
      const p = state.constructPlan;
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

  const tckBtn = document.getElementById('btnRunTck');
  if (tckBtn) {
    tckBtn.addEventListener('click', async () => {
      state.tckContract = document.getElementById('tckContractSelect').value;
      state.tckProvider = document.getElementById('tckProviderInput').value.trim();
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
      state.tckContract = document.getElementById('tckContractSelect').value;
      state.eventResult = await callTool('spi_app_event_test', { contract: state.tckContract });
      render();
    });
  }
}

function render() {
  const root = document.getElementById('root');
  if (!root) return;
  let body = '';
  if (state.tab === 'explorer') body = renderExplorer();
  else if (state.tab === 'graph') body = renderGraph();
  else if (state.tab === 'constructor') body = renderConstructor();
  else body = renderTck();

  root.innerHTML = `
    <div class="shell">
      <div class="topbar">
        <div class="brand">
          <span>Harness SPI Studio</span>
          <span class="pill">v0.2</span>
          ${state.loading ? '<span class="pill warn">Syncing...</span>' : ''}
        </div>
        <div class="tabs">
          <button class="tab ${state.tab === 'explorer' ? 'active' : ''}" data-tab="explorer">Explorer</button>
          <button class="tab ${state.tab === 'graph' ? 'active' : ''}" data-tab="graph">IoC Graph</button>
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

function applyThemeFromContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

// Register handlers BEFORE connect() per SEP-1865 lifecycle rules.
app.ontoolinput = ({ arguments: args }) => {
  if (args?.tab) state.tab = args.tab;
  if (args?.contract) state.focusContract = args.contract;
  state.loading = true;
  render();
};

app.ontoolresult = (result) => {
  state.loading = false;
  if (result?.structuredContent) {
    ingestToolPayload(result.structuredContent);
  } else if (result?.content?.[0]?.text) {
    try {
      ingestToolPayload(JSON.parse(result.content[0].text));
    } catch {
      render();
    }
  }
};

app.onhostcontextchanged = (ctx) => applyThemeFromContext(ctx);

async function boot() {
  render();
  try {
    await app.connect();
    state.hostCaps = app.getHostCapabilities() || {};
    applyThemeFromContext(app.getHostContext());
    if (!state.catalog) await hydrateAll();
  } catch (err) {
    setStatus(`Studio standalone preview mode (${err.message})`);
  }
}

boot();
