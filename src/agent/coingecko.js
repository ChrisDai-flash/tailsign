import { COINGECKO_BASE } from './config.js';
import { sha256Hex } from './hash.js';

export class CoinGeckoError extends Error {
  constructor(message, { status, code, url } = {}) {
    super(message);
    this.name = 'CoinGeckoError';
    this.status = status;
    this.code = code;
    this.url = url;
  }
}

export function buildMarketsUrl(ids, baseUrl = COINGECKO_BASE) {
  const params = new URLSearchParams({
    vs_currency: 'usd',
    ids: ids.join(','),
    order: 'market_cap_desc',
    per_page: '250',
    page: '1',
    sparkline: 'true',
    price_change_percentage: '1h,24h,7d',
    locale: 'en',
  });
  return `${baseUrl.replace(/\/$/, '')}/coins/markets?${params.toString()}`;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function retryDelayMs(response, attempt) {
  const header = response?.headers?.get?.('retry-after');
  const seconds = header ? Number(header) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 15000);
  return Math.min(1500 * 2 ** attempt, 8000);
}

export async function fetchMarkets({
  ids,
  apiKey = '',
  baseUrl = COINGECKO_BASE,
  timeoutMs = 20000,
  retries = 2,
  fetcher = globalThis.fetch,
  sleep = defaultSleep,
} = {}) {
  if (!ids?.length) throw new CoinGeckoError('No token ids requested');
  const url = buildMarketsUrl(ids, baseUrl);
  let lastError;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = { accept: 'application/json' };
      if (apiKey) headers['x-cg-demo-api-key'] = apiKey;
      const response = await fetcher(url, { headers, signal: controller.signal, mode: 'cors' });
      const text = await response.text();
      if (!response.ok) {
        let body = null;
        try { body = JSON.parse(text); } catch { /* keep text */ }
        const message = body?.status?.error_message || body?.error || `CoinGecko HTTP ${response.status}`;
        const err = new CoinGeckoError(message, { status: response.status, code: body?.status?.error_code, url });
        if ((response.status === 429 || response.status >= 500) && attempt < retries) {
          lastError = err;
          await sleep(retryDelayMs(response, attempt));
          continue;
        }
        throw err;
      }
      let rows;
      try { rows = JSON.parse(text); } catch {
        throw new CoinGeckoError('CoinGecko returned invalid JSON', { status: response.status, url });
      }
      if (!Array.isArray(rows)) {
        throw new CoinGeckoError('CoinGecko returned an unexpected payload', { status: response.status, url });
      }
      const fetchedAt = new Date().toISOString();
      return {
        rows,
        provenance: {
          provider: 'CoinGecko',
          api: '/api/v3/coins/markets',
          url,
          fetched_at: fetchedAt,
          http_status: response.status,
          sha256: await sha256Hex(text),
          bytes: new TextEncoder().encode(text).length,
          row_count: rows.length,
          source: 'live',
          authenticated: Boolean(apiKey),
        },
      };
    } catch (error) {
      if (error.name === 'AbortError') {
        lastError = new CoinGeckoError(`CoinGecko request timed out after ${timeoutMs}ms`, { url });
      } else {
        lastError = error instanceof CoinGeckoError ? error : new CoinGeckoError(error.message || 'Network error', { url });
      }
      if (attempt < retries) {
        await sleep(retryDelayMs(null, attempt));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError;
}

export function marketUrlForToken(id) {
  return `https://www.coingecko.com/en/coins/${id}`;
}

export function apiUrlForToken(id) {
  return `${COINGECKO_BASE}/coins/${id}`;
}
