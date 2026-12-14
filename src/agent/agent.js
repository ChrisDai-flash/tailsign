import { APP_VERSION, DEFAULT_THRESHOLDS, SEVERITY_ORDER, WATCHLIST } from './config.js';
import { fetchMarkets } from './coingecko.js';
import { canonicalJson, sha256Hex, shortHash } from './hash.js';
import { evaluateToken, fmtCompact, fmtPct, fmtPrice, fmtShare, sortSignals } from './rules.js';
import { attestMemo, buildAttestationMemo, checkWatchlist } from './solana.js';

export const RUN_SCHEMA = 'tailsign.run.v1';

function randomId() {
  const bytes = new Uint8Array(6);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function compactOnchain(check) {
  if (!check) return { found: false, error: 'not checked' };
  return {
    found: check.found,
    native: check.native ?? false,
    mint: check.mint ?? null,
    slot: check.slot ?? null,
    supplyUi: check.supplyUi ?? null,
    supplyVsCoingecko: check.supplyVsCoingecko ?? null,
    mintAuthority: check.mintAuthority ?? null,
    freezeAuthority: check.freezeAuthority ?? null,
    top1Share: check.top1Share ?? null,
    top20Share: check.top20Share ?? null,
    holderError: check.holderError ?? null,
    explorer: check.explorer ?? null,
    error: check.error ?? null,
  };
}

export function composeBrief(run) {
  const lines = [];
  const when = run.started_at;
  lines.push(`TAILSIGN · cycle ${when}`);
  lines.push(`watchlist ${run.tokens.length} · CoinGecko ${run.provenance?.sha256 ? shortHash(run.provenance.sha256) : 'n/a'} · Solana ${run.solana?.slot ? `slot ${run.solana.slot}` : 'on-chain data unavailable'}`);
  lines.push('');
  for (const token of run.tokens) {
    const m = token.metrics;
    lines.push(`${token.token.symbol.padEnd(6)} ${fmtPrice(m.price).padEnd(10)} 24h ${fmtPct(m.ch24).padEnd(8)} 7d ${fmtPct(m.ch7).padEnd(8)} turnover ${fmtShare(m.turnover).padEnd(7)} ${token.decision.severity.toUpperCase()}`);
  }
  lines.push('');
  if (run.headline && run.headline.rule !== 'monitor') {
    lines.push(`HEADLINE · ${run.headline.symbol} · ${run.headline.rule} (${run.headline.severity}, confidence ${run.headline.confidence})`);
    lines.push(run.headline.detail);
    for (const item of run.headline.evidence.slice(0, 3)) {
      lines.push(`  · ${item.label}: ${item.value}${item.url ? ` — ${item.url}` : ''}`);
    }
  } else {
    lines.push('HEADLINE · no rule fired this cycle; the agent recorded a grounded no-action decision.');
  }
  lines.push('');
  lines.push(`Data source: ${run.source === 'relay' ? 'GitHub Actions relay snapshot (real CoinGecko response, hash-pinned)' : 'live CoinGecko API'}${run.provenance?.fetched_at ? `, fetched ${run.provenance.fetched_at}` : ''}.`);
  if (run.solana?.errors?.length) {
    lines.push(`On-chain notes: ${run.solana.errors.length} mint check(s) failed; see run JSON.`);
  }
  lines.push(`Report hash: ${run.report_hash ?? '(computed at runtime)'}`);
  return lines.join('\n');
}

function tokenRowFor(rowsById, token) {
  const row = rowsById[token.id];
  if (!row) {
    return {
      id: token.id,
      symbol: token.symbol,
      name: token.name,
      current_price: null,
      market_cap: null,
      total_volume: null,
      price_change_percentage_24h: null,
      price_change_percentage_7d_in_currency: null,
      sparkline_in_7d: { price: [] },
      missing: true,
    };
  }
  return row;
}

export async function runCycle({
  settings,
  source = 'live',
  relay = null,
  fetchImpl,
  onchainImpl = checkWatchlist,
  attestImpl = attestMemo,
  wallet = null,
  now = () => new Date(),
  attestationGuard = null,
  nonce = randomId,
  requestAttestation = null,
} = {}) {
  const started = now();
  const startedAt = started.toISOString();
  const thresholds = { ...DEFAULT_THRESHOLDS, ...(settings?.thresholds ?? {}) };
  const enabledIds = settings?.watchlist?.length ? settings.watchlist : WATCHLIST.map((t) => t.id);
  const tokens = WATCHLIST.filter((t) => enabledIds.includes(t.id));

  let rows;
  let provenance;
  if (source === 'relay') {
    if (!relay?.coingecko?.rows) throw new Error('Relay snapshot is missing CoinGecko rows');
    const { rows: relayRows, ...relayProvenance } = relay.coingecko;
    rows = relayRows;
    provenance = { ...relayProvenance, source: 'relay' };
  } else {
    const result = await fetchMarkets({
      ids: tokens.map((t) => t.id),
      apiKey: settings?.coingeckoKey || '',
      baseUrl: settings?.coingeckoBase || undefined,
      fetcher: fetchImpl,
    });
    rows = result.rows;
    provenance = result.provenance;
  }

  const rowsById = Object.fromEntries((rows || []).map((r) => [r.id, r]));
  if (!rowsById || Object.keys(rowsById).length === 0) throw new Error('CoinGecko returned no rows for this watchlist');

  let solana;
  let usedRelayChecks = false;
  if (source === 'relay' && relay?.solana?.results) {
    solana = { ...relay.solana, source: 'relay' };
    usedRelayChecks = true;
  } else {
    try {
      solana = await onchainImpl(tokens, { rpcUrl: settings?.rpcMainnet || undefined });
    } catch (error) {
      if (relay?.solana?.results) {
        solana = { ...relay.solana, source: 'relay', error: error.message };
        usedRelayChecks = true;
      } else {
        solana = { rpc: settings?.rpcMainnet, network: 'mainnet-beta', checked_at: startedAt, slot: null, degraded: true, results: {}, errors: [{ token: '*', error: error.message || 'RPC error' }] };
      }
    }
  }

  // Attach the CoinGecko total-supply comparison here so the rule engine can use one shape.
  for (const token of tokens) {
    const check = solana.results?.[token.id];
    const row = rowsById[token.id];
    if (check?.found && row && Number.isFinite(row.total_supply) && row.total_supply > 0 && check.supplyUi != null) {
      check.supplyVsCoingecko = (check.supplyUi - row.total_supply) / row.total_supply;
    }
  }

  const evaluated = tokens.map((token) => evaluateToken(tokenRowFor(rowsById, token), solana.results?.[token.id], thresholds, startedAt));
  const signals = sortSignals(evaluated.flatMap((e) => e.signals));
  const headline = signals[0] ?? evaluated.map((e) => e.decision).sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity])[0];

  const finished = now();
  const run = {
    schema: RUN_SCHEMA,
    version: APP_VERSION,
    run_id: `run_${started.getTime().toString(36)}_${nonce()}`,
    started_at: startedAt,
    finished_at: finished.toISOString(),
    duration_ms: Math.max(0, finished.getTime() - started.getTime()),
    source,
    provenance,
    solana: {
      rpc: solana.rpc,
      network: solana.network,
      checked_at: solana.checked_at,
      slot: solana.slot,
      degraded: Boolean(solana.degraded),
      source: usedRelayChecks ? 'relay' : 'live',
      errors: solana.errors ?? [],
      error: solana.error ?? null,
    },
    tokens: evaluated.map((e) => ({
      token: e.token,
      metrics: e.metrics,
      onchain: compactOnchain(e.onchain),
      decision: e.decision,
    })),
    signals,
    headline,
  };

  run.report_hash = await sha256Hex(canonicalJson(run));
  run.brief = composeBrief(run);

  const wantAttestation = requestAttestation ?? settings?.autoAttest ?? false;
  if (wantAttestation && headline && headline.rule !== 'monitor') {
    const memo = buildAttestationMemo({ reportHash: run.report_hash, symbol: headline.symbol, rule: headline.rule, timestamp: run.started_at });
    if (!wallet) {
      run.attestation = { status: 'skipped', reason: 'NO_WALLET', memo };
    } else if (attestationGuard && !attestationGuard({ tokenId: headline.tokenId, rule: headline.rule, symbol: headline.symbol, reportHash: run.report_hash })) {
      run.attestation = { status: 'skipped', reason: 'COOLDOWN', memo };
    } else {
      try {
        const result = await attestImpl({ rpcUrl: settings?.rpcDevnet, wallet, memo });
        run.attestation = { ...result, memo: result.memo ?? memo, tokenId: headline.tokenId, rule: headline.rule, symbol: headline.symbol, report_hash: run.report_hash };
      } catch (error) {
        run.attestation = {
          status: 'error',
          reason: error.code || 'ATTEST_FAILED',
          error: error.message || 'Attestation failed',
          address: error.address ?? wallet.address,
          faucet_url: error.faucetUrl ?? `https://faucet.solana.com/?address=${wallet.address}`,
          memo,
        };
      }
    }
  } else if (headline && headline.rule === 'monitor') {
    run.attestation = { status: 'skipped', reason: 'NO_ACTION' };
  } else {
    run.attestation = { status: 'skipped', reason: 'DISABLED' };
  }

  return run;
}

export function summarizeRun(run) {
  return {
    run_id: run.run_id,
    started_at: run.started_at,
    source: run.source,
    report_hash: run.report_hash,
    headline: run.headline ? { symbol: run.headline.symbol, rule: run.headline.rule, severity: run.headline.severity } : null,
    signals: run.signals.length,
    attestation: run.attestation?.status ?? 'none',
    cg_sha256: run.provenance?.sha256 ?? null,
    solana_slot: run.solana?.slot ?? null,
    tokens: run.tokens.map((t) => ({ symbol: t.token.symbol, price: t.metrics.price, ch24: t.metrics.ch24, turnover: t.metrics.turnover })),
  };
}

export { fmtCompact, fmtPct, fmtPrice, fmtShare };
