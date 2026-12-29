import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { classify, validate } from '../dist/inference.js';

const MODEL_PATH = new URL('../models/model-v0.1.0.json', import.meta.url);

test('exported v0.1.0 model artifact passes schema validation and size budget', () => {
  const bytes = fs.readFileSync(MODEL_PATH);
  assert.ok(bytes.length <= 250_000, `Model size ${bytes.length} exceeds 250 KB budget`);
  const model = JSON.parse(bytes.toString('utf8'));
  validate(model);
  assert.equal(model.model_version, 'v0.1.0');
  assert.equal(model.threshold, 0.8);
  assert.equal(model.metadata?.class_weight, 'balanced');
  assert.equal(model.metadata?.feature_count, 2000);
});

test('exported v0.1.0 model classifies correlated dependency 429 above threshold and compile error below', () => {
  const model = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
  const retryable = classify(
    model,
    "Could not resolve org.jetbrains.kotlin:kotlin-stdlib:2.5.0.\n" +
      "Could not GET 'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.5.0/kotlin-stdlib-2.5.0.pom'.\n" +
      "Received status code 429 from server: Too Many Requests"
  );
  assert.ok(retryable !== null);
  assert.equal(retryable.aboveThreshold, true);
  assert.ok(retryable.score >= model.threshold);

  const permanent = classify(
    model,
    "Execution failed for task ':compiler-tests:test'.\n" +
      "There were failing tests. See the report at: file:///runner/work/metro/build/reports/tests/test/index.html\n" +
      "AssertionError: expected true but was false"
  );
  assert.ok(permanent !== null);
  assert.equal(permanent.aboveThreshold, false);
  assert.ok(permanent.score < model.threshold);
});
