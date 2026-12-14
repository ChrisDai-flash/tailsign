import test from 'node:test';
import assert from 'node:assert/strict';
import { runCycle } from '../src/agent/agent.js';
import { buildAttestationMemo } from '../src/agent/solana.js';
import { DEFAULT_SETTINGS } from '../src/agent/config.js';

const NOW = new Date('2026-12-14T12:00:00.000Z');
const now = () => new Date(NOW);

const rows = [
  {
    id: 'solana',
    symbol: 'sol',
    name: 'Solana',
    current_price: 57.31,
    market_cap: 34_063_620_722,
    total_volume: 6_000_000_000,
    price_change_percentage_24h_in_currency: -7.5,
    price_change_percentage_7d_in_currency: -8.8,
    high_24h: 62,
    low_24h: 55,
    total_supply: 600_000_000,
    sparkline_in_7d: { price: [60, 59, 57.31] },
  },
  {
    id: 'jupiter-exchange-solana',
    symbol: 'jup',
    name: 'Jupiter',
    current_price: 0.200512,
    market_cap: 600_000_000,
    total_volume: 20_000_000,
    price_change_percentage_24h_in_currency: 1.2,
    price_change_percentage_7d_in_currency: -6,
    high_24h: 0.21,
    low_24h: 0.19,
    total_supply: 7_000_000_000,
    sparkline_in_7d: { price: [0.21, 0.2, 0.200512] },
  },
];

const solanaChecks = {
  rpc: 'https://rpc.test',
  network: 'mainnet-beta',
  checked_at: '2026-12-14T11:59:00.000Z',
  slot: 355_000_000,
  degraded: false,
  results: {
    solana: { found: true, mint: null, native: true, slot: 355_000_000, supplyUi: 600_000_000, mintAuthority: null, freezeAuthority: null },
    'jupiter-exchange-solana': {
      found: true,
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      slot: 355_000_000,
      supplyUi: 6_861_485_325.99,
      mintAuthority: 'JUPmintAuthority11111111111111111111111111',
      freezeAuthority: null,
      top1Share: 0.05,
      top20Share: 0.42,
      explorer: 'https://explorer.solana.com/address/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    },
  },
  errors: [],
};

function relayFixture() {
  return {
    schema: 'tailsign.relay.v1',
    generated_at: '2026-12-14T11:59:30.000Z',
    coingecko: {
      provider: 'CoinGecko',
      api: '/api/v3/coins/markets',
      url: 'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd',
      fetched_at: '2026-12-14T11:59:00.000Z',
      http_status: 200,
      sha256: 'a'.repeat(64),
      bytes: 1234,
      row_count: 2,
      authenticated: false,
      rows,
    },
    solana: solanaChecks,
  };
}

const settings = {
  ...DEFAULT_SETTINGS,
  watchlist: ['solana', 'jupiter-exchange-solana'],
};

test('relay cycle produces a reproducible hash-pinned report', async () => {
  const a = await runCycle({ settings, source: 'relay', relay: relayFixture(), now, nonce: () => 'fixed' });
  const b = await runCycle({ settings, source: 'relay', relay: relayFixture(), now, nonce: () => 'fixed' });
  assert.match(a.report_hash, /^[0-9a-f]{64}$/);
  assert.equal(a.report_hash, b.report_hash);
  assert.equal(a.source, 'relay');
  assert.equal(a.provenance.sha256, 'a'.repeat(64));
  assert.equal(a.tokens.length, 2);
  assert.ok(a.signals.some((s) => s.rule === 'capitulation-volume'));
  assert.ok(a.signals.some((s) => s.rule === 'mint-authority-live'));
  assert.equal(a.solana.slot, 355_000_000);
  assert.equal(a.attestation.status, 'skipped');
  assert.match(a.brief, /CoinGecko/);
  assert.match(a.brief, /Report hash:/);
});

test('live path calls the injected fetcher and on-chain reader once per cycle', async () => {
  const body = JSON.stringify(rows);
  let fetched = 0;
  const fetchImpl = async (url, init) => {
    fetched += 1;
    assert.match(url, /coins\/markets/);
    assert.equal(init.headers.accept, 'application/json');
    return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let chainCalls = 0;
  const onchainImpl = async () => {
    chainCalls += 1;
    return solanaChecks;
  };
  const run = await runCycle({ settings, source: 'live', fetchImpl, onchainImpl, now, nonce: () => 'live1' });
  assert.equal(fetched, 1);
  assert.equal(chainCalls, 1);
  assert.equal(run.source, 'live');
  assert.equal(run.provenance.http_status, 200);
  assert.match(run.provenance.sha256, /^[0-9a-f]{64}$/);
  assert.equal(run.tokens[0].onchain.supplyVsCoingecko, 0);
  assert.equal(run.tokens[1].onchain.supplyVsCoingecko, (6_861_485_325.99 - 7_000_000_000) / 7_000_000_000);
});

test('a failed RPC degrades to relay on-chain data instead of dropping the cycle', async () => {
  const run = await runCycle({
    settings,
    source: 'live',
    relay: relayFixture(),
    fetchImpl: async () => new Response(JSON.stringify(rows), { status: 200 }),
    onchainImpl: async () => {
      throw new Error('RPC 429');
    },
    now,
    nonce: () => 'degraded',
  });
  assert.equal(run.solana.source, 'relay');
  assert.equal(run.solana.error, 'RPC 429');
  assert.equal(run.solana.slot, 355_000_000);
});

test('attestation is attempted only for a non-monitor headline and records the memo', async () => {
  let seen = null;
  const run = await runCycle({
    settings,
    source: 'relay',
    relay: relayFixture(),
    now,
    nonce: () => 'attest1',
    wallet: { address: 'Wallet111', secretKey: 'secret' },
    requestAttestation: true,
    attestImpl: async ({ memo }) => {
      seen = memo;
      return { status: 'sent', signature: 'sig111', slot: 1, explorer_url: 'https://explorer.solana.com/tx/sig111?cluster=devnet' };
    },
  });
  assert.equal(run.attestation.status, 'sent');
  assert.equal(run.attestation.signature, 'sig111');
  assert.equal(seen, run.attestation.memo);
  assert.match(seen, /^tailsign:v1:2026-12-14T12:00:00.000Z:SOL:capitulation-volume:/);
});

test('memo payload keeps the documented shape', () => {
  const memo = buildAttestationMemo({ reportHash: 'f'.repeat(64), symbol: 'JUP', rule: 'reversal-watch', timestamp: '2026-12-14T12:00:00.000Z' });
  assert.equal(memo, `tailsign:v1:2026-12-14T12:00:00.000Z:JUP:reversal-watch:${'f'.repeat(32)}`);
});

test('an unfunded devnet wallet keeps the report and returns a faucet link', async () => {
  const run = await runCycle({
    settings,
    source: 'relay',
    relay: relayFixture(),
    now,
    nonce: () => 'unfunded',
    wallet: { address: 'Wallet111', secretKey: 'secret' },
    requestAttestation: true,
    attestImpl: async () => {
      const error = new Error('Agent wallet has 0 SOL');
      error.code = 'INSUFFICIENT_FUNDS';
      error.address = 'Wallet111';
      error.faucetUrl = 'https://faucet.solana.com/?address=Wallet111';
      throw error;
    },
  });
  assert.equal(run.attestation.status, 'error');
  assert.equal(run.attestation.reason, 'INSUFFICIENT_FUNDS');
  assert.match(run.attestation.faucet_url, /faucet\.solana\.com/);
  assert.match(run.report_hash, /^[0-9a-f]{64}$/);
});
