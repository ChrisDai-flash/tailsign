import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, sha256Hex, shortHash } from '../src/agent/hash.js';

test('canonicalJson sorts keys recursively', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } }), '{"a":{"c":[3,{"e":5,"f":4}],"d":2},"b":1}');
});

test('sha256Hex matches the known SHA-256 test vector', async () => {
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('shortHash keeps both ends visible', () => {
  assert.equal(shortHash('0123456789abcdef', 4, 4), '0123…cdef');
  assert.equal(shortHash(null), '—');
});
