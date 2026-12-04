import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SCORING_MODES,
  averageScore,
  buildLeaderboard,
  calculateAnswerPoints,
  correctIndicesOf,
  isCorrectChoice,
  isCorrectSelection,
  normalizeChoiceIndices,
  sortPlayers,
} from '../../js/scoring.js';

test('standard scoring gives full base points to a correct answer only', () => {
  const base = {
    timeLimitSeconds: 20,
    basePoints: 1000,
    scoringMode: SCORING_MODES.STANDARD,
  };
  assert.equal(calculateAnswerPoints({ ...base, isCorrect: true, responseMs: 19_000 }), 1000);
  assert.equal(calculateAnswerPoints({ ...base, isCorrect: true, responseMs: 0 }), 1000);
  assert.equal(calculateAnswerPoints({ ...base, isCorrect: false, responseMs: 0 }), 0);
});

test('speed scoring starts at 100% and decreases to 50% at the deadline', () => {
  const base = {
    isCorrect: true,
    timeLimitSeconds: 20,
    basePoints: 1000,
    scoringMode: SCORING_MODES.SPEED,
  };
  assert.equal(calculateAnswerPoints({ ...base, responseMs: 0 }), 1000);
  assert.equal(calculateAnswerPoints({ ...base, responseMs: 10_000 }), 750);
  assert.equal(calculateAnswerPoints({ ...base, responseMs: 20_000 }), 500);
  // Values outside the window are clamped.
  assert.equal(calculateAnswerPoints({ ...base, responseMs: 99_000 }), 500);
  assert.equal(calculateAnswerPoints({ ...base, responseMs: -500 }), 1000);
});

test('speed scoring never drops below half of the base points', () => {
  for (const basePoints of [1, 7, 800, 1000, 1200]) {
    const points = calculateAnswerPoints({
      isCorrect: true,
      responseMs: 60_000,
      timeLimitSeconds: 5,
      basePoints,
      scoringMode: SCORING_MODES.SPEED,
    });
    assert.ok(points >= Math.ceil(basePoints * 0.5), `${points} < half of ${basePoints}`);
  }
});

test('wrong answers always score zero, even when very fast', () => {
  for (const scoringMode of Object.values(SCORING_MODES)) {
    assert.equal(
      calculateAnswerPoints({ isCorrect: false, responseMs: 0, timeLimitSeconds: 10, basePoints: 1000, scoringMode }),
      0,
    );
  }
});

test('isCorrectChoice only accepts an exact integer match', () => {
  assert.equal(isCorrectChoice(0, 0), true);
  assert.equal(isCorrectChoice(2, 2), true);
  assert.equal(isCorrectChoice(0, 1), false);
  assert.equal(isCorrectChoice('0', 0), false);
  assert.equal(isCorrectChoice(undefined, 0), false);
});

test('normalizeChoiceIndices dedupes, sorts and drops invalid values', () => {
  assert.deepEqual(normalizeChoiceIndices([2, 0, 2, -1, '1', 1.5, null]), [0, 1, 2]);
  assert.deepEqual(normalizeChoiceIndices(1), []);
});

test('correctIndicesOf supports both new and legacy question shapes', () => {
  assert.deepEqual(correctIndicesOf({ correctIndices: [2, 0, 2] }), [0, 2]);
  assert.deepEqual(correctIndicesOf({ correctIndex: 1 }), [1]);
  assert.deepEqual(correctIndicesOf({}), []);
});

test('single-answer scoring accepts any correct choice (subset of correct set)', () => {
  const question = { correctIndices: [0, 2] };
  assert.equal(isCorrectSelection([0], question), true);
  assert.equal(isCorrectSelection([2], question), true);
  assert.equal(isCorrectSelection([0, 2], question), true);
  assert.equal(isCorrectSelection([2, 0], question), true);
  assert.equal(isCorrectSelection([1], question), false);
  assert.equal(isCorrectSelection([0, 1, 2], question), false);
  assert.equal(isCorrectSelection([1, 3], question), false);
  assert.equal(isCorrectSelection([], question), false);

  const legacy = { correctIndex: 1 };
  assert.equal(isCorrectSelection([1], legacy), true);
  assert.equal(isCorrectSelection([0], legacy), false);
});

test('sortPlayers orders by score, then correct count, then join time', () => {
  const players = [
    { name: 'B', score: 900, correctCount: 1, joinedAt: 20 },
    { name: 'A', score: 900, correctCount: 2, joinedAt: 30 },
    { name: 'C', score: 1200, correctCount: 1, joinedAt: 10 },
    { name: 'D', score: 900, correctCount: 1, joinedAt: 10 },
  ];
  assert.deepEqual(
    sortPlayers(players).map((player) => player.name),
    ['C', 'A', 'D', 'B'],
  );
});

test('buildLeaderboard adds 1-based ranks without mutating the input', () => {
  const players = [
    { name: 'A', score: 100 },
    { name: 'B', score: 300 },
  ];
  const ranked = buildLeaderboard(players);
  assert.deepEqual(
    ranked.map((player) => [player.name, player.rank]),
    [
      ['B', 1],
      ['A', 2],
    ],
  );
  assert.equal(players[0].rank, undefined);
});

test('averageScore rounds the mean and handles an empty room', () => {
  assert.equal(averageScore([]), 0);
  assert.equal(averageScore([{ score: 100 }, { score: 201 }]), 151);
  assert.equal(averageScore([{ score: 100 }, {}]), 50);
});
