import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PREPROCESSING_VERSION, normalize, tokenize} from '../dist/preprocessing.js';
const GOLDEN_PATH = new URL('./fixtures/preprocessing-golden.json', import.meta.url);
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
test('matches shared preprocessing golden fixtures', () => {
  const fixture = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8'));
  assert.equal(fixture.preprocessing_version, PREPROCESSING_VERSION);
  for (const item of fixture.cases) {
    const raw = item.input_repeat
      ? item.input_repeat.text.repeat(item.input_repeat.count)
      : item.input;
    const normalized = normalize(raw);
    assert.equal(normalized, item.expected_normalized, `normalize mismatch for ${item.name}`);
    if (normalized === null) {
      assert.equal(item.expected_tokens, null, `expected null tokens for ${item.name}`);
    } else {
      assert.deepEqual(tokenize(normalized), item.expected_tokens, `tokenize mismatch for ${item.name}`);
    }
  }
});
