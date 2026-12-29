import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  assessCausalHttp429,
  assessScriptEligibility,
  computeJitteredBackoffSeconds,
  validateShellConfig,
} from '../dist/shell-policy.js';

const fixtures = JSON.parse(
  fs.readFileSync(new URL('./fixtures/shell-adversarial.json', import.meta.url), 'utf8')
);

test('validateShellConfig accepts valid defaults and rejects invalid parameters', () => {
  const cfg = validateShellConfig({});
  assert.equal(cfg.maxRetries, 3);
  assert.equal(cfg.jobMaxRetries, null);
  assert.equal(cfg.jitterRatio, 0.2);

  assert.throws(() => validateShellConfig({ maxRetries: 6 }), /maxRetries/);
  assert.throws(() => validateShellConfig({ jobMaxRetries: -1 }), /jobMaxRetries/);
  assert.throws(() => validateShellConfig({ confidenceThreshold: 0.4 }), /confidenceThreshold/);
  assert.throws(() => validateShellConfig({ initialDelaySeconds: -1 }), /initialDelaySeconds/);
  assert.throws(() => validateShellConfig({ backoffMultiplier: 0.5 }), /backoffMultiplier/);
  assert.throws(() => validateShellConfig({ maxDelaySeconds: 1000 }), /maxDelaySeconds/);
  assert.throws(() => validateShellConfig({ jitterRatio: 0.9 }), /jitterRatio/);
  assert.throws(() => validateShellConfig({ dryRun: /** @type {any} */ ('yes') }), /dryRun/);
  assert.throws(() => validateShellConfig({ allowedTestHosts: ['bad host!'] }), /allowedTestHosts/);
});

test('computeJitteredBackoffSeconds applies bounded jitter and respects cap', () => {
  const cfg = validateShellConfig({ initialDelaySeconds: 60, backoffMultiplier: 2, maxDelaySeconds: 300, jitterRatio: 0.2 });
  assert.equal(computeJitteredBackoffSeconds(0, cfg, () => 0), 48);
  assert.equal(computeJitteredBackoffSeconds(0, cfg, () => 0.5), 60);
  assert.equal(computeJitteredBackoffSeconds(0, cfg, () => 1), 72);
  assert.equal(computeJitteredBackoffSeconds(3, cfg, () => 1), 300);
  assert.equal(computeJitteredBackoffSeconds(0, { ...cfg, initialDelaySeconds: 0 }), 0);
});

test('assessScriptEligibility passes all adversarial fixtures and edge cases', () => {
  for (const tc of fixtures.scripts) {
    const res = assessScriptEligibility(tc.script);
    assert.equal(res.eligible, tc.eligible, `Case ${tc.name}: expected eligible=${tc.eligible}`);
    assert.equal(res.reason, tc.reason, `Case ${tc.name}: expected reason=${tc.reason}`);
  }
  assert.equal(assessScriptEligibility('   ').reason, 'empty_script');
  assert.equal(assessScriptEligibility('FOO=bar').reason, 'no_executable');
  assert.equal(assessScriptEligibility("./gradlew 'foo bar' \\\"baz\\\"").eligible, true);
  assert.equal(assessScriptEligibility('./gradlew "`id`"').reason, 'command_substitution');
});

test('assessCausalHttp429 passes all adversarial fixtures and allowedTestHosts', () => {
  for (const tc of fixtures.outputs) {
    const res = assessCausalHttp429(tc.output);
    assert.equal(res.correlated429, tc.correlated429, `Case ${tc.name}: correlated429`);
    assert.equal(res.mixedFailure, tc.mixedFailure, `Case ${tc.name}: mixedFailure`);
    assert.equal(res.reason, tc.reason, `Case ${tc.name}: reason`);
  }

  const local429 =
    "FAILURE: Build failed with an exception.\nCould not GET 'http://127.0.0.1:8080/maven2/a/b/1.0/b-1.0.pom'.\nReceived status code 429 from server: Too Many Requests\n";
  assert.equal(assessCausalHttp429(local429).correlated429, false);
  assert.equal(assessCausalHttp429(local429, { allowedTestHosts: ['127.0.0.1'] }).correlated429, true);
});
