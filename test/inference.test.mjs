import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classify} from '../dist/inference.js';
const model={schema_version:1,preprocessing_version:1,model_version:'fixture',positive_class:1,vocabulary:{timeout:0},idf:[1],weights:[2],intercept:0,threshold:.8,ngram_range:[1,2],sublinear_tf:true,norm:'l2'};
test('single feature logistic score',()=>assert.ok(Math.abs(classify(model,'timeout').score-1/(1+Math.exp(-2)))<1e-12));
test('negative logit uses numerically stable branch', () => {
  const negModel = { ...model, weights: [-2], intercept: -1 };
  const res = classify(negModel, 'timeout');
  assert.ok(Math.abs(res.score - Math.exp(-3) / (1 + Math.exp(-3))) < 1e-12);
  assert.equal(res.aboveThreshold, false);
});
test('non-ascii or empty input abstains', () => {
  assert.equal(classify(model, 'timeout 🚀'), null);
  assert.equal(classify(model, '   '), null);
});
test('low coverage input abstains', () => {
  assert.equal(classify(model, 'timeout ' + 'noise '.repeat(20)), null);
});
test('unknown input abstains',()=>assert.equal(classify(model,'unknown'),null));
test('invalid model rejected',()=> {
  assert.throws(()=>classify({...model,idf:[0]},'timeout'));
  assert.throws(()=>classify({...model,schema_version:2},'timeout'));
  assert.throws(()=>classify({...model,weights:[Number.NaN]},'timeout'));
  assert.throws(()=>classify({...model,threshold:0.2},'timeout'));
  assert.throws(()=>classify({...model,vocabulary:{timeout:1}},'timeout'));
});
