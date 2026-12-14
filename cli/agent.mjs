#!/usr/bin/env node
// Headless agent runner. Reuses the exact browser core so a cycle can be
// reproduced, tested, or scheduled from a terminal.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { COINGECKO_BASE, DEFAULT_SETTINGS, RPC_MAINNET, WATCHLIST } from '../src/agent/config.js';
import { runCycle, summarizeRun } from '../src/agent/agent.js';
import { walletFromSecret } from '../src/agent/solana.js';

function arg(name, fallback = null) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const flag = (name) => process.argv.includes(`--${name}`);

async function main() {
  const relayPath = arg('relay', null);
  const source = relayPath || flag('relay-latest') ? 'relay' : 'live';
  const settings = {
    ...DEFAULT_SETTINGS,
    coingeckoKey: arg('key', process.env.COINGECKO_API_KEY || ''),
    coingeckoBase: arg('cg-base', process.env.COINGECKO_BASE || COINGECKO_BASE),
    rpcMainnet: arg('rpc', process.env.SOLANA_RPC_URL || RPC_MAINNET),
  };
  if (arg('watchlist')) {
    const wanted = arg('watchlist').split(',').map((s) => s.trim()).filter(Boolean);
    const known = WATCHLIST.filter((t) => wanted.includes(t.id) || wanted.includes(t.symbol.toLowerCase()));
    if (!known.length) throw new Error(`No known assets in --watchlist ${arg('watchlist')}`);
    settings.watchlist = known.map((t) => t.id);
  }

  let relay = null;
  if (source === 'relay') {
    const path = resolve(relayPath || 'public/data/relay.json');
    relay = JSON.parse(await readFile(path, 'utf8'));
  }

  const secret = arg('attest-secret', process.env.TAILSIGN_DEVNET_SECRET || '');
  const wallet = secret ? walletFromSecret(secret) : null;
  const requestAttestation = Boolean(wallet && (flag('attest') || arg('attest-secret')));

  const run = await runCycle({
    settings,
    source,
    relay,
    wallet,
    requestAttestation,
  });
  if (run.attestation?.status === 'sent') {
    console.log(`attestation: ${run.attestation.explorer_url}`);
  } else if (run.attestation?.status === 'error') {
    console.log(`attestation failed: ${run.attestation.error}`);
  }

  const outPath = arg('out', null);
  if (outPath) {
    await writeFile(resolve(outPath), `${JSON.stringify(run, null, 2)}\n`, 'utf8');
    console.log(`wrote ${resolve(outPath)}`);
  }
  if (flag('json')) {
    console.log(JSON.stringify(run, null, 2));
    return;
  }
  console.log(run.brief);
  console.log('');
  console.log('summary:', JSON.stringify(summarizeRun(run)));
  if (run.attestation?.memo) console.log('memo:', run.attestation.memo);
  if (run.headline?.rule && run.headline.rule !== 'monitor' && !wallet) {
    console.log('hint: add --attest with TAILSIGN_DEVNET_SECRET to pin this decision on devnet.');
  }
}

main().catch((error) => {
  console.error(`agent failed: ${error.message}`);
  if (/fetch failed|ENOTFOUND|ECONNRESET/i.test(error.message)) {
    console.error('hint: restricted network? run `npm run relay` on GitHub Actions, or pass --relay public/data/relay.json');
  }
  process.exitCode = 1;
});
