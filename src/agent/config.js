export const APP_VERSION = '1.0.0';
export const MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export const RPC_MAINNET = 'https://api.mainnet-beta.solana.com';
export const RPC_DEVNET = 'https://api.devnet.solana.com';

export const COINGECKO_BASE = 'https://api.coingecko.com/api/v3';
export const COINGECKO_ATTRIBUTION_URL = 'https://www.coingecko.com/en/api';

// Solana mints are hardcoded so every on-chain check is reproducible and auditable.
// Verify any mint on https://explorer.solana.com/address/<mint>
export const WATCHLIST = [
  {
    id: 'solana',
    symbol: 'SOL',
    name: 'Solana',
    native: true,
    mint: null,
    thesis: 'Reference asset: the chain the agent settles on.',
  },
  {
    id: 'jupiter-exchange-solana',
    symbol: 'JUP',
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    thesis: 'Liquidity router: turnover is a read on Solana DEX activity.',
  },
  {
    id: 'pyth-network',
    symbol: 'PYTH',
    name: 'Pyth Network',
    mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
    thesis: 'Market-data infrastructure with a long-tail ecosystem.',
  },
  {
    id: 'dogwifcoin',
    symbol: 'WIF',
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    thesis: 'High-beta memecoin: tests the risk rules where they matter.',
  },
  {
    id: 'jito-governance-token',
    symbol: 'JTO',
    name: 'Jito',
    mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
    thesis: 'Liquid staking and MEV: mid-cap with real protocol flows.',
  },
  {
    id: 'marinade',
    symbol: 'MNDE',
    name: 'Marinade',
    mint: 'MNDEFzGvMt87ueuHvVU9VcTqsAP5b3fTGPsHuuPA5ey',
    thesis: 'Liquid-staking governance in the long tail: real protocol, thin book.',
  },
];

export const DEFAULT_THRESHOLDS = {
  capitulationTurnover: 0.15,
  capitulationDrop: -6,
  breakoutGain: 6,
  breakoutTurnover: 0.08,
  breakoutRange: 0.75,
  reversal7d: -15,
  reversal24h: 3,
  overheated7d: 25,
  overheated24h: -3,
  thinMcap: 100_000_000,
  thinTurnover: 0.02,
  concentrationTop1: 0.25,
  concentrationTop20: 0.9,
  supplyMismatch: 0.02,
  attestCooldownSeconds: 3600,
};

export const DEFAULT_SETTINGS = {
  coingeckoKey: '',
  rpcMainnet: RPC_MAINNET,
  rpcDevnet: RPC_DEVNET,
  relayUrl: './data/relay.json',
  autoAttest: false,
  cycleSeconds: 60,
  watchlist: WATCHLIST.map((t) => t.id),
  thresholds: { ...DEFAULT_THRESHOLDS },
};

export const SEVERITY_ORDER = { high: 3, medium: 2, low: 1, info: 0 };

export function explorerTx(signature, cluster = 'devnet') {
  return `https://explorer.solana.com/tx/${signature}?cluster=${cluster}`;
}

export function explorerAddress(address, cluster = 'devnet') {
  return `https://explorer.solana.com/address/${address}?cluster=${cluster}`;
}
