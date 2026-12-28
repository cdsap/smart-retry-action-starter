import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalize, tokenize} from '../dist/preprocessing.js';
test('preserves dependency status', () => {
  assert.deepEqual(tokenize(normalize('2026-12-28T00:00:00Z HTTP 429 Too Many Requests')), ['http','429','too','many','requests']);
});
test('redacts token and abstains on oversized input', () => {
  assert.equal(normalize('token=example'), 'redacted');
  assert.equal(normalize('a'.repeat(65537)), null);
});
