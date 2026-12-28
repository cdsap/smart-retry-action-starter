import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLI_PATH = new URL('../cli/smart-retry.mjs', import.meta.url).pathname;
const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url).pathname;

function runCli(args) {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      encoding: 'utf8',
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

test('CLI classifies retryable 429 log with --explain', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-cli-'));
  try {
    const logPath = path.join(dir, '429.log');
    fs.writeFileSync(
      logPath,
      "Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0.\n" +
        "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.\n" +
        "Received status code 429 from server: Too Many Requests\n"
    );
    const res = runCli(['classify', logPath, '--model', MODEL_PATH, '--explain']);
    assert.equal(res.status, 0);
    const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    const parsed = JSON.parse(res.stdout);
    assert.equal(parsed.decision, 'candidate');
    assert.equal(parsed.modelVersion, 'v0.1.0');
    assert.ok(Array.isArray(parsed.contributions) && parsed.contributions.length > 0);
    assert.equal(parsed.contributions[0].rank, 1);
    assert.equal(typeof parsed.contributions[0].feature, 'string');
    assert.equal(typeof parsed.contributions[0].contribution, 'number');
    for (const item of parsed.contributions) {
      assert.ok(Object.hasOwn(model.vocabulary, item.feature));
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI never leaks secrets in stdout/stderr (with or without --explain) and emits signed vocabulary contributions', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-cli-secrets-'));
  const secrets = [
    'ghp_secret123456',
    'supersecret',
    'user:pass',
    'topsecretvalue',
    'github_pat_11ABCDEF_secret999',
  ];
  try {
    const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    const retryableLog = path.join(dir, 'retryable-secrets.log');
    fs.writeFileSync(
      retryableLog,
      'Authorization: Bearer ghp_secret123456\n' +
        'token=supersecret\n' +
        'password=topsecretvalue\n' +
        'github_pat_11ABCDEF_secret999\n' +
        "Could not GET 'https://user:pass@example.com/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.\n" +
        'Received status code 429 from server: Too Many Requests\n'
    );

    for (const explainArgs of [[], ['--explain']]) {
      const res = runCli(['classify', retryableLog, '--model', MODEL_PATH, ...explainArgs]);
      assert.equal(res.status, 0);
      for (const secret of secrets) {
        assert.ok(!res.stdout.includes(secret), `stdout leaked secret: ${secret}`);
        assert.ok(!res.stderr.includes(secret), `stderr leaked secret: ${secret}`);
      }
      const parsed = JSON.parse(res.stdout);
      assert.equal(parsed.decision, 'candidate');
      if (explainArgs.length > 0) {
        assert.ok(Array.isArray(parsed.contributions) && parsed.contributions.length > 0);
        parsed.contributions.forEach((entry, idx) => {
          assert.equal(entry.rank, idx + 1);
          assert.ok(Object.hasOwn(model.vocabulary, entry.feature));
          assert.ok(Number.isFinite(entry.contribution));
        });
        assert.ok(parsed.contributions.some((entry) => entry.contribution > 0));
      } else {
        assert.equal(parsed.contributions, undefined);
      }
    }

    const permanentLog = path.join(dir, 'permanent-secrets.log');
    fs.writeFileSync(
      permanentLog,
      'token=supersecret ghp_secret123456 https://user:pass@example.com/repo\n' +
        "Execution failed for task ':compiler-tests:test'.\n" +
        'There were failing tests.\n' +
        'AssertionError: expected true\n'
    );
    const permRes = runCli(['classify', permanentLog, '--model', MODEL_PATH, '--explain']);
    assert.equal(permRes.status, 0);
    for (const secret of secrets) {
      assert.ok(!permRes.stdout.includes(secret), `stdout leaked secret: ${secret}`);
      assert.ok(!permRes.stderr.includes(secret), `stderr leaked secret: ${secret}`);
    }
    const permJson = JSON.parse(permRes.stdout);
    assert.equal(permJson.decision, 'below_threshold');
    assert.ok(Array.isArray(permJson.contributions) && permJson.contributions.length > 0);
    for (const entry of permJson.contributions) {
      assert.ok(Object.hasOwn(model.vocabulary, entry.feature));
      assert.ok(Number.isFinite(entry.contribution));
    }
    assert.ok(permJson.contributions.some((entry) => entry.contribution < 0));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI classifies permanent failure as below_threshold and unseen log as abstain', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-cli-'));
  try {
    const permPath = path.join(dir, 'perm.log');
    fs.writeFileSync(
      permPath,
      "Execution failed for task ':compiler-tests:test'.\nThere were failing tests.\nAssertionError: expected true\n"
    );
    const permRes = runCli(['classify', permPath, '--model', MODEL_PATH]);
    assert.equal(permRes.status, 0);
    const permJson = JSON.parse(permRes.stdout);
    assert.equal(permJson.decision, 'below_threshold');
    assert.equal(permJson.contributions, undefined);

    const unseenPath = path.join(dir, 'unseen.log');
    fs.writeFileSync(unseenPath, 'zzzz_unseen_token_1 zzzz_unseen_token_2\n');
    const unseenRes = runCli(['classify', unseenPath, '--model', MODEL_PATH]);
    assert.equal(unseenRes.status, 0);
    assert.deepEqual(JSON.parse(unseenRes.stdout), { decision: 'abstain' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI fails closed with exit code 2 on invalid args, oversized input, or invalid model', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-cli-'));
  try {
    assert.equal(runCli(['badcmd']).status, 2);
    assert.equal(runCli(['classify', 'a', '--model', MODEL_PATH, '--unknown']).status, 2);

    const bigLog = path.join(dir, 'big.log');
    fs.writeFileSync(bigLog, 'a'.repeat(70000));
    assert.equal(runCli(['classify', bigLog, '--model', MODEL_PATH]).status, 2);

    const badModel = path.join(dir, 'bad-model.json');
    fs.writeFileSync(badModel, JSON.stringify({ schema_version: 99 }));
    const okLog = path.join(dir, 'ok.log');
    fs.writeFileSync(okLog, 'http 429');
    assert.equal(runCli(['classify', okLog, '--model', badModel]).status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
