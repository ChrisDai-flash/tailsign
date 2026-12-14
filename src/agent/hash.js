const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

function toHex(bytes) {
  let out = '';
  for (const b of bytes) out += HEX[b];
  return out;
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export function canonicalJson(value) {
  return stableStringify(value);
}

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(input);
  if (!globalThis.crypto?.subtle) {
    throw new Error('WebCrypto is unavailable in this runtime');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return toHex(new Uint8Array(digest));
}

export function shortHash(hash, head = 8, tail = 6) {
  if (!hash) return '—';
  return `${hash.slice(0, head)}…${hash.slice(-tail)}`;
}
