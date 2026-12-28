import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify } from '../dist/inference.js';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const TRAINING_DIR = path.join(REPO_ROOT, 'training');
const MODEL_PATH = path.join(REPO_ROOT, 'models', 'model-v0.1.0.json');

const PARITY_EXCERPTS = [
  {
    name: 'maven central 429',
    retryable: true,
    text:
      "2026-03-10T12:34:56.789Z \x1b[31mCould not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0.\x1b[0m\n" +
      "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.\n" +
      'Received status code 429 from server: Too Many Requests\n',
  },
  {
    name: 'gradle plugin portal 429 with redacted secrets',
    retryable: true,
    text:
      '2026-03-11T08:15:00Z Could not resolve org.gradle.test:plugin:1.0.\n' +
      "Could not GET 'https://user:pass@plugins.gradle.org/m2/org/gradle/test/1.0/test-1.0.pom'.\n" +
      'token=supersecret ghp_secret123456\n' +
      'Received status code 429 from server: Too Many Requests\n',
  },
  {
    name: 'maven dependency transfer 429',
    retryable: true,
    text:
      'Could not resolve all files for configuration \':compileClasspath\'.\n' +
      "Could not GET 'https://repo.maven.apache.org/maven2/com/google/guava/guava/33.0.0-jre/guava-33.0.0-jre.pom'.\n" +
      'Received status code 429 from server: Too Many Requests\n',
  },
  {
    name: 'gradle failing tests permanent error',
    retryable: false,
    text:
      "Execution failed for task ':compiler-tests:test'.\n" +
      'There were failing tests. See the report at: file:///workspace/build/reports/tests/test/index.html\n' +
      'java.lang.AssertionError: expected true but was false\n',
  },
  {
    name: 'kotlin compilation failure permanent error',
    retryable: false,
    text:
      "Execution failed for task ':app:compileKotlin'.\n" +
      'e: file:///workspace/src/Main.kt:42:12 Unresolved reference: missingSymbol\n' +
      'Compilation error. See log for more details\n',
  },
];

function findPython(requiredModule = null) {
  const candidates = [
    path.join(REPO_ROOT, '.venv', 'bin', 'python'),
    'python3',
    'python',
  ];
  const checkCode = requiredModule ? `import ${requiredModule}` : 'import sys';
  for (const candidate of candidates) {
    if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
    try {
      execFileSync(candidate, ['-c', checkCode], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next Python executable candidate.
    }
  }
  return null;
}

test('pure-Python reference sparse TF-IDF and logistic score matches TS classify() within 1e-8 on model-v0.1.0.json', () => {
  const python = findPython();
  assert.ok(python, 'Python executable must be available for parity verification');

  const pyScript = `
import json, math, sys
sys.path.insert(0, sys.argv[1])
from preprocessing import normalize, tokenize

payload = json.loads(sys.stdin.read())
with open(payload["modelPath"], "r", encoding="utf-8") as fh:
    model = json.load(fh)

vocab = model["vocabulary"]
idf = model["idf"]
weights = model["weights"]
intercept = model["intercept"]

results = []
for item in payload["excerpts"]:
    norm_text = normalize(item["text"])
    if not norm_text:
        results.append(None)
        continue
    tokens = tokenize(norm_text)
    features = tokens + [tokens[i] + " " + tokens[i + 1] for i in range(len(tokens) - 1)]
    counts = {}
    for feat in features:
        if feat in vocab:
            counts[feat] = counts.get(feat, 0) + 1
    coverage = sum(counts.values()) / max(1, len(features))
    if not counts or coverage < 0.1:
        results.append(None)
        continue
    vals = []
    for feat, count in counts.items():
        idx = vocab[feat]
        vals.append((feat, idx, (1.0 + math.log(count)) * idf[idx]))
    l2_norm = math.hypot(*(v[2] for v in vals))
    contribs = [
        {"feature": feat, "contribution": (val / l2_norm) * weights[idx]}
        for feat, idx, val in vals
    ]
    logit = intercept + sum(c["contribution"] for c in contribs)
    score = 1.0 / (1.0 + math.exp(-logit)) if logit >= 0 else math.exp(logit) / (1.0 + math.exp(logit))
    contribs.sort(key=lambda c: abs(c["contribution"]), reverse=True)
    results.append({"score": score, "coverage": coverage, "contributions": contribs[:5]})

print(json.dumps(results))
`;

  const stdout = execFileSync(python, ['-c', pyScript, TRAINING_DIR], {
    input: JSON.stringify({ modelPath: MODEL_PATH, excerpts: PARITY_EXCERPTS }),
    encoding: 'utf8',
  });
  const pyResults = JSON.parse(stdout);
  const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));

  assert.equal(pyResults.length, PARITY_EXCERPTS.length);
  for (let i = 0; i < PARITY_EXCERPTS.length; i += 1) {
    const sample = PARITY_EXCERPTS[i];
    const pyRes = pyResults[i];
    const tsRes = classify(model, sample.text);

    assert.ok(pyRes !== null, `Python reference should not abstain on ${sample.name}`);
    assert.ok(tsRes !== null, `TS classify() should not abstain on ${sample.name}`);
    assert.ok(
      Math.abs(pyRes.score - tsRes.score) <= 1e-8,
      `Score mismatch for ${sample.name}: py=${pyRes.score} ts=${tsRes.score}`
    );
    assert.ok(
      Math.abs(pyRes.coverage - tsRes.coverage) <= 1e-12,
      `Coverage mismatch for ${sample.name}: py=${pyRes.coverage} ts=${tsRes.coverage}`
    );
    assert.equal(
      tsRes.aboveThreshold,
      sample.retryable,
      `Unexpected threshold decision for ${sample.name}`
    );
    assert.equal(tsRes.contributions[0].feature, pyRes.contributions[0].feature);
    assert.ok(
      Math.abs(tsRes.contributions[0].contribution - pyRes.contributions[0].contribution) <= 1e-8
    );
  }
});

test('scikit-learn Pipeline predict_proba matches TS classify() within 1e-8 via training/export_model.py', (t) => {
  const python = findPython('sklearn');
  if (!python) {
    t.skip('scikit-learn not installed in this Python environment');
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smart-retry-parity-'));
  try {
    const exportedModelPath = path.join(tmpDir, 'exported-model.json');
    const pyScript = `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline
from preprocessing import normalize
from export_model import export

payload = json.loads(sys.stdin.read())

train_rows = [
    ("Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0. Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'. Received status code 429 from server: Too Many Requests", 1),
    ("Could not resolve com.squareup.okhttp3:okhttp:4.12.0. Could not GET 'https://repo.maven.apache.org/maven2/com/squareup/okhttp3/okhttp/4.12.0/okhttp-4.12.0.pom'. Received status code 429 from server: Too Many Requests", 1),
    ("FAILURE: Build failed with an exception. Could not GET 'https://plugins.gradle.org/m2/org/jetbrains/kotlin/jvm/2.0.0/jvm-2.0.0.pom'. Received status code 429 from server: Too Many Requests", 1),
    ("Could not resolve all files for configuration ':compileClasspath'. Could not GET 'https://repo.maven.apache.org/maven2/com/google/guava/guava/33.0.0-jre/guava-33.0.0-jre.pom'. Received status code 429 from server: Too Many Requests", 1),
    ("Could not download artifact from https://plugins.gradle.org/m2/com/autonomousapps/dependency-analysis/1.30.0/dependency-analysis-1.30.0.jar. Received status code 429 from server: Too Many Requests", 1),
    ("Execution failed for task ':compiler-tests:test'. There were failing tests. java.lang.AssertionError: expected true but was false", 0),
    ("Execution failed for task ':app:compileKotlin'. Unresolved reference: missingSymbol. Compilation error. See log for more details", 0),
    ("Execution failed for task ':core:test'. There were failing tests. org.opentest4j.AssertionFailedError: expected 200 but was 500", 0),
    ("Execution failed for task ':lib:compileJava'. error: cannot find symbol variable unknownField. Compilation error.", 0),
    ("Execution failed for task ':service:check'. ktlintCheck failed with formatting violations. Compilation error in build.", 0),
]

pipeline = Pipeline([
    ("tfidf", TfidfVectorizer(token_pattern=r"[a-z0-9_]+", ngram_range=(1, 2), max_features=2000, min_df=2, sublinear_tf=True)),
    ("classifier", LogisticRegression(C=1, max_iter=1000, random_state=42)),
])
pipeline.fit([normalize(text) for text, _ in train_rows], [label for _, label in train_rows])
export(pipeline, 0.85, "v0.1.0-parity", Path(payload["exportedModelPath"]))

eval_excerpts = payload["excerpts"]
probs = pipeline.predict_proba([normalize(item["text"]) for item in eval_excerpts])[:, 1]
print(json.dumps([float(p) for p in probs]))
`;

    const stdout = execFileSync(python, ['-c', pyScript, TRAINING_DIR], {
      input: JSON.stringify({ exportedModelPath, excerpts: PARITY_EXCERPTS }),
      encoding: 'utf8',
    });
    const sklearnScores = JSON.parse(stdout);
    const exportedModel = JSON.parse(fs.readFileSync(exportedModelPath, 'utf8'));

    assert.equal(sklearnScores.length, PARITY_EXCERPTS.length);
    for (let i = 0; i < PARITY_EXCERPTS.length; i += 1) {
      const sample = PARITY_EXCERPTS[i];
      const pyScore = sklearnScores[i];
      const tsRes = classify(exportedModel, sample.text);

      assert.ok(tsRes !== null, `TS classify() should not abstain on ${sample.name}`);
      assert.ok(
        Math.abs(pyScore - tsRes.score) <= 1e-8,
        `sklearn vs TS parity drift for ${sample.name}: sklearn=${pyScore} ts=${tsRes.score}`
      );
      if (sample.retryable) {
        assert.ok(tsRes.score > 0.5, `Expected retryable score > 0.5 for ${sample.name}`);
      } else {
        assert.ok(tsRes.score < 0.5, `Expected non-retryable score < 0.5 for ${sample.name}`);
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
