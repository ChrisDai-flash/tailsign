# Tailsign

**A grounded long-tail market agent for Solana.** Tailsign watches a six-asset Solana watchlist, pulls live market data from CoinGecko, verifies each token against its on-chain mint, applies a transparent rule engine, and produces a hash-pinned decision report. When a rule fires, the decision hash can be written to Solana devnet as a Memo transaction.

Built from scratch for the Superteam Earn **Long Tail** hackathon (AI Agents track) between 12 and 14 December 2026; the repository's first commit is 14 December 2026.

- **Live app:** https://chrisdai-flash.github.io/tailsign/
- **Demo video (46 seconds):** [demo/tailsign-demo.mp4](demo/tailsign-demo.mp4) — repository copy; the public YouTube/Loom/X upload is linked from the Superteam submission.
- **Repository:** https://github.com/ChrisDai-flash/tailsign

![Tailsign dashboard](screenshots/01-dashboard.png)

## Why this exists

Long-tail assets are where a solo trader has the least coverage and the most misinformation. A generic chatbot can write a confident paragraph about a token; it cannot prove which price it read, which mint it checked, or when it made the call. Tailsign is built around the opposite constraint:

- every number is read from CoinGecko or Solana in the same cycle;
- every cycle has a SHA-256 provenance trail;
- every decision has structured evidence and a source link;
- a no-action cycle is recorded as a **monitor** decision, not padded into a trade;
- a decision can be attested on Solana devnet so its timestamp and hash are publicly verifiable.

The agent is deliberately a policy engine, not an LLM narrator. The output is boring on purpose: if the data does not cross a threshold, Tailsign says so. That is the reliability property the track asks for.

## What happens in one cycle

```
observe          evaluate                 decide                attest
CoinGecko   →    Solana mint checks   →   rule engine      →   optional devnet memo
/coins/markets   supply/authorities       severity + evidence     report_hash[:32]
sparkline=true   holder concentration     report_hash             Memo program
```

1. **Observe.** One CoinGecko `/api/v3/coins/markets` request covers six assets, including 7-day sparklines and 1h/24h/7d changes.
2. **Verify on-chain.** For each SPL token, Tailsign reads the mint account, supply, mint/freeze authority, and largest token accounts from Solana mainnet RPC. Native SOL uses `getSupply()`.
3. **Evaluate.** Nine transparent rules turn those readings into signals with severity, confidence, and evidence. Cross-checks include on-chain supply vs CoinGecko `total_supply`.
4. **Decide.** The highest-severity signal becomes the headline. If none fire, the cycle records `monitor`.
5. **Pin.** The run is canonicalized and hashed. The hash is shown in the UI and can be exported with the full run JSON.
6. **Attest (optional).** A devnet burner signs a Memo transaction containing the report hash prefix, symbol, rule, and timestamp. Any explorer can verify it.

## Watchlist

All mints are Solana mainnet mints and are verifiable on [Explorer](https://explorer.solana.com/).

| Asset | CoinGecko id | Mint |
| --- | --- | --- |
| SOL (native) | `solana` | native |
| JUP | `jupiter-exchange-solana` | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` |
| PYTH | `pyth-network` | `HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3` |
| WIF | `dogwifcoin` | `EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm` |
| JTO | `jito-governance-token` | `jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL` |
| MNDE | `marinade` | `MNDEFzGvMt87ueuHvVU9VcTqsAP5b3fTGPsHuuPA5ey` |

## Quick start

Requirements: Node.js 22+ and npm. No database, no server, no login.

```bash
git clone https://github.com/ChrisDai-flash/tailsign
cd tailsign
npm install
npm run dev          # http://127.0.0.1:5173
```

Production build:

```bash
npm run build
npm run preview      # serves dist/ at http://127.0.0.1:4173
```

The app starts by loading `public/data/relay.json` and running a cycle against it. If your network can reach `api.coingecko.com`, the **Run cycle** button uses the live API instead and the header switches from `relay` to `live · coingecko`.

Settings and URL parameters can override endpoints without a rebuild: `?forceRelay=1`, `?rpcMain=<url>`, `?rpcDevnet=<url>`, `?relay=<url>`.

### Environment

Copy `.env.example` if you want to set optional values. The static app reads settings from the UI; the CLI and relay script read the environment.

```bash
cp .env.example .env
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `COINGECKO_API_KEY` | no | Demo API key. The keyless endpoint works for this watchlist but has tighter limits. |
| `SOLANA_RPC_URL` | no | Defaults to `https://api.mainnet-beta.solana.com`. Used by the relay script and CLI. |
| `TAILSIGN_DEVNET_SECRET` | no | Base64 secret key of a **devnet-only** burner, used by the CLI to send memo attestations. |

Never commit a real key or secret. `.env` is gitignored.

## How CoinGecko API is used

One endpoint per cycle:

```
GET https://api.coingecko.com/api/v3/coins/markets
  ?vs_currency=usd
  &ids=solana,jupiter-exchange-solana,pyth-network,dogwifcoin,jito-governance-token,marinade
  &order=market_cap_desc&per_page=250&page=1
  &sparkline=true
  &price_change_percentage=1h,24h,7d
  &locale=en
```

Fields used by the rules:

| CoinGecko field | Used for |
| --- | --- |
| `current_price` | price display, 24h range position |
| `market_cap`, `total_volume` | turnover = volume / market cap |
| `price_change_percentage_24h_in_currency` | capitulation, breakout, reversal, overheated |
| `price_change_percentage_7d_in_currency` | reversal, overheated |
| `price_change_percentage_1h_in_currency` | stored for context |
| `high_24h`, `low_24h` | position inside the daily range |
| `sparkline_in_7d.price` | 7-day sparkline, sparkline volatility |
| `total_supply` | compared with on-chain SPL supply |

Implementation details:

- The request is made in `src/agent/coingecko.js` with a 20s timeout, a `Retry-After`-aware backoff for 429/5xx, and at most two retries.
- The **raw response body** is hashed with SHA-256. The URL, HTTP status, byte length, row count, fetch time, and hash are stored in `run.provenance`.
- If `COINGECKO_API_KEY` is set, it is sent as the `x-cg-demo-api-key` header from the browser only. The relay workflow can read it from repository secrets.
- If the browser cannot reach CoinGecko, the app falls back to the Actions-generated relay snapshot. The UI labels that source and shows the snapshot age; it never labels relay data as live.
- CoinGecko data is attributed in the UI footer, the receipt, and this README. Data provided by [CoinGecko](https://www.coingecko.com/en/api).

## How Solana is used

Tailsign uses Solana for two distinct jobs: **verification** (read-only, mainnet) and **attestation** (write, devnet only).

### Mainnet verification

For each SPL token in `src/agent/config.js`:

```js
connection.getParsedAccountInfo(mint)   // decimals, supply, mintAuthority, freezeAuthority
connection.getTokenLargestAccounts(mint) // top token accounts → concentration screen
connection.getSupply()                   // native SOL supply
```

The results add three things that price data cannot provide:

1. **Mint risk** — a live mint authority can dilute supply; a live freeze authority can freeze accounts. Both become signals, with the authority address in the evidence.
2. **Holder concentration** — top-1 and top-20 token-account shares. This is a first-pass screen (pool accounts are included), not a definitive holder table.
3. **Supply reconciliation** — on-chain supply is compared with CoinGecko's `total_supply`; a deviation above 2% is flagged as a data-quality signal.

### Devnet attestation

When a signal fires and a wallet is configured:

```
Program: MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr
Memo:    tailsign:v1:<started_at>:<SYMBOL>:<rule>:<report_hash first 32 hex chars>
Network: devnet
```

The UI generates a burner keypair in `localStorage`; the CLI reads `TAILSIGN_DEVNET_SECRET`. The wallet must hold a few thousand lamports for the fee. If it does not, Tailsign returns `INSUFFICIENT_FUNDS` with a faucet link and still keeps the off-chain report. The transaction signature and explorer link are stored in the run.

The burner is devnet-only by design. The app never asks for a mainnet wallet, never signs a mainnet transaction, and warns against sending mainnet funds to the address.

## Agent rules

Thresholds live in `DEFAULT_THRESHOLDS` (`src/agent/config.js`) and are visible in the app.

| Rule | Trigger | Severity |
| --- | --- | --- |
| `capitulation-volume` | 24h ≤ -6% **and** turnover ≥ 15% | high |
| `breakout-confirmed` | 24h ≥ +6%, turnover ≥ 8%, range position ≥ 75% | medium |
| `reversal-watch` | 7d ≤ -15% **and** 24h ≥ +3% | medium |
| `overheated` | 7d ≥ +25% **and** 24h ≤ -3% | medium |
| `thin-liquidity` | market cap < $100M **and** turnover < 2%; high if mcap < $10M **and** turnover < 0.1% | low/high |
| `mint-authority-live` | mint authority present | high if mcap < $50M, else medium |
| `freeze-authority-live` | freeze authority present | medium |
| `holder-concentration` | top-1 ≥ 25% **or** top-20 ≥ 90% | medium |
| `supply-mismatch` | abs(on-chain vs CoinGecko supply) > 2% | low |
| `monitor` | nothing fired | info |

Signals are sorted by severity, then confidence, then symbol. The headline is the first signal; the per-token decision is the highest-severity signal for that token.

## Provenance and hashes

| Artifact | Meaning |
| --- | --- |
| `coingecko.sha256` | SHA-256 of the exact CoinGecko response body |
| `relay.snapshot_sha256` | SHA-256 of the canonical relay snapshot (rows + Solana checks) |
| `report_hash` | SHA-256 of the canonical run object (all decisions, thresholds, provenance) |
| memo | first 128 bits of `report_hash`, written on devnet |

`canonicalJson` sorts object keys recursively, so the same inputs produce the same hash. Export a run from the UI (`Export JSON`) or run the CLI with `--out` to reproduce it.

## Relay mode

`api.coingecko.com` is blocked from some networks (including the sandbox used to build this project). To keep the demo honest and reproducible, `.github/workflows/deploy.yml` runs every 30 minutes:

1. `npm test`;
2. `npm run relay` — live CoinGecko + Solana mainnet calls, written to `public/data/relay.json` with hashes;
3. `npm run build`;
4. deploy to GitHub Pages.

The official mainnet RPC rate-limits `getTokenLargestAccounts` for CI IPs. When that happens the relay retries the holder read against `https://docs-demo.solana-mainnet.quiknode.pro/` and records which endpoint answered in `holderRpc`; price data always comes from the same CoinGecko request in that run.

The app probes live CoinGecko first. On failure it loads the relay and labels the cycle `relay`. You can force this with **Settings → Always use relay** or the URL parameter `?forceRelay=1`.

To build a snapshot manually:

```bash
npm run relay        # writes public/data/relay.json
```

Set `COINGECKO_API_KEY` / `SOLANA_RPC_URL` for a dedicated run.

## CLI

The same core runs headless:

```bash
npm run agent -- --live --out run.json
npm run agent -- --relay public/data/relay.json
npm run agent -- --relay public/data/relay.json --json
npm run agent -- --relay public/data/relay.json --watchlist solana,jupiter-exchange-solana
```

Attest the headline on devnet from the CLI:

```bash
export TAILSIGN_DEVNET_SECRET="<base64 devnet keypair>"
npm run agent -- --relay public/data/relay.json --attest --out run.json
```

The CLI prints the same brief the UI shows, plus a compact summary. It exits non-zero on fetch/build failure and points to relay mode when the network is restricted.

## Testing

```bash
npm test             # deterministic unit tests (node:test)
npm run test:live    # opt-in: real CoinGecko + Solana mainnet RPC
npm run build        # production bundle
```

Covered:

- rule engine math and each rule's trigger;
- canonical JSON and known SHA-256 vector;
- full `runCycle` with injected fetch/RPC;
- reproducibility of `report_hash` on identical inputs;
- relay fallback when RPC fails;
- attestation memo shape and `INSUFFICIENT_FUNDS` path;
- live API + mainnet mint read (opt-in).

## Deployment

GitHub Pages is the reference deployment. The workflow needs **Settings → Pages → Source: GitHub Actions**. It runs on push to `main`, every 30 minutes, and manually via `workflow_dispatch`. The build is a static `dist/` directory; there is no server component.

## Screenshots

![Dashboard](screenshots/01-dashboard.png)
![Signals and hash-pinned receipt](screenshots/02-signals.png)
![Signal evidence](screenshots/03-signal-evidence.png)
![Attestation-ready receipt](screenshots/04-receipt.png)

## Demo video

[demo/tailsign-demo.mp4](demo/tailsign-demo.mp4) (46 seconds, under the 3-minute limit). The video shows: a live cycle against the relay, the wallet, a signal's evidence, the hash-pinned receipt, the run history, and the rule catalog.

The recording is the same file referenced at the top of this README. It keeps the attestation in its honest `MANUAL` state: no devnet SOL was available to the build environment, so no attestation transaction is signed in the video. The attestation path itself is covered by tests and the receipt explains the funding requirement.

## Limitations and honesty

- The relay exists because of network restrictions, not because the app avoids live APIs. Live mode is the default whenever CoinGecko is reachable.
- Holder concentration uses raw largest token accounts; AMM pool accounts are not filtered. It is a screen, not a definitive holder table.
- The attestation wallet is a devnet burner. No mainnet transaction is ever signed.
- Market data is a snapshot, not a trading feed. Tailsign is a monitoring and decision-logging agent, not an execution bot.
- The rule thresholds are deliberately simple and visible. They are not investment advice.

## License

MIT. See [LICENSE](LICENSE).

Market data by [CoinGecko](https://www.coingecko.com/en/api). On-chain data by [Solana](https://solana.com/).
