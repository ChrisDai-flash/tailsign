#!/usr/bin/env node
// Builds the hash-pinned relay snapshot used when a browser cannot reach
// CoinGecko or Solana RPC directly. Runs in GitHub Actions on a schedule.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COINGECKO_BASE, RPC_MAINNET, WATCHLIST } from '../src/agent/config.js';
import { fetchMarkets } from '../src/agent/coingecko.js';
import { canonicalJson, sha256Hex } from '../src/agent/hash.js';
import { checkMint, checkWatchlist } from '../src/agent/solana.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const outPath = resolve(root, arg('out', 'public/data/relay.json'));
const apiKey = arg('key', process.env.COINGECKO_API_KEY || '');
const rpcUrl = arg('rpc', process.env.SOLANA_RPC_URL || RPC_MAINNET);
const skipChain = process.argv.includes('--no-chain');

async function main() {
  const startedAt = new Date().toISOString();
  console.log(`[relay] CoinGecko markets for ${WATCHLIST.length} assets`);
  const market = await fetchMarkets({
    ids: WATCHLIST.map((t) => t.id),
    apiKey,
    baseUrl: process.env.COINGECKO_BASE || COINGECKO_BASE,
    retries: 4,
  });
  console.log(`[relay] ${market.rows.length} rows · sha256 ${market.provenance.sha256.slice(0, 16)}…`);

  let solana;
  if (skipChain) {
    solana = {
      rpc: rpcUrl,
      network: 'mainnet-beta',
      checked_at: new Date().toISOString(),
      slot: null,
      degraded: false,
      results: {},
      errors: [],
      skipped: true,
    };
  } else {
    console.log(`[relay] Solana mainnet checks via ${rpcUrl}`);
    solana = await checkWatchlist(WATCHLIST, { rpcUrl });
    const holderRpc = process.env.SOLANA_HOLDER_RPC || 'https://docs-demo.solana-mainnet.quiknode.pro/';
    const missingHolders = WATCHLIST.filter((t) => t.mint && solana.results[t.id]?.found && solana.results[t.id]?.top1Share == null);
    if (missingHolders.length) {
      console.log(`[relay] holder data missing for ${missingHolders.map((t) => t.symbol).join(',')} — retrying via ${holderRpc}`);
      for (const token of missingHolders) {
        try {
          const fallback = await checkMint({ mint: token.mint, rpcUrl: holderRpc });
          if (fallback.top1Share != null) {
            solana.results[token.id] = {
              ...solana.results[token.id],
              top1Share: fallback.top1Share,
              top20Share: fallback.top20Share,
              largest: fallback.largest,
              holderRpc,
              holderError: null,
            };
          }
        } catch (error) {
          console.log(`[relay] holder fallback failed for ${token.symbol}: ${error.message}`);
        }
      }
    }
    console.log(`[relay] slot ${solana.slot ?? 'n/a'} · ${Object.keys(solana.results).length} mints · ${solana.errors.length} errors`);
  }

  const payload = {
    schema: 'tailsign.relay.v1',
    generated_at: new Date().toISOString(),
    generated_by: 'scripts/relay.mjs',
    watchlist: WATCHLIST.map((t) => ({ id: t.id, symbol: t.symbol, mint: t.mint })),
    coingecko: {
      ...market.provenance,
      source: 'relay',
      rows: market.rows,
    },
    solana,
    attribution: {
      market_data: 'CoinGecko API — https://www.coingecko.com/en/api',
      onchain: 'Solana mainnet-beta via JSON-RPC',
    },
  };
  payload.snapshot_sha256 = await sha256Hex(canonicalJson(payload));
  payload.build = {
    started_at: startedAt,
    finished_at: new Date().toISOString(),
  };

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  console.log(`[relay] wrote ${outPath}`);
  console.log(`[relay] snapshot_sha256 ${payload.snapshot_sha256}`);
}

main().catch((error) => {
  console.error(`[relay] failed: ${error.message}`);
  process.exitCode = 1;
});
