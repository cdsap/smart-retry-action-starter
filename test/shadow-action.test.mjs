import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SHADOW_PATH = new URL('../action/shadow.mjs', import.meta.url).pathname;
const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url).pathname;
const ACTION_YML_PATH = new URL('../action.yml', import.meta.url).pathname;
const WORKFLOW_PATH = new URL('../.github/workflows/smart-retry-shadow.yml', import.meta.url).pathname;

function runShadow(env) {
  const cleanEnv = { ...process.env };
  delete cleanEnv.GITHUB_STEP_SUMMARY;
  delete cleanEnv.GITHUB_OUTPUT;
  try {
    const stdout = execFileSync(process.execPath, [SHADOW_PATH], {
      encoding: 'utf8',
      env: { ...cleanEnv, ...env },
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

test('shadow action writes concise Markdown step summary and outputs without leaking secrets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-summary-'));
  try {
    const retryLog = path.join(dir, '429-secret.log');
    const fakeSecret = 'ghp_SUPERSECRETTOKEN999888777';
    fs.writeFileSync(
      retryLog,
      `Authorization: Bearer ${fakeSecret}\n` +
        "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.\n" +
        'Received status code 429 from server: Too Many Requests\n'
    );
    const summaryFile = path.join(dir, 'summary.md');
    const outputFile = path.join(dir, 'output.txt');

    // Even if DRY_RUN=false is passed, shadow mode must keep retryRequested: false
    const res = runShadow({
      MODEL_PATH,
      LOG_PATH: retryLog,
      DRY_RUN: 'false',
      GITHUB_STEP_SUMMARY: summaryFile,
      GITHUB_OUTPUT: outputFile,
    });
    assert.equal(res.status, 0);
    const json = JSON.parse(res.stdout);
    assert.equal(json.decision, 'candidate');
    assert.equal(json.retryRequested, false);

    const summary = fs.readFileSync(summaryFile, 'utf8');
    assert.match(summary, /### Smart Retry Shadow Classification/);
    assert.match(summary, /\| Decision \| `candidate` \|/);
    assert.match(summary, /\| Model \| `v0\.1\.0` \|/);
    assert.match(summary, /\| Retry Requested \| `false` \|/);
    assert.ok(!summary.includes(fakeSecret), 'summary must never leak secrets from logs');

    const output = fs.readFileSync(outputFile, 'utf8');
    assert.match(output, /^decision=candidate$/m);
    assert.match(output, /^score=0\.\d+$/m);
    assert.match(output, /^retry-requested=false$/m);

    // Abstain case with unsafe model_version string (sanitized to unknown)
    const modelUnsafeVersion = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    modelUnsafeVersion.model_version = 'v0.1.0\n| injected |';
    const modelUnsafeVersionPath = path.join(dir, 'model-unsafe-version.json');
    fs.writeFileSync(modelUnsafeVersionPath, JSON.stringify(modelUnsafeVersion));

    const unseenLog = path.join(dir, 'unseen.log');
    fs.writeFileSync(unseenLog, 'unseen_xyz_token_1 unseen_xyz_token_2\n');
    const abstainSummary = path.join(dir, 'abstain-summary.md');
    const abstainOutput = path.join(dir, 'abstain-output.txt');

    const resAbstain = runShadow({
      MODEL_PATH: modelUnsafeVersionPath,
      LOG_PATH: unseenLog,
      DRY_RUN: 'true',
      GITHUB_STEP_SUMMARY: abstainSummary,
      GITHUB_OUTPUT: abstainOutput,
    });
    assert.equal(resAbstain.status, 0);
    const sum2 = fs.readFileSync(abstainSummary, 'utf8');
    assert.match(sum2, /\| Decision \| `abstain` \|/);
    assert.match(sum2, /\| Score \| `n\/a` \|/);
    assert.match(sum2, /\| Model \| `unknown` \|/);
    const out2 = fs.readFileSync(abstainOutput, 'utf8');
    assert.match(out2, /^decision=abstain$/m);
    assert.match(out2, /^score=$/m);
    assert.match(out2, /^retry-requested=false$/m);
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

test('action.yml and trusted controller workflow enforce safe defaults', () => {
  const actionYml = fs.readFileSync(ACTION_YML_PATH, 'utf8');
  assert.match(actionYml, /dry-run:/);
  assert.match(actionYml, /default:\s*'false'/);
  assert.match(actionYml, /run-id:/);
  assert.match(actionYml, /github\.event\.workflow_run\.id/);
  assert.match(actionYml, /decision:/);
  assert.match(actionYml, /score:/);
  assert.match(actionYml, /retry-requested:/);

  const workflowYml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  assert.match(workflowYml, /workflow_run:/);
  assert.match(workflowYml, /- completed/);
  assert.match(workflowYml, /actions:\s*read/);
  assert.match(workflowYml, /contents:\s*read/);
  assert.ok(!/^\s*actions:\s*write/m.test(workflowYml), 'shadow controller must not grant actions: write');
  assert.match(workflowYml, /group:\s*smart-retry-\$\{\{\s*github\.event\.workflow_run\.id\s*\}\}/);
  assert.match(workflowYml, /github\.event\.workflow_run\.name != 'Smart Retry Shadow'/);
  assert.match(workflowYml, /dry-run:\s*'true'/);
});
