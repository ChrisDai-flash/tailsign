import { SEVERITY_ORDER } from './config.js';

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

export function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export function fmtPrice(value) {
  if (value == null) return '—';
  if (value >= 1000) return `$${value.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  if (value >= 1) return `$${value.toFixed(2)}`;
  if (value >= 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(6)}`;
}

export function fmtPct(value, digits = 2) {
  if (value == null) return '—';
  return `${value >= 0 ? '+' : ''}${value.toFixed(digits)}%`;
}

export function fmtShare(ratio, digits = 1) {
  if (ratio == null || !Number.isFinite(ratio)) return '—';
  return `${(ratio * 100).toFixed(digits)}%`;
}

export function fmtCompact(value) {
  if (value == null) return '—';
  const abs = Math.abs(value);
  if (abs >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(value / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(2)}`;
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function stdev(values, avg) {
  if (values.length < 2) return null;
  const m = avg ?? mean(values);
  const variance = values.reduce((acc, v) => acc + (v - m) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function computeMetrics(row) {
  const price = num(row.current_price);
  const mcap = num(row.market_cap);
  const volume = num(row.total_volume);
  const ch1h = num(row.price_change_percentage_1h_in_currency ?? row.price_change_percentage_1h);
  const ch24 = num(row.price_change_percentage_24h_in_currency ?? row.price_change_percentage_24h);
  const ch7 = num(row.price_change_percentage_7d_in_currency ?? row.price_change_percentage_7d);
  const high = num(row.high_24h);
  const low = num(row.low_24h);
  const drawdownAth = num(row.ath_change_percentage);

  const spark = Array.isArray(row.sparkline_in_7d?.price)
    ? row.sparkline_in_7d.price.filter((p) => typeof p === 'number' && Number.isFinite(p))
    : [];
  const first = spark[0];
  const last = spark[spark.length - 1];
  const sparkChange7d = first > 0 ? ((last - first) / first) * 100 : null;
  const returns = spark.slice(1).map((p, i) => (p - spark[i]) / spark[i]).filter(Number.isFinite);
  const avg = mean(returns);
  const sd = stdev(returns, avg);
  const sparkVol7d = sd != null ? sd * Math.sqrt(Math.max(returns.length, 1)) * 100 : null;

  const turnover = mcap > 0 ? volume / mcap : null;
  const rangePos = high != null && low != null && high > low ? clamp((price - low) / (high - low), 0, 1) : null;

  return {
    price,
    mcap,
    volume,
    ch1h,
    ch24,
    ch7,
    high24h: high,
    low24h: low,
    turnover,
    rangePos,
    sparkChange7d,
    sparkVol7d,
    drawdownAth,
    spark,
  };
}

function evidence(label, value, url, key) {
  return { key: key ?? label, label, value, url };
}

export function evaluateToken(row, onchain, thresholds, nowIso) {
  const m = computeMetrics(row);
  const signals = [];
  const baseConfidence = onchain?.found ? 0.92 : 0.8;

  const add = (rule, severity, title, detail, items, confidence = baseConfidence) => {
    signals.push({
      id: `${row.id}:${rule}`,
      tokenId: row.id,
      symbol: (row.symbol || '').toUpperCase(),
      name: row.name,
      rule,
      severity,
      confidence: Math.round(confidence * 100) / 100,
      title,
      detail,
      evidence: items,
      metrics: {
        price: m.price,
        ch24: m.ch24,
        ch7: m.ch7,
        turnover: m.turnover,
        rangePos: m.rangePos,
      },
      createdAt: nowIso,
    });
  };

  if (m.turnover != null && m.ch24 != null && m.turnover >= thresholds.capitulationTurnover && m.ch24 <= thresholds.capitulationDrop) {
    add(
      'capitulation-volume',
      'high',
      'Heavy turnover into a sell-off',
      `${row.symbol?.toUpperCase()} is down ${fmtPct(m.ch24)} over 24h while ${fmtShare(m.turnover)} of market cap traded. That combination is a capitulation profile, not a quiet drift.`,
      [
        evidence('24h change', fmtPct(m.ch24), `https://www.coingecko.com/en/coins/${row.id}`),
        evidence('Volume / market cap', fmtShare(m.turnover), `https://www.coingecko.com/en/coins/${row.id}`),
        evidence('24h range position', m.rangePos == null ? '—' : `${(m.rangePos * 100).toFixed(0)}%`, null),
      ],
    );
  }

  if (m.ch24 != null && m.turnover != null && m.rangePos != null && m.ch24 >= thresholds.breakoutGain && m.turnover >= thresholds.breakoutTurnover && m.rangePos >= thresholds.breakoutRange) {
    add(
      'breakout-confirmed',
      'medium',
      'Volume-confirmed breakout',
      `${row.symbol?.toUpperCase()} is up ${fmtPct(m.ch24)} in 24h, sitting at ${(m.rangePos * 100).toFixed(0)}% of its daily range with ${fmtShare(m.turnover)} turnover. Price strength and participation are aligned.`,
      [
        evidence('24h change', fmtPct(m.ch24), `https://www.coingecko.com/en/coins/${row.id}`),
        evidence('Volume / market cap', fmtShare(m.turnover), null),
        evidence('24h range position', `${(m.rangePos * 100).toFixed(0)}%`, null),
      ],
    );
  }

  if (m.ch7 != null && m.ch24 != null && m.ch7 <= thresholds.reversal7d && m.ch24 >= thresholds.reversal24h) {
    add(
      'reversal-watch',
      'medium',
      'Reversal watch after a seven-day drawdown',
      `${row.symbol?.toUpperCase()} is ${fmtPct(m.ch7)} over 7d but ${fmtPct(m.ch24)} over the last 24h. A down-week with a positive 24h print is the first place a reversal can start; it is not confirmed yet.`,
      [
        evidence('7d change', fmtPct(m.ch7), `https://www.coingecko.com/en/coins/${row.id}`),
        evidence('24h change', fmtPct(m.ch24), null),
        evidence('7d sparkline change', fmtPct(m.sparkChange7d), null),
      ],
      0.82,
    );
  }

  if (m.ch7 != null && m.ch24 != null && m.ch7 >= thresholds.overheated7d && m.ch24 <= thresholds.overheated24h) {
    add(
      'overheated',
      'medium',
      'Overheated after a strong week',
      `${row.symbol?.toUpperCase()} gained ${fmtPct(m.ch7)} over 7d but gave back ${fmtPct(m.ch24)} in the last 24h. Strength is being sold; treat new entries with care.`,
      [
        evidence('7d change', fmtPct(m.ch7), `https://www.coingecko.com/en/coins/${row.id}`),
        evidence('24h change', fmtPct(m.ch24), null),
      ],
    );
  }

  if (m.mcap != null && m.turnover != null && m.mcap < thresholds.thinMcap && m.turnover < thresholds.thinTurnover) {
    const microCap = m.mcap < 10_000_000 && m.turnover < 0.001;
    add(
      'thin-liquidity',
      microCap ? 'high' : 'low',
      'Thin liquidity in the long tail',
      `${row.symbol?.toUpperCase()} has a ${fmtCompact(m.mcap)} market cap but only ${fmtShare(m.turnover)} turnover. Thin books amplify both entries and exits.`,
      [
        evidence('Market cap', fmtCompact(m.mcap), `https://www.coingecko.com/en/coins/${row.id}`),
        evidence('24h volume', fmtCompact(m.volume), null),
        evidence('Volume / market cap', fmtShare(m.turnover), null),
      ],
      microCap ? 0.9 : 0.85,
    );
  }

  if (onchain?.found) {
    if (onchain.mintAuthority) {
      const severity = (m.mcap ?? 0) < 50_000_000 ? 'high' : 'medium';
      add(
        'mint-authority-live',
        severity,
        'Mint authority is still live on-chain',
        `The Solana mint for ${row.symbol?.toUpperCase()} still has an authority that can mint new supply (${onchain.mintAuthority}). That is a structural dilution risk that price data alone cannot show.`,
        [
          evidence('Mint account', onchain.mint, `https://explorer.solana.com/address/${onchain.mint}`),
          evidence('Mint authority', onchain.mintAuthority, `https://explorer.solana.com/address/${onchain.mintAuthority}`),
          evidence('Freeze authority', onchain.freezeAuthority ?? 'none', null),
        ],
      );
    }
    if (onchain.freezeAuthority) {
      add(
        'freeze-authority-live',
        'medium',
        'Freeze authority is still live on-chain',
        `The mint for ${row.symbol?.toUpperCase()} retains a freeze authority (${onchain.freezeAuthority}). Token accounts can be frozen by that key.`,
        [
          evidence('Freeze authority', onchain.freezeAuthority, `https://explorer.solana.com/address/${onchain.freezeAuthority}`),
          evidence('Mint account', onchain.mint, `https://explorer.solana.com/address/${onchain.mint}`),
        ],
      );
    }
    if ((onchain.top1Share ?? 0) >= thresholds.concentrationTop1 || (onchain.top20Share ?? 0) >= thresholds.concentrationTop20) {
      add(
        'holder-concentration',
        'medium',
        'Holder concentration is elevated',
        `The largest token account holds ${fmtShare(onchain.top1Share ?? 0)} of supply; the top 20 hold ${fmtShare(onchain.top20Share ?? 0)}. Raw token accounts include pools, so treat this as a first-pass screen.`,
        [
          evidence('Top account share', fmtShare(onchain.top1Share ?? 0), `https://explorer.solana.com/address/${onchain.mint}`),
          evidence('Top 20 share', fmtShare(onchain.top20Share ?? 0), null),
          evidence('Circulating supply', onchain.supplyUi == null ? '—' : onchain.supplyUi.toLocaleString('en-US', { maximumFractionDigits: 0 }), null),
        ],
        0.78,
      );
    }
    if (onchain.supplyVsCoingecko != null && Math.abs(onchain.supplyVsCoingecko) > thresholds.supplyMismatch) {
      add(
        'supply-mismatch',
        'low',
        'On-chain supply and CoinGecko supply diverge',
        `On-chain total supply differs from CoinGecko's reported total by ${fmtPct(onchain.supplyVsCoingecko * 100, 2)}. This is a data-quality check: it can reflect burn/lock treatment, or a stale feed.`,
        [
          evidence('On-chain supply', onchain.supplyUi == null ? '—' : onchain.supplyUi.toLocaleString('en-US', { maximumFractionDigits: 0 }), `https://explorer.solana.com/address/${onchain.mint}`),
          evidence('CoinGecko total supply', num(row.total_supply) == null ? '—' : num(row.total_supply).toLocaleString('en-US', { maximumFractionDigits: 0 }), `https://www.coingecko.com/en/coins/${row.id}`),
          evidence('Deviation', fmtPct(onchain.supplyVsCoingecko * 100, 2), null),
        ],
        0.8,
      );
    }
  }

  const decision = signals.length
    ? signals.slice().sort((a, b) => (SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]) || (b.confidence - a.confidence))[0]
    : {
        id: `${row.id}:monitor`,
        tokenId: row.id,
        symbol: (row.symbol || '').toUpperCase(),
        name: row.name,
        rule: 'monitor',
        severity: 'info',
        confidence: baseConfidence,
        title: 'No rule fired — monitor',
        detail: `${row.symbol?.toUpperCase()} did not cross any threshold this cycle. Price ${fmtPrice(m.price)}, ${fmtPct(m.ch24)} 24h, ${fmtShare(m.turnover)} turnover.`,
        evidence: [
          evidence('Price', fmtPrice(m.price), `https://www.coingecko.com/en/coins/${row.id}`),
          evidence('24h change', fmtPct(m.ch24), null),
          evidence('Volume / market cap', fmtShare(m.turnover), null),
        ],
        metrics: { price: m.price, ch24: m.ch24, ch7: m.ch7, turnover: m.turnover, rangePos: m.rangePos },
        createdAt: nowIso,
      };

  return { token: { id: row.id, symbol: (row.symbol || '').toUpperCase(), name: row.name, image: row.image }, metrics: m, onchain: onchain ?? { found: false, error: 'not checked' }, signals, decision };
}

export function evaluateWatchlist(rows, checksById, thresholds, nowIso) {
  return rows.map((row) => evaluateToken(row, checksById?.[row.id], thresholds, nowIso));
}

export function sortSignals(signals) {
  return signals.slice().sort((a, b) => (SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]) || (b.confidence - a.confidence) || a.symbol.localeCompare(b.symbol));
}

export const RULE_CATALOG = [
  { rule: 'capitulation-volume', severity: 'high', description: '24h drop beyond the threshold while volume exceeds a large share of market cap.' },
  { rule: 'breakout-confirmed', severity: 'medium', description: '24h gain with above-threshold turnover and price near the top of the daily range.' },
  { rule: 'reversal-watch', severity: 'medium', description: 'A down week that has just turned positive over 24h.' },
  { rule: 'overheated', severity: 'medium', description: 'A strong week followed by a negative 24h print.' },
  { rule: 'thin-liquidity', severity: 'low/high', description: 'Small market cap with very low turnover; micro-caps below $10M and 0.1% turnover are high risk.' },
  { rule: 'mint-authority-live', severity: 'high/medium', description: 'Solana mint authority can still issue new supply.' },
  { rule: 'freeze-authority-live', severity: 'medium', description: 'Solana freeze authority can still freeze token accounts.' },
  { rule: 'holder-concentration', severity: 'medium', description: 'Top token accounts hold a large share of supply.' },
  { rule: 'supply-mismatch', severity: 'low', description: 'On-chain supply and CoinGecko total supply differ beyond tolerance.' },
  { rule: 'monitor', severity: 'info', description: 'No rule fired; the agent records a grounded no-action decision.' },
];
