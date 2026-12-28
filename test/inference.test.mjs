import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classify} from '../dist/inference.js';
const model={schema_version:1,preprocessing_version:1,model_version:'fixture',positive_class:1,vocabulary:{timeout:0},idf:[1],weights:[2],intercept:0,threshold:.8,ngram_range:[1,2],sublinear_tf:true,norm:'l2'};
test('single feature logistic score',()=>assert.ok(Math.abs(classify(model,'timeout').score-1/(1+Math.exp(-2)))<1e-12));
test('unknown input abstains',()=>assert.equal(classify(model,'unknown'),null));
test('invalid model rejected',()=>assert.throws(()=>classify({...model,idf:[0]},'timeout')));
