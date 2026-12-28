import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DRY_RUN, VERSION } from '../dist/index.js';
test('bootstrap defaults to dry run', () => { assert.equal(DEFAULT_DRY_RUN, true); assert.equal(VERSION, '0.1.0'); });
