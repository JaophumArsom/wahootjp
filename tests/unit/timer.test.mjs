import test from 'node:test';
import assert from 'node:assert/strict';

import { formatClock, formatSeconds } from '../../js/timer.js';

test('formatClock renders short durations as whole seconds', () => {
  assert.equal(formatClock(0), '0');
  assert.equal(formatClock(1), '1');
  assert.equal(formatClock(999), '1');
  assert.equal(formatClock(20_000), '20');
  assert.equal(formatClock(59_001), '1:00');
});

test('formatClock adds minutes when needed', () => {
  assert.equal(formatClock(60_000), '1:00');
  assert.equal(formatClock(65_500), '1:06');
  assert.equal(formatClock(125_000), '2:05');
});

test('formatSeconds always uses the Thai seconds label', () => {
  assert.equal(formatSeconds(0), '0 วิ');
  assert.equal(formatSeconds(1_500), '2 วิ');
  assert.equal(formatSeconds(-50), '0 วิ');
});
