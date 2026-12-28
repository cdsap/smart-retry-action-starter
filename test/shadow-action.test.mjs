import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SHADOW_PATH = new URL('../action/shadow.mjs', import.meta.url).pathname;
const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url).pathname;

function runShadow(env) {
  try {
    const stdout = execFileSync(process.execPath, [SHADOW_PATH], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout?.toString() ?? '',
      stderr: err.stderr?.toString() ?? '',
    };
  }
}

test('shadow action classifies candidate, below_threshold, and abstain without requesting retry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-shadow-'));
  try {
    const retryLog = path.join(dir, '429.log');
    fs.writeFileSync(
      retryLog,
      "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.\n" +
        'Received status code 429 from server: Too Many Requests\n'
    );
    const res1 = runShadow({ MODEL_PATH, LOG_PATH: retryLog });
    assert.equal(res1.status, 0);
    const json1 = JSON.parse(res1.stdout);
    assert.equal(json1.mode, 'shadow');
    assert.equal(json1.decision, 'candidate');
    assert.equal(json1.retryRequested, false);
    assert.ok(typeof json1.score === 'number');

    const permLog = path.join(dir, 'perm.log');
    fs.writeFileSync(
      permLog,
      "Execution failed for task ':compiler-tests:test'.\nThere were failing tests.\nAssertionError: boom\n"
    );
    const res2 = runShadow({ MODEL_PATH, LOG_PATH: permLog });
    assert.equal(res2.status, 0);
    assert.equal(JSON.parse(res2.stdout).decision, 'below_threshold');
    assert.equal(JSON.parse(res2.stdout).retryRequested, false);

    const unseenLog = path.join(dir, 'unseen.log');
    fs.writeFileSync(unseenLog, 'unseen_xyz_token_1 unseen_xyz_token_2\n');
    const res3 = runShadow({ MODEL_PATH, LOG_PATH: unseenLog });
    assert.equal(res3.status, 0);
    const json3 = JSON.parse(res3.stdout);
    assert.equal(json3.decision, 'abstain');
    assert.equal(json3.score, null);
    assert.equal(json3.retryRequested, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('shadow action fails closed on oversized or missing files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-shadow-'));
  try {
    const bigLog = path.join(dir, 'big.log');
    fs.writeFileSync(bigLog, 'x'.repeat(70000));
    const resBig = runShadow({ MODEL_PATH, LOG_PATH: bigLog });
    assert.equal(resBig.status, 1);

    const resMissing = runShadow({ MODEL_PATH, LOG_PATH: path.join(dir, 'missing.log') });
    assert.equal(resMissing.status, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
