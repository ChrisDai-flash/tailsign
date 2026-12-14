import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_THRESHOLDS } from '../src/agent/config.js';
import { computeMetrics, evaluateToken, fmtPct, fmtPrice, fmtShare, sortSignals } from '../src/agent/rules.js';

const now = '2026-12-14T00:00:00.000Z';

function row(overrides = {}) {
  return {
    id: 'solana',
    symbol: 'sol',
    name: 'Solana',
    current_price: 100,
    market_cap: 1_000,
    total_volume: 200,
    price_change_percentage_24h_in_currency: -8,
    price_change_percentage_7d_in_currency: -9,
    high_24h: 110,
    low_24h: 90,
    total_supply: 10,
    sparkline_in_7d: { price: [100, 110, 95] },
    ...overrides,
  };
}

test('computeMetrics derives turnover, range position and sparkline stats', () => {
  const m = computeMetrics(row());
  assert.equal(m.turnover, 0.2);
  assert.equal(m.rangePos, 0.5);
  assert.equal(m.sparkChange7d, -5);
  assert.ok(m.sparkVol7d > 0);
});

test('capitulation-volume fires on a heavy down day', () => {
  const out = evaluateToken(row(), null, DEFAULT_THRESHOLDS, now);
  const rules = out.signals.map((s) => s.rule);
  assert.deepEqual(rules, ['capitulation-volume']);
  assert.equal(out.decision.severity, 'high');
  assert.match(out.decision.detail, /-8\.00%/);
});

test('breakout-confirmed needs price, turnover and range position together', () => {
  const out = evaluateToken(
    row({
      current_price: 108,
      total_volume: 120,
      price_change_percentage_24h_in_currency: 7,
      price_change_percentage_7d_in_currency: 12,
    }),
    null,
    DEFAULT_THRESHOLDS,
    now,
  );
  assert.ok(out.signals.some((s) => s.rule === 'breakout-confirmed'));
});

test('thin-liquidity catches small caps with low turnover', () => {
  const out = evaluateToken(
    row({ market_cap: 50_000_000, total_volume: 100_000, price_change_percentage_24h_in_currency: 0.5 }),
    null,
    DEFAULT_THRESHOLDS,
    now,
  );
  assert.ok(out.signals.some((s) => s.rule === 'thin-liquidity'));
});

test('on-chain authorities, concentration and supply mismatch add evidence-backed rules', () => {
  const out = evaluateToken(
    row({ total_supply: 100 }),
    {
      found: true,
      mint: 'Mint111',
      mintAuthority: 'Auth111',
      freezeAuthority: 'Freeze111',
      top1Share: 0.3,
      top20Share: 0.95,
      supplyUi: 110,
      supplyVsCoingecko: 0.1,
    },
    DEFAULT_THRESHOLDS,
    now,
  );
  const rules = out.signals.map((s) => s.rule);
  assert.ok(rules.includes('mint-authority-live'));
  assert.ok(rules.includes('freeze-authority-live'));
  assert.ok(rules.includes('holder-concentration'));
  assert.ok(rules.includes('supply-mismatch'));
  const computed = computeMetrics(row({ total_supply: 100 }));
  assert.equal(computed.turnover, 0.2);
});

test('a quiet token records a monitor decision instead of inventing action', () => {
  const out = evaluateToken(
    row({
      current_price: 100,
      market_cap: 1_000_000_000,
      total_volume: 20_000_000,
      price_change_percentage_24h_in_currency: 0.4,
      price_change_percentage_7d_in_currency: 1,
    }),
    null,
    DEFAULT_THRESHOLDS,
    now,
  );
  assert.equal(out.signals.length, 0);
  assert.equal(out.decision.rule, 'monitor');
  assert.equal(out.decision.severity, 'info');
});

test('sortSignals orders high severity before medium and low', () => {
  const signals = [
    { severity: 'low', confidence: 0.9, symbol: 'A' },
    { severity: 'high', confidence: 0.8, symbol: 'B' },
    { severity: 'medium', confidence: 0.85, symbol: 'C' },
  ];
  assert.deepEqual(sortSignals(signals).map((s) => s.severity), ['high', 'medium', 'low']);
});

test('formatters stay readable at long-tail price scales', () => {
  assert.equal(fmtPrice(0.04201658), '$0.0420');
  assert.equal(fmtPrice(0.0042), '$0.004200');
  assert.equal(fmtPrice(57.31), '$57.31');
  assert.equal(fmtShare(0.0034), '0.3%');
  assert.equal(fmtPct(0), '+0.00%');
  assert.equal(fmtPct(null), '—');
});
