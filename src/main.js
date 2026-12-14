import './polyfill.js';
import './styles.css';
import { DEFAULT_THRESHOLDS, WATCHLIST } from './agent/config.js';
import { runCycle } from './agent/agent.js';
import { RULE_CATALOG, fmtCompact, fmtPct, fmtPrice, fmtShare } from './agent/rules.js';
import { shortHash } from './agent/hash.js';
import { attestMemo, buildAttestationMemo, generateWallet, getBalanceSol, shortAddress, walletFromSecret } from './agent/solana.js';
import { addRun, clearHistory, exportPayload, isCoolingDown, loadHistory, loadSettings, loadWallet, recordAttestation, saveSettings, saveWallet, clearWallet } from './store.js';

const REPO_URL = 'https://github.com/ChrisDai-flash/tailsign';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);
const cls = (value) => (value == null ? 'flat' : value > 0 ? 'up' : value < 0 ? 'down' : 'flat');
const timeOf = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
};
const relOf = (iso) => {
  if (!iso) return '—';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '—';
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))}s ago`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m ago`;
  return `${Math.round(ms / 3_600_000)}h ago`;
};
const dateTimeOf = (iso) => (iso ? new Date(iso).toLocaleString([], { hour12: false }) : '—');

const SEV_LABEL = { high: 'high', medium: 'med', low: 'low', info: 'info' };
const SEV_ORDER = { high: 4, medium: 3, low: 2, info: 1 };

const state = {
  settings: loadSettings(),
  relay: null,
  run: null,
  history: loadHistory(),
  wallet: loadWallet(),
  balance: null,
  balanceError: null,
  running: false,
  auto: false,
  countdown: null,
  ticker: null,
  pipeline: {},
  filter: 'all',
  view: 'dashboard',
  log: [],
  liveProbe: null,
  lastError: null,
};

/* ------------------------------------------------------------------ utils */

function toast(message, type = '') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { el.className = 'toast'; }, 5200);
}

async function copyText(text, label = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast(label, 'ok');
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); toast(label, 'ok'); } catch { toast('Copy failed', 'err'); }
    area.remove();
  }
}

function download(filename, text, type = 'application/json') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function addLog(level, message) {
  state.log.unshift({ at: new Date(), level, message });
  state.log = state.log.slice(0, 40);
  renderLog();
}

function openModal(title, html) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal').hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeModal() {
  $('#modal').hidden = true;
  document.body.style.overflow = '';
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return url; }
}

/* ------------------------------------------------------------- sparkline */

function sparkSvg(points, change) {
  const list = Array.isArray(points) ? points.filter((p) => Number.isFinite(p)) : [];
  if (list.length < 2) return '';
  const w = 110;
  const h = 28;
  const min = Math.min(...list);
  const max = Math.max(...list);
  const span = max - min || 1;
  const d = list
    .map((p, i) => {
      const x = (i / (list.length - 1)) * w;
      const y = h - 2 - ((p - min) / span) * (h - 4);
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const color = change == null ? '#8a99ab' : change > 0 ? '#3ddc97' : change < 0 ? '#ff6b6b' : '#8a99ab';
  const id = `g${Math.random().toString(36).slice(2, 8)}`;
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${color}" stop-opacity="0.28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${d} L${w},${h} L0,${h} Z" fill="url(#${id})"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.4" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

/* -------------------------------------------------------------- rendering */

function renderHeader() {
  const sourcePill = $('#source-pill');
  const run = state.run;
  if (!run) {
    sourcePill.className = 'pill pill-muted';
    sourcePill.textContent = 'no data';
  } else if (run.source === 'live') {
    sourcePill.className = 'pill pill-live';
    sourcePill.textContent = 'live · coingecko';
  } else {
    sourcePill.className = 'pill pill-relay';
    sourcePill.textContent = `relay · ${relOf(run.provenance?.fetched_at)}`;
  }
  const walletLabel = $('#wallet-label');
  const dot = $('#wallet-dot');
  if (state.wallet) {
    walletLabel.textContent = shortAddress(state.wallet.address, 4, 4);
    dot.className = 'wallet-dot on';
  } else {
    walletLabel.textContent = 'Wallet';
    dot.className = 'wallet-dot';
  }
  $('#runs-count').textContent = String(state.history.length);
  $('#rpc-label').textContent = `rpc ${hostOf(state.settings.rpcMainnet)}`;
  const repoLink = $('#repo-link');
  if (repoLink) repoLink.href = REPO_URL;
}

function renderHero() {
  const run = state.run;
  if (!run) return;
  const onchain = $('#stat-onchain');
  $('#stat-source').textContent = run.source === 'live' ? 'live api' : 'relay';
  $('#stat-source').className = `stat-v ${run.source === 'live' ? 'green' : 'amber'}`;
  $('#stat-cycle').textContent = timeOf(run.started_at);
  $('#stat-signals').textContent = String(run.signals.length);
  onchain.textContent = run.solana?.slot ? `slot ${run.solana.slot}` : 'unavailable';
  onchain.className = `stat-v ${run.solana?.slot ? '' : 'amber'}`;
}

function renderWatchlist() {
  const target = $('#watchlist');
  const run = state.run;
  const byToken = new Map((run?.tokens ?? []).map((t) => [t.token.id, t]));
  const head = `<div class="wl-head" aria-hidden="true">
    <span>Asset</span><span>Price</span><span>24h</span><span>7d</span><span>Turnover</span><span>7d</span><span>Risk</span>
  </div>`;
  const rows = WATCHLIST.map((token, index) => {
    const t = byToken.get(token.id);
    const m = t?.metrics ?? {};
    const sev = t?.decision?.severity ?? 'info';
    const label = sev === 'info' ? 'ok' : SEV_LABEL[sev];
    return `<div class="wl-row" data-token="${esc(token.id)}" role="button" tabindex="0" aria-label="${esc(token.name)} details">
      <div class="wl-token">
        <span class="token-badge t${index + 1}">${esc(token.symbol.slice(0, 2))}</span>
        <div class="token-name"><strong>${esc(token.name)}</strong><em>${esc(token.symbol)}${token.mint ? ` · ${esc(shortAddress(token.mint, 4, 4))}` : ' · native'}</em></div>
      </div>
      <span class="wl-num wl-price">${fmtPrice(m.price)}</span>
      <span class="wl-num ${cls(m.ch24)}">${fmtPct(m.ch24)}</span>
      <span class="wl-num ${cls(m.ch7)}">${fmtPct(m.ch7)}</span>
      <span class="wl-num">${fmtShare(m.turnover)}</span>
      <span class="spark">${sparkSvg(m.spark, m.ch7)}</span>
      <span class="risk risk-${sev}">${label}</span>
    </div>`;
  }).join('');
  target.innerHTML = head + rows;
  $('#watchlist-meta').textContent = run ? `${relOf(run.started_at)} · ${run.tokens.length} assets` : 'waiting for first cycle';
}

function renderPipeline() {
  $$('#pipeline .step').forEach((el) => {
    const step = el.getAttribute('data-step');
    const value = state.pipeline[step];
    if (value) el.setAttribute('data-state', value);
    else el.removeAttribute('data-state');
  });
}

function renderAgent() {
  const status = $('#agent-status');
  if (state.running) { status.className = 'status status-running'; status.textContent = 'running'; }
  else if (state.lastError) { status.className = 'status status-error'; status.textContent = 'error'; }
  else if (state.run) { status.className = 'status status-done'; status.textContent = 'ready'; }
  else { status.className = 'status status-idle'; status.textContent = 'idle'; }
  $('#run-btn').disabled = state.running;
  $('#hero-run').disabled = state.running;
  $('#run-btn').innerHTML = state.running ? '<span class="spinner"></span> Running' : '<span class="run-icon">▶</span> Run cycle';
  $('#auto-toggle').checked = state.auto;
  $('#cycle-countdown').textContent = state.auto ? `${state.countdown ?? state.settings.cycleSeconds}s` : '—';
  $('#wallet-inline').textContent = state.wallet ? shortAddress(state.wallet.address, 4, 4) : 'Connect wallet';
}

function renderLog() {
  const el = $('#agent-log');
  if (!state.log.length) {
    el.innerHTML = `<div class="log-line info"><span class="lt">—</span> <span class="lm">Agent idle. Load a relay snapshot or run a cycle.</span></div>`;
    return;
  }
  el.innerHTML = state.log.map((line) => `<div class="log-line ${line.level}"><span class="lt">${timeOf(line.at.toISOString())}</span> <span class="lm">${esc(line.message)}</span></div>`).join('');
}

function renderFilters() {
  const counts = { all: state.run?.signals.length ?? 0, high: 0, medium: 0, low: 0 };
  for (const s of state.run?.signals ?? []) counts[s.severity] = (counts[s.severity] ?? 0) + 1;
  const filters = ['all', 'high', 'medium', 'low'];
  $('#signal-filters').innerHTML = filters.map((f) => `<button class="chip ${state.filter === f ? 'is-active' : ''}" data-filter="${f}">${f}${f !== 'all' && counts[f] ? ` ${counts[f]}` : ''}</button>`).join('');
}

function renderSignals() {
  const el = $('#signals');
  const run = state.run;
  if (!run) {
    el.innerHTML = `<div class="empty"><strong>No cycle yet</strong>Run a cycle or load the relay snapshot to see grounded signals.</div>`;
    return;
  }
  const signals = run.signals.filter((s) => state.filter === 'all' || s.severity === state.filter);
  if (!signals.length) {
    el.innerHTML = `<div class="empty"><strong>No signals in this filter</strong>The agent recorded ${run.tokens.length} no-action decisions this cycle.</div>`;
    return;
  }
  el.innerHTML = signals.map((s) => {
    const href = s.evidence?.find((e) => e.url)?.url;
    return `<button class="signal" data-signal="${esc(s.id)}" aria-label="Open ${esc(s.symbol)} ${esc(s.rule)} signal">
      <div class="signal-top">
        <span class="signal-token"><span class="sev sev-${s.severity}">${esc(s.severity)}</span> ${esc(s.symbol)}</span>
        <span class="conf">${Math.round(s.confidence * 100)}%</span>
      </div>
      <h3>${esc(s.title)}</h3>
      <p>${esc(s.detail)}</p>
      <div class="signal-foot">
        <span class="conf">${esc(s.rule)}</span>
        ${href && safeUrl(href) ? `<span class="mini-link">source ↗</span>` : ''}
      </div>
    </button>`;
  }).join('');
}

function renderReceipt() {
  const el = $('#receipt');
  const run = state.run;
  if (!run) {
    el.innerHTML = `<div class="empty"><strong>No report yet</strong>A cycle produces a hash-pinned report and an optional devnet memo.</div>`;
    return;
  }
  const h = run.headline;
  const att = run.attestation ?? { status: 'disabled' };
  let attHtml = '';
  if (att.status === 'sent') {
    attHtml = `<div class="attest-box sent">
      <div class="attest-title"><span>Attested on Solana devnet</span><span class="sev sev-low">memo</span></div>
      <p>Report hash written to a Memo program transaction with the agent wallet. Verify the signature in any explorer.</p>
      <a class="sig" href="${esc(att.explorer_url)}" target="_blank" rel="noreferrer">${esc(att.signature)}</a>
      <div class="kv"><span class="k">slot</span><span class="v">${esc(att.slot ?? '—')}</span></div>
    </div>`;
  } else if (att.status === 'error') {
    attHtml = `<div class="attest-box error">
      <div class="attest-title"><span>Attestation needs a funded wallet</span><span class="sev sev-high">${esc(att.reason)}</span></div>
      <p>${esc(att.error ?? 'The memo transaction could not be sent.')}</p>
      <div class="receipt-actions">
        <button class="btn btn-xs btn-primary" data-action="fund">Fund devnet wallet</button>
        <button class="btn btn-xs btn-ghost" data-action="wallet">Wallet</button>
      </div>
    </div>`;
  } else {
    const copy = {
      DISABLED: ['Attestation ready', 'manual', 'Auto-attest is off. Send the headline decision as a devnet memo transaction. Requires a funded burner wallet (~0.000005 SOL).'],
      NO_WALLET: ['Attestation needs a wallet', 'no wallet', 'Generate or import a devnet burner wallet, fund it, then attest this decision.'],
      COOLDOWN: ['Attestation cooling down', 'cooldown', 'This signal was attested within the last hour. The hash-pinned report is unchanged.'],
    }[att.reason] ?? ['Attestation optional', 'devnet', 'Send the headline decision as a devnet memo transaction.'];
    attHtml = `<div class="attest-box">
      <div class="attest-title"><span>${esc(copy[0])}</span><span class="sev sev-info">${esc(copy[1])}</span></div>
      <p>${h?.rule === 'monitor' ? 'No rule fired, so there is no decision to attest. The report is still hash-pinned.' : esc(copy[2])}</p>
      <div class="receipt-actions">
        <button class="btn btn-xs btn-primary" data-action="attest" ${h?.rule === 'monitor' ? 'disabled' : ''}>Attest headline</button>
        <button class="btn btn-xs btn-ghost" data-action="fund">Fund wallet</button>
      </div>
    </div>`;
  }
  const memo = att.memo ?? buildAttestationMemo({ reportHash: run.report_hash, symbol: h?.symbol ?? 'NONE', rule: h?.rule ?? 'monitor', timestamp: run.started_at });
  el.innerHTML = `<div class="receipt-headline">
      <span class="kicker">headline decision</span>
      <strong>${esc(h?.symbol ?? '—')} · ${esc(h?.title ?? 'No data')}</strong>
      <p>${esc(h?.detail ?? '')}</p>
    </div>
    <div>
      <div class="kv"><span class="k">report hash</span><span class="v">${esc(shortHash(run.report_hash, 10, 8))}</span></div>
      <div class="kv"><span class="k">coingecko sha256</span><span class="v">${esc(shortHash(run.provenance?.sha256, 10, 8))}</span></div>
      <div class="kv"><span class="k">fetched</span><span class="v">${esc(dateTimeOf(run.provenance?.fetched_at))}</span></div>
      <div class="kv"><span class="k">solana</span><span class="v">${run.solana?.slot ? `slot ${esc(run.solana.slot)}` : 'unavailable'}</span></div>
    </div>
    ${attHtml}
    <div class="attest-box">
      <div class="attest-title"><span>Memo payload</span><button class="copy-btn" data-copy="${esc(memo)}">copy</button></div>
      <span class="sig">${esc(memo)}</span>
    </div>`;
}

function renderProvenance() {
  const el = $('#provenance');
  const run = state.run;
  if (!run) { el.innerHTML = ''; return; }
  const cgUrl = safeUrl(run.provenance?.url);
  const solanaUrl = 'https://explorer.solana.com/';
  el.innerHTML = `<div class="prov-block">
      <span class="prov-k">market data</span>
      <span class="prov-v">CoinGecko API${cgUrl ? ` · <a href="${esc(cgUrl)}" target="_blank" rel="noreferrer">raw request ↗</a>` : ''}</span>
      <span class="prov-v">sha256 ${esc(shortHash(run.provenance?.sha256, 12, 6))}</span>
    </div>
    <div class="prov-block">
      <span class="prov-k">on-chain data</span>
      <span class="prov-v">Solana mainnet-beta</span>
      <span class="prov-v">${run.solana?.slot ? `slot ${esc(run.solana.slot)}` : 'unavailable'}${run.solana?.degraded ? ' · degraded' : ''}</span>
    </div>
    <div class="prov-block">
      <span class="prov-k">source</span>
      <span class="prov-v">${run.source === 'relay' ? 'relay snapshot' : 'live API'}</span>
      <span class="prov-v">${esc(relOf(run.provenance?.fetched_at))}</span>
    </div>
    <div class="prov-block">
      <span class="prov-k">report</span>
      <span class="prov-v">${esc(run.run_id)}</span>
      <span class="prov-v">${esc(shortHash(run.report_hash, 12, 6))}</span>
    </div>
    <div class="prov-note">
      Every number above is read from the listed sources; the report hash pins the exact payload.
      Data provided by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">CoinGecko API</a>.
      On-chain reads via <a href="${esc(solanaUrl)}" target="_blank" rel="noreferrer">Solana</a>.
    </div>`;
}

function renderAll() {
  renderHeader();
  renderHero();
  renderWatchlist();
  renderFilters();
  renderSignals();
  renderReceipt();
  renderProvenance();
  renderAgent();
  renderPipeline();
  renderLog();
  if (state.view === 'runs') renderRuns();
}

/* ------------------------------------------------------------------ runs */

function renderRuns() {
  const el = $('#runs');
  if (!state.history.length) {
    el.innerHTML = `<div class="empty"><strong>No runs yet</strong>Cycles you run in this browser are stored here with their hashes.</div>`;
    return;
  }
  el.innerHTML = state.history.map((run) => {
    const att = run.attestation?.status ?? 'none';
    return `<button class="run-card" data-run="${esc(run.run_id)}">
      <div class="run-top"><span class="run-time">${esc(dateTimeOf(run.started_at))}</span><span class="pill ${run.source === 'live' ? 'pill-live' : 'pill-relay'}">${esc(run.source)}</span></div>
      <div class="run-headline">${esc(run.headline?.symbol ?? '—')} · ${esc(run.headline?.title ?? 'No action')}</div>
      <div class="run-meta"><span>${run.signals.length} signals</span><span>attest ${esc(att)}</span><span>${run.solana?.slot ? `slot ${esc(run.solana.slot)}` : 'no chain'}</span></div>
      <div class="run-hash">${esc(run.report_hash)}</div>
    </button>`;
  }).join('');
}

function showRun(runId) {
  const run = state.history.find((r) => r.run_id === runId) ?? (state.run?.run_id === runId ? state.run : null);
  if (!run) return;
  openModal(`Run ${run.run_id}`, `<div class="detail-grid">
      <div class="detail-cell"><span class="k">started</span><span class="v">${esc(dateTimeOf(run.started_at))}</span></div>
      <div class="detail-cell"><span class="k">source</span><span class="v">${esc(run.source)}</span></div>
      <div class="detail-cell"><span class="k">signals</span><span class="v">${run.signals.length}</span></div>
      <div class="detail-cell"><span class="k">attestation</span><span class="v">${esc(run.attestation?.status ?? 'none')}</span></div>
    </div>
    <pre class="brief">${esc(run.brief ?? '')}</pre>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="copy" data-value="${esc(run.report_hash)}">Copy hash</button>
      <button class="btn btn-primary" data-action="download-run" data-run="${esc(run.run_id)}">Download JSON</button>
    </div>`);
}

/* ----------------------------------------------------------------- modal */

function showToken(tokenId) {
  const token = WATCHLIST.find((t) => t.id === tokenId);
  if (!token) return;
  const t = state.run?.tokens.find((x) => x.token.id === tokenId);
  const m = t?.metrics ?? {};
  const oc = t?.onchain ?? {};
  const d = t?.decision;
  openModal(token.name, `<div class="detail-grid">
      <div class="detail-cell"><span class="k">price</span><span class="v">${fmtPrice(m.price)}</span></div>
      <div class="detail-cell"><span class="k">market cap</span><span class="v">${fmtCompact(m.mcap)}</span></div>
      <div class="detail-cell"><span class="k">24h</span><span class="v ${cls(m.ch24)}">${fmtPct(m.ch24)}</span></div>
      <div class="detail-cell"><span class="k">7d</span><span class="v ${cls(m.ch7)}">${fmtPct(m.ch7)}</span></div>
      <div class="detail-cell"><span class="k">turnover</span><span class="v">${fmtShare(m.turnover)}</span></div>
      <div class="detail-cell"><span class="k">24h range</span><span class="v">${m.rangePos == null ? '—' : `${(m.rangePos * 100).toFixed(0)}%`}</span></div>
      <div class="detail-cell"><span class="k">mint</span><span class="v">${token.mint ? esc(shortAddress(token.mint, 6, 6)) : 'native'}</span></div>
      <div class="detail-cell"><span class="k">mint authority</span><span class="v ${oc.mintAuthority ? 'red' : 'green'}">${oc.mintAuthority ? 'LIVE' : oc.found ? 'none' : 'n/a'}</span></div>
      <div class="detail-cell"><span class="k">freeze authority</span><span class="v ${oc.freezeAuthority ? 'red' : 'green'}">${oc.freezeAuthority ? 'LIVE' : oc.found ? 'none' : 'n/a'}</span></div>
      <div class="detail-cell"><span class="k">top-1 holder</span><span class="v">${oc.top1Share == null ? '—' : fmtShare(oc.top1Share)}</span></div>
      <div class="detail-cell"><span class="k">on-chain supply</span><span class="v">${oc.supplyUi == null ? '—' : oc.supplyUi.toLocaleString('en-US', { maximumFractionDigits: 0 })}</span></div>
      <div class="detail-cell"><span class="k">supply vs CoinGecko</span><span class="v">${oc.supplyVsCoingecko == null ? '—' : fmtPct(oc.supplyVsCoingecko * 100)}</span></div>
    </div>
    <div class="attest-box">
      <div class="attest-title"><span>${esc(d?.title ?? 'Not evaluated')}</span><span class="sev sev-${d?.severity ?? 'info'}">${esc(d?.severity ?? 'info')}</span></div>
      <p>${esc(d?.detail ?? 'Run a cycle to evaluate this token.')}</p>
    </div>
    <div class="modal-actions">
      ${token.mint ? `<a class="btn btn-ghost" href="https://explorer.solana.com/address/${esc(token.mint)}" target="_blank" rel="noreferrer">Mint on Explorer</a>` : ''}
      <a class="btn btn-ghost" href="https://www.coingecko.com/en/coins/${esc(token.id)}" target="_blank" rel="noreferrer">CoinGecko page</a>
      ${d && d.rule !== 'monitor' ? `<button class="btn btn-primary" data-action="attest" data-token="${esc(token.id)}">Attest this decision</button>` : ''}
    </div>`);
}

function showSignal(signalId) {
  const run = state.run;
  const signal = run?.signals.find((s) => s.id === signalId) ?? run?.tokens.map((t) => t.decision).find((s) => s.id === signalId);
  if (!signal) return;
  openModal(`${signal.symbol} · ${signal.rule}`, `<div class="detail-grid">
      <div class="detail-cell"><span class="k">severity</span><span class="v">${esc(signal.severity)}</span></div>
      <div class="detail-cell"><span class="k">confidence</span><span class="v">${Math.round(signal.confidence * 100)}%</span></div>
      <div class="detail-cell"><span class="k">token</span><span class="v">${esc(signal.symbol)}</span></div>
      <div class="detail-cell"><span class="k">created</span><span class="v">${esc(timeOf(signal.createdAt))}</span></div>
    </div>
    <p class="muted">${esc(signal.detail)}</p>
    <div class="evidence-list">
      ${(signal.evidence ?? []).map((e) => `<div class="evidence"><span class="l">${esc(e.label)}</span><span class="v">${esc(e.value)}${e.url && safeUrl(e.url) ? ` <a href="${esc(e.url)}" target="_blank" rel="noreferrer">↗</a>` : ''}</span></div>`).join('')}
    </div>
    <div class="modal-actions">
      <button class="btn btn-ghost" data-action="copy" data-value="${esc(JSON.stringify(signal, null, 2))}">Copy signal JSON</button>
      ${signal.rule !== 'monitor' ? `<button class="btn btn-primary" data-action="attest" data-signal="${esc(signal.id)}">Attest this decision</button>` : ''}
    </div>`);
}

function showSettings() {
  const s = state.settings;
  openModal('Settings', `<form id="settings-form" class="modal-body">
      <div class="form-row">
        <label for="s-key">CoinGecko API key (optional)</label>
        <input id="s-key" type="password" autocomplete="off" placeholder="CG-… (stored in this browser only)" value="${esc(s.coingeckoKey)}" />
        <span class="hint">Keyless demo endpoints work for this watchlist; a key raises limits. Never committed.</span>
      </div>
      <div class="form-grid">
        <div class="form-row"><label for="s-rpc-main">RPC · Solana mainnet</label><input id="s-rpc-main" type="text" value="${esc(s.rpcMainnet)}" /></div>
        <div class="form-row"><label for="s-rpc-devnet">RPC · Solana devnet</label><input id="s-rpc-devnet" type="text" value="${esc(s.rpcDevnet)}" /></div>
      </div>
      <div class="form-row"><label for="s-relay">Relay snapshot URL</label><input id="s-relay" type="text" value="${esc(s.relayUrl)}" /><span class="hint">Used when the browser cannot reach CoinGecko. Default: ./data/relay.json</span></div>
      <div class="form-grid">
        <div class="form-row"><label for="s-cycle">Auto cycle seconds</label><input id="s-cycle" type="number" min="15" max="3600" value="${esc(s.cycleSeconds)}" /></div>
        <div class="form-row"><label for="s-mode">Network mode</label><div class="check-row" style="padding-top:8px"><input id="s-force-relay" type="checkbox" ${s.forceRelay ? 'checked' : ''}/><label for="s-force-relay">Always use relay (restricted network)</label></div></div>
      </div>
      <div class="check-row"><input id="s-auto" type="checkbox" ${s.autoAttest ? 'checked' : ''}/><label for="s-auto">Auto-attest the headline decision when a wallet is funded (1h cooldown per rule)</label></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-quiet" data-action="reset-settings">Reset</button>
        <button type="submit" class="btn btn-primary">Save settings</button>
      </div>
    </form>`);
}

async function showWallet() {
  const w = state.wallet;
  if (!w) {
    openModal('Agent wallet', `<p class="muted">Tailsign uses a devnet-only burner wallet generated in this browser. It signs memo transactions that pin report hashes. It never touches mainnet.</p>
      <div class="attest-box"><div class="attest-title"><span>No wallet yet</span><span class="sev sev-info">devnet</span></div><p>Generate a keypair, fund it from the Solana faucet, then attest a decision.</p></div>
      <div class="modal-actions"><button class="btn btn-primary" data-action="generate-wallet">Generate devnet wallet</button><button class="btn btn-ghost" data-action="import-wallet">Import secret</button></div>`);
    return;
  }
  openModal('Agent wallet', `<div class="detail-grid">
      <div class="detail-cell"><span class="k">address</span><span class="v">${esc(shortAddress(w.address, 8, 8))}</span></div>
      <div class="detail-cell"><span class="k">balance</span><span class="v" id="wallet-balance">${state.balance == null ? 'checking…' : `${state.balance.toFixed(6)} SOL`}</span></div>
    </div>
    <div class="attest-box">
      <div class="attest-title"><span>Devnet burner</span><span class="sev sev-low">localStorage</span></div>
      <p>The secret key stays in this browser. Fund it from the official faucet, then send a memo attestation. Never send mainnet funds to this address.</p>
      <div class="receipt-actions">
        <button class="btn btn-xs btn-ghost" data-action="copy" data-value="${esc(w.address)}">Copy address</button>
        <button class="btn btn-xs btn-ghost" data-action="refresh-balance">Refresh balance</button>
        <button class="btn btn-xs btn-primary" data-action="fund">Open faucet</button>
      </div>
      ${state.balanceError ? `<p class="small" style="color:var(--amber)">RPC: ${esc(state.balanceError)}</p>` : ''}
    </div>
    <div class="receipt-actions">
      <button class="btn btn-ghost" data-action="attest">Send headline memo</button>
      <button class="btn btn-ghost" data-action="test-memo">Send test memo</button>
      <button class="btn btn-quiet" data-action="reveal-wallet">Reveal secret</button>
      <button class="btn btn-quiet" data-action="clear-wallet">Remove wallet</button>
    </div>`);
  refreshBalance();
}

async function refreshBalance() {
  if (!state.wallet) return;
  const el = $('#wallet-balance');
  try {
    state.balance = await getBalanceSol(state.settings.rpcDevnet, state.wallet.address);
    state.balanceError = null;
    if (el) el.textContent = `${state.balance.toFixed(6)} SOL`;
    renderHeader();
  } catch (error) {
    state.balanceError = error.message || 'RPC unreachable';
    if (el) el.textContent = 'unreachable';
  }
}

/* --------------------------------------------------------------- actions */

function openFund() {
  if (!state.wallet) { showWallet(); return; }
  const url = `https://faucet.solana.com/?address=${encodeURIComponent(state.wallet.address)}`;
  window.open(url, '_blank', 'noopener');
  toast('Opened the official Solana devnet faucet', 'ok');
}

async function attest(signal = null) {
  const target = signal ?? state.run?.headline;
  if (!state.run) return toast('Run a cycle first', 'err');
  if (!target || target.rule === 'monitor') return toast('No decision to attest', 'err');
  if (!state.wallet) { showWallet(); return toast('Generate or import a devnet wallet first', 'err'); }
  if (isCoolingDown({ tokenId: target.tokenId, rule: target.rule }, state.settings.thresholds.attestCooldownSeconds)) {
    return toast('This signal was attested less than an hour ago', 'err');
  }
  const memo = buildAttestationMemo({ reportHash: state.run.report_hash, symbol: target.symbol, rule: target.rule, timestamp: state.run.started_at });
  state.pipeline = { ...state.pipeline, attest: 'active' };
  renderPipeline();
  try {
    const result = await attestMemo({ rpcUrl: state.settings.rpcDevnet, wallet: state.wallet, memo });
    state.run.attestation = { ...result, tokenId: target.tokenId, rule: target.rule, symbol: target.symbol, report_hash: state.run.report_hash };
    recordAttestation({ tokenId: target.tokenId, rule: target.rule, symbol: target.symbol, signature: result.signature, reportHash: state.run.report_hash, at: result.confirmed_at });
    state.history = addRun(state.run);
    state.pipeline = { ...state.pipeline, attest: 'done' };
    addLog('ok', `attested ${target.symbol} on devnet: ${result.signature.slice(0, 16)}…`);
    renderAll();
    toast(`Attested on devnet · ${result.signature.slice(0, 10)}…`, 'ok');
    closeModal();
  } catch (error) {
    state.pipeline = { ...state.pipeline, attest: 'error' };
    state.run.attestation = { status: 'error', reason: error.code || 'ATTEST_FAILED', error: error.message, memo };
    renderAll();
    addLog('err', `attestation failed: ${error.message}`);
    toast(error.code === 'INSUFFICIENT_FUNDS' ? 'Wallet has no SOL — open the faucet, then retry' : `Attestation failed: ${error.message}`, 'err');
    if (error.code === 'INSUFFICIENT_FUNDS') showWallet();
  }
}

async function sendTestMemo() {
  if (!state.wallet) return toast('Generate a wallet first', 'err');
  const memo = `tailsign:v1:hello:${new Date().toISOString()}`;
  try {
    const result = await attestMemo({ rpcUrl: state.settings.rpcDevnet, wallet: state.wallet, memo });
    toast(`Test memo sent · ${shortHash(result.signature, 8, 6)}`, 'ok');
    addLog('ok', `test memo: ${result.signature}`);
    await refreshBalance();
  } catch (error) {
    toast(error.code === 'INSUFFICIENT_FUNDS' ? 'Wallet has no SOL — open the faucet first' : `Memo failed: ${error.message}`, 'err');
    if (error.code === 'INSUFFICIENT_FUNDS') openFund();
  }
}

/* ---------------------------------------------------------------- cycles */

async function probeLive() {
  if (state.settings.forceRelay) return false;
  if (state.liveProbe && Date.now() - state.liveProbe.at < 45_000) return state.liveProbe.ok;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6500);
    const response = await fetch('https://api.coingecko.com/api/v3/ping', { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    state.liveProbe = { ok: response.ok, at: Date.now() };
    return response.ok;
  } catch {
    state.liveProbe = { ok: false, at: Date.now() };
    return false;
  }
}

async function loadRelay() {
  try {
    const sep = state.settings.relayUrl.includes('?') ? '&' : '?';
    const response = await fetch(`${state.settings.relayUrl}${sep}t=${Date.now()}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const relay = await response.json();
    if (!relay?.coingecko?.rows?.length) throw new Error('relay has no rows');
    state.relay = relay;
    addLog('info', `relay loaded · ${relay.coingecko.rows.length} rows · ${relOf(relay.generated_at ?? relay.coingecko.fetched_at)}`);
    return relay;
  } catch (error) {
    addLog('warn', `relay unavailable: ${error.message}`);
    return null;
  }
}

async function executeCycle({ mode = 'auto', silent = false } = {}) {
  if (state.running) return;
  state.running = true;
  state.lastError = null;
  state.pipeline = { fetch: 'active' };
  addLog('info', `cycle start · ${mode}`);
  renderAgent();
  renderPipeline();
  let source = mode === 'relay' || state.settings.forceRelay ? 'relay' : 'live';
  let fallback = null;
  const started = Date.now();
  try {
    if (source === 'live') {
      const ok = await probeLive();
      if (!ok) {
        source = 'relay';
        fallback = 'CoinGecko is unreachable from this browser; using the relay snapshot';
        addLog('warn', fallback);
      }
    }
    if (source === 'relay' && !state.relay) throw new Error('No relay snapshot is configured. Add a CoinGecko key or open the app on an unrestricted network.');
    state.pipeline = { fetch: 'done', rules: 'active' };
    renderPipeline();
    const run = await runCycle({
      settings: state.settings,
      source,
      relay: state.relay,
      wallet: state.wallet,
      requestAttestation: silent ? false : state.settings.autoAttest,
      attestationGuard: (sig) => !isCoolingDown(sig, state.settings.thresholds.attestCooldownSeconds),
    });
    run.fallback_reason = fallback;
    run.mode = mode;
    run.duration_ms = Date.now() - started;
    state.run = run;
    state.history = addRun(run);
    state.pipeline = { fetch: 'done', rules: 'done', chain: run.solana?.degraded ? 'error' : 'done', attest: run.attestation?.status === 'sent' ? 'done' : run.attestation?.status === 'error' ? 'error' : 'idle' };
    if (run.attestation?.status === 'sent') {
      recordAttestation({ tokenId: run.headline.tokenId, rule: run.headline.rule, symbol: run.headline.symbol, signature: run.attestation.signature, reportHash: run.report_hash, at: run.attestation.confirmed_at ?? new Date().toISOString() });
      addLog('ok', `attested ${run.headline.symbol}: ${run.attestation.signature.slice(0, 18)}…`);
    }
    addLog('ok', `${run.tokens.length} tokens · ${run.signals.length} signals · ${run.source} · ${(run.duration_ms / 1000).toFixed(1)}s`);
    if (run.solana?.degraded) addLog('warn', 'Solana RPC unavailable; on-chain checks skipped');
    if (run.fallback_reason) toast('Live CoinGecko unreachable here — using hash-pinned relay data', '');
    if (!silent) toast(`Cycle complete · ${run.signals.length} signals`, 'ok');
    renderAll();
  } catch (error) {
    state.lastError = error.message || 'cycle failed';
    state.pipeline = { fetch: 'error' };
    addLog('err', `cycle failed: ${state.lastError}`);
    toast(`Cycle failed: ${state.lastError}`, 'err');
    renderAgent();
    renderPipeline();
  } finally {
    state.running = false;
    renderAgent();
    renderPipeline();
    if (state.auto) state.countdown = state.settings.cycleSeconds;
  }
}

function startAuto() {
  state.auto = true;
  state.countdown = state.settings.cycleSeconds;
  clearInterval(state.ticker);
  state.ticker = setInterval(() => {
    if (!state.auto) return;
    state.countdown -= 1;
    if (state.countdown <= 0) {
      state.countdown = state.settings.cycleSeconds;
      if (!state.running) executeCycle({ mode: 'auto' });
    }
    $('#cycle-countdown').textContent = `${state.countdown}s`;
  }, 1000);
  renderAgent();
}

function stopAuto() {
  state.auto = false;
  clearInterval(state.ticker);
  state.ticker = null;
  renderAgent();
}

/* ----------------------------------------------------------------- init */

function navigate(view) {
  state.view = view;
  $$('.view').forEach((el) => el.classList.toggle('is-active', el.id === `view-${view}`));
  $$('.nav-link').forEach((el) => el.classList.toggle('is-active', el.dataset.nav === view));
  if (view === 'runs') renderRuns();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function bindEvents() {
  document.addEventListener('click', async (event) => {
    const nav = event.target.closest('[data-nav]');
    if (nav) { navigate(nav.dataset.nav); return; }
    const close = event.target.closest('[data-close]');
    if (close) { closeModal(); return; }
    const filter = event.target.closest('[data-filter]');
    if (filter) { state.filter = filter.dataset.filter; renderFilters(); renderSignals(); return; }
    const token = event.target.closest('[data-token]');
    if (token) { showToken(token.dataset.token); return; }
    const signal = event.target.closest('[data-signal]');
    if (signal) { showSignal(signal.dataset.signal); return; }
    const run = event.target.closest('[data-run]');
    if (run) { showRun(run.dataset.run); return; }
    const action = event.target.closest('[data-action]');
    if (action) { await handleAction(action); return; }
    const copy = event.target.closest('[data-copy]');
    if (copy) { copyText(copy.dataset.copy); return; }
  });

  $('#run-btn').addEventListener('click', () => executeCycle({ mode: 'manual' }));
  $('#hero-run').addEventListener('click', () => executeCycle({ mode: 'manual' }));
  $('#wallet-btn').addEventListener('click', showWallet);
  $('#wallet-inline').addEventListener('click', showWallet);
  $('#settings-btn').addEventListener('click', showSettings);
  $('#auto-toggle').addEventListener('change', (e) => { if (e.target.checked) startAuto(); else stopAuto(); });
  $('#export-btn').addEventListener('click', () => {
    if (!state.run) return toast('No report to export', 'err');
    download(`tailsign-run-${state.run.run_id}.json`, JSON.stringify(exportPayload(state.run, state.settings), null, 2));
  });
  $('#export-all').addEventListener('click', () => {
    download('tailsign-history.json', JSON.stringify({ exported_at: new Date().toISOString(), runs: state.history }, null, 2));
  });
  $('#clear-runs').addEventListener('click', () => {
    if (!state.history.length) return;
    if (confirm('Clear the local run history?')) { clearHistory(); state.history = []; renderAll(); toast('History cleared'); }
  });
  window.addEventListener('online', () => addLog('info', 'network online'));
  window.addEventListener('offline', () => addLog('warn', 'network offline'));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });
}

async function handleAction(el) {
  const action = el.dataset.action;
  if (action === 'attest') {
    const signal = el.dataset.signal ? state.run?.signals.find((s) => s.id === el.dataset.signal) : null;
    const tokenId = el.dataset.token;
    const target = signal ?? (tokenId ? state.run?.tokens.find((t) => t.token.id === tokenId)?.decision : null);
    return attest(target);
  }
  if (action === 'fund') return openFund();
  if (action === 'wallet') return showWallet();
  if (action === 'copy') return copyText(el.dataset.value ?? '');
  if (action === 'generate-wallet') {
    if (state.wallet && !confirm('Replace the current wallet?')) return;
    state.wallet = generateWallet();
    saveWallet(state.wallet);
    state.balance = 0;
    addLog('ok', `wallet generated · ${state.wallet.address}`);
    renderAll();
    await showWallet();
    return toast('Devnet wallet generated — fund it from the faucet', 'ok');
  }
  if (action === 'import-wallet') {
    const secret = prompt('Paste the base64 secret key of a devnet wallet:');
    if (!secret) return;
    try { state.wallet = walletFromSecret(secret.trim()); saveWallet(state.wallet); state.balance = null; renderAll(); await showWallet(); toast('Wallet imported', 'ok'); }
    catch (error) { toast(`Invalid secret: ${error.message}`, 'err'); }
    return;
  }
  if (action === 'refresh-balance') return refreshBalance();
  if (action === 'reveal-wallet') {
    if (!state.wallet) return;
    if (!confirm('Show the secret key? Anyone with it controls this devnet burner.')) return;
    openModal('Secret key (devnet only)', `<p class="muted">Base64 keypair. This is a devnet burner stored in localStorage; never use it for mainnet funds.</p>
      <div class="form-row"><textarea rows="3" readonly>${esc(state.wallet.secretKey)}</textarea></div>
      <div class="modal-actions"><button class="btn btn-primary" data-close="1">Done</button></div>`);
    return;
  }
  if (action === 'clear-wallet') {
    if (!confirm('Remove the wallet from this browser? The on-chain account stays; you lose the local key.')) return;
    clearWallet();
    state.wallet = null;
    state.balance = null;
    renderAll();
    closeModal();
    return toast('Wallet removed');
  }
  if (action === 'test-memo') return sendTestMemo();
  if (action === 'download-run') {
    const run = state.history.find((r) => r.run_id === el.dataset.run) ?? state.run;
    if (run) download(`tailsign-run-${run.run_id}.json`, JSON.stringify(exportPayload(run, state.settings), null, 2));
    return;
  }
  if (action === 'reset-settings') {
    if (!confirm('Reset settings to defaults?')) return;
    state.settings = loadSettings();
    saveSettings({});
    toast('Settings reset (reload to clear URL overrides)');
    return;
  }
}

function bindSettings() {
  document.addEventListener('submit', (event) => {
    if (event.target.id !== 'settings-form') return;
    event.preventDefault();
    const next = {
      ...state.settings,
      coingeckoKey: $('#s-key').value.trim(),
      rpcMainnet: $('#s-rpc-main').value.trim() || state.settings.rpcMainnet,
      rpcDevnet: $('#s-rpc-devnet').value.trim() || state.settings.rpcDevnet,
      relayUrl: $('#s-relay').value.trim() || state.settings.relayUrl,
      cycleSeconds: Math.max(15, Number($('#s-cycle').value) || 60),
      forceRelay: $('#s-force-relay').checked,
      autoAttest: $('#s-auto').checked,
      thresholds: { ...DEFAULT_THRESHOLDS, ...(state.settings.thresholds ?? {}) },
    };
    const relayChanged = next.relayUrl !== state.settings.relayUrl;
    state.settings = next;
    saveSettings(next);
    state.liveProbe = null;
    closeModal();
    renderHeader();
    renderAgent();
    if (state.auto) state.countdown = next.cycleSeconds;
    toast('Settings saved', 'ok');
    if (relayChanged) loadRelay().then((relay) => { if (relay) renderAll(); });
  });
}

function renderRuleCatalog() {
  const el = $('#rule-catalog');
  if (!el) return;
  el.innerHTML = RULE_CATALOG.map((r) => `<div class="rule-row">
    <div class="rule-name"><span class="sev sev-${r.severity.split('/')[0]}">${esc(r.severity)}</span> ${esc(r.rule)}</div>
    <div class="rule-desc">${esc(r.description)}</div>
  </div>`).join('');
}

async function init() {
  bindEvents();
  bindSettings();
  renderRuleCatalog();
  renderAll();
  addLog('info', `tailsign v${'1.0.0'} · ${WATCHLIST.length} assets · ${hostOf(state.settings.rpcMainnet)}`);
  if (state.wallet) {
    addLog('info', `wallet loaded · ${shortAddress(state.wallet.address, 4, 4)}`);
    refreshBalance();
  }
  const relay = await loadRelay();
  if (relay) {
    await executeCycle({ mode: 'relay', silent: true });
  } else {
    renderAll();
  }
}

init();
