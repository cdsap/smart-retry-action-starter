import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installRetry429Shell } from '../action/install-shell.mjs';

const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url).pathname;

function startLocalMavenServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function writeFakeGradlew(dir, port) {
  const gradlewPath = path.join(dir, 'gradlew');
  const script = `#!/usr/bin/env bash
set -euo pipefail
MODE="\${1:-resolve}"
URL="http://127.0.0.1:${port}/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom"
if [ "$MODE" = "large429" ]; then
  node -e 'process.stdout.write("INFO build progress line\\n".repeat(12000))'
fi
if [ "$MODE" = "mixed" ]; then
  echo "e: file:///src/Main.kt:1:1 Unresolved reference: nope" >&2
fi
STATUS=$(node -e "fetch('$URL').then(async r => { process.stdout.write(String(r.status)); })")
if [ "$STATUS" = "200" ]; then
  echo "BUILD SUCCESSFUL"
  exit 0
fi
echo "FAILURE: Build failed with an exception." >&2
echo "* What went wrong:" >&2
echo "Could not resolve all files for configuration ':app:compileClasspath'." >&2
echo "> Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0." >&2
echo "  Required by: root project 'demo'" >&2
echo "  > Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0." >&2
echo "    > Could not get resource '$URL'." >&2
echo "      > Could not GET '$URL'." >&2
if [ "$STATUS" = "429" ]; then
  echo "        > Received status code 429 from server: Too Many Requests" >&2
else
  echo "        > Received status code $STATUS from server: Error" >&2
fi
exit 1
`;
  fs.writeFileSync(gradlewPath, script, { mode: 0o755 });
  return gradlewPath;
}

test('S06 controlled local HTTP Maven fixture: 429->200 retry, persistent 429, 403/404 veto, mixed veto, large log, unchanged gradlew', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-s06-'));
  let mode = '429-then-200';
  let hits = 0;

  const { server, port } = await startLocalMavenServer((_req, res) => {
    hits++;
    if (mode === '429-then-200') {
      res.writeHead(hits === 1 ? 429 : 200);
      res.end(hits === 1 ? 'Too Many Requests' : '<project/>');
    } else if (mode === 'persistent-429') {
      res.writeHead(429);
      res.end('Too Many Requests');
    } else if (mode === '403') {
      res.writeHead(403);
      res.end('Forbidden');
    } else if (mode === '404') {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  try {
    const gradlewPath = writeFakeGradlew(dir, port);
    const originalGradlew = fs.readFileSync(gradlewPath, 'utf8');
    const summaryPath = path.join(dir, 'summary.md');

    const installed = await installRetry429Shell({
      runnerTemp: dir,
      modelPath: MODEL_PATH,
      maxRetries: 2,
      initialDelaySeconds: 0,
      jitterRatio: 0,
      dryRun: false,
      allowedTestHosts: ['127.0.0.1'],
    });

    const execAsync = (bin, args) =>
      new Promise((resolve) => {
        const child = spawn(bin, args, {
          cwd: dir,
          env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
        child.on('close', (code) => resolve({ code: code ?? 1, stdout }));
      });

    const runStep = async (cmd) => {
      const scriptPath = path.join(dir, 'step.sh');
      fs.writeFileSync(scriptPath, `${cmd}\n`);
      return execAsync(installed.binPath, [scriptPath]);
    };

    // 1. Real 429 then 200 -> retries and succeeds
    mode = '429-then-200';
    hits = 0;
    const r1 = await runStep('./gradlew resolve');
    assert.equal(r1.code, 0);
    assert.equal(hits, 2);
    assert.ok(r1.stdout.includes('BUILD SUCCESSFUL'));
    assert.ok(fs.readFileSync(summaryPath, 'utf8').includes('retried_succeeded'));

    // 2. Large log (>250 KB) with 429 then 200 -> still detected and retried
    mode = '429-then-200';
    hits = 0;
    const rLarge = await runStep('./gradlew large429');
    assert.equal(rLarge.code, 0);
    assert.equal(hits, 2);

    // 3. Persistent 429 -> exhausts maxRetries (1 + 2 = 3 hits) and fails
    mode = 'persistent-429';
    hits = 0;
    const rPersist = await runStep('./gradlew resolve');
    assert.equal(rPersist.code, 1);
    assert.equal(hits, 3);

    // 4. HTTP 403 and 404 -> deterministic veto, 1 hit only (zero retries)
    for (const status of ['403', '404']) {
      mode = status;
      hits = 0;
      const rPerm = await runStep('./gradlew resolve');
      assert.equal(rPerm.code, 1);
      assert.equal(hits, 1);
    }

    // 5. Mixed failure (compile error + 429) -> deterministic veto, 1 hit only
    mode = 'persistent-429';
    hits = 0;
    const rMixed = await runStep('./gradlew mixed');
    assert.equal(rMixed.code, 1);
    assert.equal(hits, 1);

    // 6. Zero retries config (maxRetries=0) -> 1 hit only
    const zeroInstall = await installRetry429Shell({
      runnerTemp: dir,
      modelPath: MODEL_PATH,
      maxRetries: 0,
      initialDelaySeconds: 0,
      jitterRatio: 0,
      dryRun: false,
      allowedTestHosts: ['127.0.0.1'],
    });
    mode = 'persistent-429';
    hits = 0;
    const stepZero = path.join(dir, 'step-zero.sh');
    fs.writeFileSync(stepZero, './gradlew resolve\n');
    const rZero = await execAsync(zeroInstall.binPath, [stepZero]);
    assert.equal(rZero.code, 1);
    assert.equal(hits, 1);

    // 7. gradlew file is 100% untouched (non-mutating!)
    assert.equal(fs.readFileSync(gradlewPath, 'utf8'), originalGradlew);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
