import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from '@solana/web3.js';
import { MEMO_PROGRAM_ID, RPC_DEVNET, RPC_MAINNET, explorerAddress, explorerTx } from './config.js';

const MEMO_PROGRAM = new PublicKey(MEMO_PROGRAM_ID);
const LAMPORTS_PER_SOL = 1_000_000_000;

export function shortAddress(address, head = 4, tail = 4) {
  if (!address) return '—';
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export function connectionFor(rpcUrl, commitment = 'confirmed') {
  return new Connection(rpcUrl || RPC_MAINNET, { commitment });
}

export function generateWallet() {
  const kp = Keypair.generate();
  return {
    address: kp.publicKey.toBase58(),
    secretKey: Buffer.from(kp.secretKey).toString('base64'),
    createdAt: new Date().toISOString(),
  };
}

export function keypairFromWallet(wallet) {
  if (!wallet?.secretKey) throw new Error('Wallet has no secret key');
  return Keypair.fromSecretKey(Uint8Array.from(Buffer.from(wallet.secretKey, 'base64')));
}

export function walletFromSecret(secretBase64) {
  const kp = Keypair.fromSecretKey(Uint8Array.from(Buffer.from(secretBase64, 'base64')));
  return {
    address: kp.publicKey.toBase58(),
    secretKey: Buffer.from(kp.secretKey).toString('base64'),
    createdAt: new Date().toISOString(),
  };
}

export async function getBalanceSol(rpcUrl, address) {
  const connection = connectionFor(rpcUrl);
  const lamports = await connection.getBalance(new PublicKey(address));
  return lamports / LAMPORTS_PER_SOL;
}

async function checkNative(connection, slot) {
  const supply = await connection.getSupply();
  const total = supply.value.total / LAMPORTS_PER_SOL;
  return {
    found: true,
    mint: null,
    native: true,
    slot,
    decimals: 9,
    supplyUi: total,
    mintAuthority: null,
    freezeAuthority: null,
    top1Share: null,
    top20Share: null,
    largest: [],
  };
}

export async function checkMint({ mint, rpcUrl = RPC_MAINNET, coingeckoTotalSupply = null } = {}) {
  const connection = connectionFor(rpcUrl);
  const slot = await connection.getSlot('confirmed');
  if (!mint) return checkNative(connection, slot);

  const info = await connection.getParsedAccountInfo(new PublicKey(mint));
  const parsed = info.value?.data?.parsed?.info;
  if (!parsed) {
    return { found: false, mint, slot, error: 'Mint account not found or not an SPL mint' };
  }
  const supplyRaw = Number(parsed.supply ?? 0);
  const decimals = Number(parsed.decimals ?? 0);
  const supplyUi = supplyRaw / 10 ** decimals;

  let largest = [];
  let top1Share = null;
  let top20Share = null;
  let holderError = null;
  try {
    let accounts = null;
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        accounts = await connection.getTokenLargestAccounts(new PublicKey(mint));
        break;
      } catch (error) {
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
      }
    }
    if (!accounts) throw lastError;
    largest = accounts.value.map((a) => ({ address: a.address, uiAmount: a.uiAmount ?? 0 }));
    if (supplyUi > 0 && largest.length) {
      const sum = largest.reduce((acc, a) => acc + a.uiAmount, 0);
      top1Share = largest[0].uiAmount / supplyUi;
      top20Share = sum / supplyUi;
    }
  } catch (error) {
    holderError = error.message || 'getTokenLargestAccounts failed';
  }

  const supplyVsCoingecko = coingeckoTotalSupply && coingeckoTotalSupply > 0
    ? (supplyUi - coingeckoTotalSupply) / coingeckoTotalSupply
    : null;

  return {
    found: true,
    mint,
    native: false,
    slot,
    decimals,
    supplyUi,
    supplyVsCoingecko,
    mintAuthority: parsed.mintAuthority ?? null,
    freezeAuthority: parsed.freezeAuthority ?? null,
    top1Share,
    top20Share,
    holderError,
    largest: largest.slice(0, 5),
    explorer: explorerAddress(mint, 'mainnet-beta'),
  };
}

export async function checkWatchlist(tokens, { rpcUrl = RPC_MAINNET } = {}) {
  const results = {};
  const errors = [];
  for (const token of tokens) {
    try {
      results[token.id] = await checkMint({ mint: token.mint, rpcUrl });
    } catch (error) {
      results[token.id] = { found: false, mint: token.mint, error: error.message || 'RPC error' };
      errors.push({ token: token.id, error: error.message || 'RPC error' });
    }
  }
  const anyFound = Object.values(results).some((r) => r.found);
  return {
    rpc: rpcUrl,
    network: 'mainnet-beta',
    checked_at: new Date().toISOString(),
    slot: Object.values(results).find((r) => r.slot)?.slot ?? null,
    degraded: !anyFound,
    results,
    errors,
  };
}

export async function attestMemo({ rpcUrl = RPC_DEVNET, wallet, memo, commitment = 'confirmed' }) {
  if (!wallet?.secretKey) throw new Error('No agent wallet configured');
  if (!memo || memo.length > 500) throw new Error('Memo must be 1-500 characters');
  const kp = keypairFromWallet(wallet);
  const connection = connectionFor(rpcUrl);
  const balance = await connection.getBalance(kp.publicKey);
  const fee = 5000;
  if (balance < fee) {
    const error = new Error(`Agent wallet has ${(balance / LAMPORTS_PER_SOL).toFixed(6)} SOL; a memo transaction needs ~0.000005 SOL. Fund it on devnet first.`);
    error.code = 'INSUFFICIENT_FUNDS';
    error.address = kp.publicKey.toBase58();
    error.faucetUrl = `https://faucet.solana.com/?address=${kp.publicKey.toBase58()}`;
    throw error;
  }
  const instruction = new TransactionInstruction({
    programId: MEMO_PROGRAM,
    keys: [],
    data: Buffer.from(memo, 'utf8'),
  });
  const transaction = new Transaction().add(instruction);
  transaction.feePayer = kp.publicKey;
  const latest = await connection.getLatestBlockhash(commitment);
  transaction.recentBlockhash = latest.blockhash;
  transaction.sign(kp);
  const signature = await connection.sendRawTransaction(transaction.serialize(), {
    skipPreflight: false,
    preflightCommitment: commitment,
  });
  await connection.confirmTransaction({ signature, blockhash: latest.blockhash, lastValidBlockHeight: latest.lastValidBlockHeight }, commitment);
  let slot = null;
  let logs = [];
  try {
    const confirmed = await connection.getTransaction(signature, { commitment, maxSupportedTransactionVersion: 0 });
    slot = confirmed?.slot ?? null;
    logs = confirmed?.meta?.logMessages ?? [];
  } catch { /* confirmation is best-effort; the signature is authoritative */ }
  return {
    status: 'sent',
    network: 'devnet',
    rpc: rpcUrl,
    wallet: kp.publicKey.toBase58(),
    signature,
    memo,
    slot,
    logs,
    explorer_url: explorerTx(signature, 'devnet'),
    confirmed_at: new Date().toISOString(),
  };
}

export function buildAttestationMemo({ reportHash, symbol, rule, timestamp }) {
  const ts = timestamp ?? new Date().toISOString();
  return `tailsign:v1:${ts}:${symbol}:${rule}:${reportHash.slice(0, 32)}`;
}

export const SOLANA = { RPC_MAINNET, RPC_DEVNET, LAMPORTS_PER_SOL };
