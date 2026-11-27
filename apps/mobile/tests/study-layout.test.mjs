import assert from 'node:assert/strict';
import test from 'node:test';
import { studyColumnWidth } from '../src/study-layout.ts';

test('a folded window or accessibility text leaves prompt and answer stacked', () => {
  assert.equal(studyColumnWidth(375, 1), undefined);
  assert.equal(studyColumnWidth(820, 2), undefined);
  assert.equal(studyColumnWidth(585, 1), undefined);
});

test('two reading columns consume the measured content inside safe areas', () => {
  assert.equal(studyColumnWidth(610, 1), 297);
  assert.equal(studyColumnWidth(788, 1.2), 386);
  assert.equal(studyColumnWidth(640, 1.2), undefined);
});
