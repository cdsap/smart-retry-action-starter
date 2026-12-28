import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalize, tokenize} from '../dist/preprocessing.js';
test('preserves dependency status', () => {
  assert.deepEqual(tokenize(normalize('2026-12-28T00:00:00Z HTTP 429 Too Many Requests')), ['http','429','too','many','requests']);
});
test('redacts token and abstains on oversized or non-ascii input', () => {
  assert.equal(normalize('token=example'), 'redacted');
  assert.equal(normalize('https://user:pass@example.com/repo'), 'https://redacted@example.com/repo');
  assert.equal(normalize('ghp_abc123456789'), 'redacted');
  assert.equal(normalize('\x1b[31mHTTP 429\x1b[0m'), 'HTTP 429');
  assert.equal(normalize('a'.repeat(65537)), null);
  assert.equal(normalize('non-ascii ✓'), null);
  assert.deepEqual(tokenize('!!!'), []);
});
