/**
 * Scoring engine — pure functions with no DOM or storage dependencies.
 */

export const SCORING_MODES = Object.freeze({
  STANDARD: 'standard',
  SPEED: 'speed',
});

export const MODE_LABELS = Object.freeze({
  standard: 'มาตรฐาน',
  speed: 'ตามความเร็ว',
});

/**
 * Calculate points for one answer.
 * Standard: full base points for a correct answer.
 * Speed: 100% for an instant answer, decreasing linearly to 50% at the deadline.
 */
export function calculateAnswerPoints({
  isCorrect,
  responseMs,
  timeLimitSeconds,
  basePoints,
  scoringMode = SCORING_MODES.STANDARD,
}) {
  if (!isCorrect) return 0;
  const base = Math.max(0, Math.round(Number(basePoints) || 0));
  if (scoringMode !== SCORING_MODES.SPEED) return base;

  const limitMs = Math.max(1, Number(timeLimitSeconds || 1) * 1000);
  const safeResponse = Math.max(0, Math.min(Number(responseMs) || 0, limitMs));
  const speedRatio = 1 - safeResponse / limitMs;
  const multiplier = 0.5 + 0.5 * speedRatio;
  return Math.max(Math.ceil(base * 0.5), Math.round(base * multiplier));
}

export function isCorrectChoice(choiceIndex, correctIndex) {
  return Number.isInteger(choiceIndex) && choiceIndex === correctIndex;
}

/** Normalise a list of option indices (dedupe, integer-only, sorted). */
export function normalizeChoiceIndices(indices = []) {
  if (!Array.isArray(indices)) return [];
  return [...new Set(indices.map(Number))]
    .filter((index) => Number.isInteger(index) && index >= 0)
    .sort((a, b) => a - b);
}

/**
 * Read the correct answers from a question, supporting both the legacy
 * `correctIndex` field and the newer `correctIndices` array.
 */
export function correctIndicesOf(question) {
  if (!question) return [];
  if (Array.isArray(question.correctIndices) && question.correctIndices.length) {
    return normalizeChoiceIndices(question.correctIndices);
  }
  if (question.correctIndex !== undefined && question.correctIndex !== null) {
    return normalizeChoiceIndices([question.correctIndex]);
  }
  return [];
}

/**
 * A selection is correct when every chosen index is one of the correct answers.
 * Players pick a single choice, so choosing any correct option counts as correct.
 */
export function isCorrectSelection(selection, question) {
  const chosen = normalizeChoiceIndices(selection);
  const correct = correctIndicesOf(question);
  return chosen.length > 0 && chosen.every((index) => correct.includes(index));
}

export function sortPlayers(players = []) {
  return [...players].sort((a, b) => {
    if ((b.score || 0) !== (a.score || 0)) return (b.score || 0) - (a.score || 0);
    if ((b.correctCount || 0) !== (a.correctCount || 0)) {
      return (b.correctCount || 0) - (a.correctCount || 0);
    }
    return (a.joinedAt || 0) - (b.joinedAt || 0);
  });
}

export function buildLeaderboard(players = []) {
  return sortPlayers(players).map((player, index) => ({
    ...player,
    rank: index + 1,
  }));
}

/**
 * Average score as a quick host-side insight. Kept pure for easy testing.
 */
export function averageScore(players = []) {
  if (!players.length) return 0;
  return Math.round(players.reduce((sum, player) => sum + (player.score || 0), 0) / players.length);
}
