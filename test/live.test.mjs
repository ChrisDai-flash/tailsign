import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchMarkets } from '../src/agent/coingecko.js';
import { checkMint } from '../src/agent/solana.js';
import { WATCHLIST } from '../src/agent/config.js';

const live = process.env.LIVE_TESTS === '1';

test('live: CoinGecko /coins/markets returns every watchlist row', { skip: !live }, async () => {
  const result = await fetchMarkets({ ids: WATCHLIST.map((t) => t.id), retries: 1 });
  assert.equal(result.rows.length, WATCHLIST.length);
  assert.match(result.provenance.sha256, /^[0-9a-f]{64}$/);
  assert.ok(result.rows.every((r) => typeof r.current_price === 'number'));
  assert.ok(result.rows.every((r) => Array.isArray(r.sparkline_in_7d?.price) && r.sparkline_in_7d.price.length > 24));
});

test('live: Solana mainnet mint read returns supply and authorities', { skip: !live }, async () => {
  const jup = WATCHLIST.find((t) => t.symbol === 'JUP');
  const check = await checkMint({ mint: jup.mint, rpcUrl: process.env.SOLANA_RPC_URL || undefined });
  assert.equal(check.found, true);
  assert.ok(check.supplyUi > 0);
  assert.ok(check.slot > 0);
  assert.equal(typeof check.decimals, 'number');
  assert.ok('mintAuthority' in check);
});
