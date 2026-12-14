import { DEFAULT_SETTINGS } from './agent/config.js';

const KEY = {
  settings: 'tailsign.settings.v1',
  history: 'tailsign.history.v1',
  wallet: 'tailsign.wallet.v1',
  attestations: 'tailsign.attestations.v1',
};

function storage() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

function readJson(name, fallback) {
  const store = storage();
  if (!store) return fallback;
  try {
    const raw = store.getItem(KEY[name]);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(name, value) {
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(KEY[name], JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadSettings() {
  const stored = readJson('settings', {});
  const merged = {
    ...DEFAULT_SETTINGS,
    ...stored,
    thresholds: { ...DEFAULT_SETTINGS.thresholds, ...(stored.thresholds ?? {}) },
  };
  if (typeof location !== 'undefined') {
    const params = new URLSearchParams(location.search);
    if (params.get('rpcMain')) merged.rpcMainnet = params.get('rpcMain');
    if (params.get('rpcDevnet')) merged.rpcDevnet = params.get('rpcDevnet');
    if (params.get('relay')) merged.relayUrl = params.get('relay');
    if (params.get('cgBase')) merged.coingeckoBase = params.get('cgBase');
    if (params.get('forceRelay') === '1') merged.forceRelay = true;
    if (params.get('key')) merged.coingeckoKey = params.get('key');
  }
  return merged;
}

export function saveSettings(settings) {
  return writeJson('settings', settings);
}

export function loadHistory() {
  const history = readJson('history', []);
  return Array.isArray(history) ? history : [];
}

export function addRun(run, limit = 12) {
  const history = loadHistory();
  const next = [run, ...history.filter((r) => r.run_id !== run.run_id)].slice(0, limit);
  writeJson('history', next);
  return next;
}

export function clearHistory() {
  writeJson('history', []);
}

export function loadWallet() {
  return readJson('wallet', null);
}

export function saveWallet(wallet) {
  return writeJson('wallet', wallet);
}

export function clearWallet() {
  const store = storage();
  if (store) store.removeItem(KEY.wallet);
}

export function loadAttestations() {
  const list = readJson('attestations', []);
  return Array.isArray(list) ? list : [];
}

export function recordAttestation(record, limit = 50) {
  const list = loadAttestations();
  writeJson('attestations', [record, ...list].slice(0, limit));
}

export function isCoolingDown({ tokenId, rule, reportHash }, seconds = 3600) {
  if (!tokenId || !rule) return false;
  const now = Date.now();
  return loadAttestations().some((a) => {
    if (a.reportHash === reportHash) return true;
    const sameTarget = a.tokenId === tokenId && a.rule === rule;
    const at = Date.parse(a.at ?? '');
    return sameTarget && Number.isFinite(at) && now - at < seconds * 1000;
  });
}

export function exportPayload(run, settings) {
  return {
    exported_at: new Date().toISOString(),
    app: 'tailsign',
    settings: {
      watchlist: settings.watchlist,
      rpcMainnet: settings.rpcMainnet,
      rpcDevnet: settings.rpcDevnet,
      thresholds: settings.thresholds,
    },
    run,
    attestations: loadAttestations(),
  };
}
