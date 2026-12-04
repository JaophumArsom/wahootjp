/**
 * Authoritative local game engine.
 * -----------------------------------------------------------------------------
 * The Host tab owns this engine. It receives player intents, validates them,
 * persists the room, and exposes a sanitised public state. Correct answers are
 * never included in the public state before the reveal phase.
 */

import {
  calculateAnswerPoints,
  buildLeaderboard,
  correctIndicesOf,
  isCorrectSelection,
  normalizeChoiceIndices,
  SCORING_MODES,
} from './scoring.js';
import { sanitizeAvatar } from './avatar.js';

export const GAME_STATUS = Object.freeze({
  LOBBY: 'lobby',
  COUNTDOWN: 'countdown',
  QUESTION: 'question',
  REVEAL: 'reveal',
  LEADERBOARD: 'leaderboard',
  ENDED: 'ended',
});

export const GAME_MODES = Object.freeze({
  HOST: 'host',
  AUTO: 'auto',
});

export const MODE_DESCRIPTIONS = Object.freeze({
  host: 'Host ควบคุมการเฉลยและเปลี่ยนข้อ',
  auto: 'ระบบเฉลยและไปข้อถัดไปอัตโนมัติ',
});

export const SCORING_DESCRIPTIONS = Object.freeze({
  standard: 'ตอบถูกได้คะแนนเต็มตามที่กำหนด',
  speed: 'ตอบถูกและเร็วได้คะแนนมากขึ้น',
});

export const DEFAULT_SETTINGS = Object.freeze({
  countdownMs: 3000,
  revealMs: 6000,
  leaderboardMs: 5000,
  disconnectAfterMs: 12000,
  maxPlayers: 80,
});

function clone(value) {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

export function sanitizePlayerName(name) {
  return String(name || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
}

function nameKey(name) {
  return sanitizePlayerName(name).normalize('NFKC').toLocaleLowerCase('th-TH');
}

export function createInitialGame({ pin, hostId, quiz, mode = GAME_MODES.HOST, scoring = SCORING_MODES.STANDARD }) {
  if (!quiz?.questions?.length) {
    throw new Error('ชุดคำถามต้องมีคำถามอย่างน้อย 1 ข้อ');
  }
  const now = Date.now();
  return {
    schema: 1,
    pin: String(pin),
    hostId,
    status: GAME_STATUS.LOBBY,
    mode: mode === GAME_MODES.AUTO ? GAME_MODES.AUTO : GAME_MODES.HOST,
    scoring: scoring === SCORING_MODES.SPEED ? SCORING_MODES.SPEED : SCORING_MODES.STANDARD,
    quiz: clone({
      id: quiz.id,
      title: quiz.title,
      description: quiz.description || '',
      emoji: quiz.emoji || '✨',
      questions: quiz.questions,
    }),
    joinLocked: false,
    currentIndex: -1,
    phaseStartedAt: null,
    phaseEndsAt: null,
    questionStartedAt: null,
    questionEndsAt: null,
    answersOpen: false,
    players: {},
    scoredQuestions: {},
    skippedQuestions: {},
    settings: { ...DEFAULT_SETTINGS },
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    endedAt: null,
  };
}

export class GameEngine {
  constructor({ game, saveGame, onChange, onError, now } = {}) {
    if (!game) throw new Error('ไม่พบข้อมูลเกม');
    this.game = game;
    this.saveGame = saveGame;
    this.onChange = onChange;
    this.onError = onError;
    this.now = now || (() => Date.now());
    this._lastBroadcastAt = 0;
    this._normalizeGame();
  }

  _normalizeGame() {
    this.game.players ||= {};
    this.game.scoredQuestions ||= {};
    this.game.skippedQuestions ||= {};
    this.game.settings = { ...DEFAULT_SETTINGS, ...(this.game.settings || {}) };
    this.game.currentIndex = Number.isInteger(this.game.currentIndex) ? this.game.currentIndex : -1;
    this.game.answersOpen = Boolean(this.game.answersOpen);
    this.game.status ||= GAME_STATUS.LOBBY;
    this.game.mode ||= GAME_MODES.HOST;
    this.game.scoring ||= SCORING_MODES.STANDARD;
    this.game.quiz ||= { id: '', title: '', questions: [] };
  }

  get questions() {
    return this.game.quiz?.questions || [];
  }

  get currentQuestion() {
    return this.questions[this.game.currentIndex] || null;
  }

  get players() {
    return Object.values(this.game.players || {});
  }

  _notify(reason) {
    this.game.updatedAt = this.now();
    const publicState = this.getPublicState();
    try {
      this.onChange?.(publicState, reason, this.game);
    } catch (error) {
      this.onError?.(error);
    }
    try {
      const result = this.saveGame?.(this.game);
      if (result?.catch) {
        result.catch((error) => {
          console.error('[game] Save failed', error);
          this.onError?.(error);
        });
      }
    } catch (error) {
      console.error('[game] Save failed', error);
      this.onError?.(error);
    }
    return publicState;
  }

  addPlayer({ token, name, avatar }) {
    const cleanName = sanitizePlayerName(name);
    const cleanAvatar = sanitizeAvatar(avatar);
    if (!token || typeof token !== 'string' || token.length < 6) {
      return { ok: false, code: 'BAD_TOKEN', reason: 'ข้อมูลผู้เล่นไม่ถูกต้อง' };
    }
    const existing = this.game.players[token];
    if (existing) {
      existing.connected = true;
      existing.lastSeen = this.now();
      if (cleanAvatar) existing.avatar = cleanAvatar;
      this._notify('player-reconnected');
      return { ok: true, reconnected: true, player: this._safePlayer(existing) };
    }
    if (this.game.status !== GAME_STATUS.LOBBY) {
      return { ok: false, code: 'STARTED', reason: 'เกมเริ่มแล้ว ไม่สามารถเข้าร่วมใหม่ได้' };
    }
    if (this.game.joinLocked) {
      return { ok: false, code: 'LOCKED', reason: 'Host ปิดรับผู้เล่นแล้ว' };
    }
    if (cleanName.length < 2) {
      return { ok: false, code: 'NAME_SHORT', reason: 'ชื่อเล่นต้องมีอย่างน้อย 2 ตัวอักษร' };
    }
    if (cleanName.length > 24) {
      return { ok: false, code: 'NAME_LONG', reason: 'ชื่อเล่นต้องไม่เกิน 24 ตัวอักษร' };
    }
    if (this.players.length >= this.game.settings.maxPlayers) {
      return { ok: false, code: 'FULL', reason: 'ห้องนี้มีผู้เล่นเต็มแล้ว' };
    }
    const duplicate = this.players.find((player) => nameKey(player.name) === nameKey(cleanName));
    if (duplicate) {
      return { ok: false, code: 'NAME_TAKEN', reason: 'ชื่อเล่นนี้ถูกใช้ในห้องแล้ว' };
    }

    const player = {
      token,
      name: cleanName,
      avatar: cleanAvatar,
      score: 0,
      correctCount: 0,
      joinedAt: this.now(),
      lastSeen: this.now(),
      connected: true,
      answers: {},
    };
    this.game.players[token] = player;
    this._notify('player-joined');
    return { ok: true, player: this._safePlayer(player) };
  }

  reconnectPlayer(token) {
    const player = this.game.players[token];
    if (!player) {
      return { ok: false, code: 'NOT_FOUND', reason: 'ไม่พบผู้เล่นในห้องนี้ กรุณาเข้าร่วมใหม่' };
    }
    player.connected = true;
    player.lastSeen = this.now();
    this._notify('player-reconnected');
    return { ok: true, player: this._safePlayer(player) };
  }

  heartbeat(token, at = this.now()) {
    const player = this.game.players[token];
    if (!player) return false;
    player.lastSeen = at;
    if (!player.connected) {
      player.connected = true;
      this._notify('player-connected');
      return true;
    }
    return false;
  }

  removePlayer(token, { permanent = false } = {}) {
    const player = this.game.players[token];
    if (!player) return false;
    if (permanent && this.game.status === GAME_STATUS.LOBBY) {
      delete this.game.players[token];
      this._notify('player-left');
    } else {
      player.connected = false;
      this._notify('player-disconnected');
    }
    return true;
  }

  setJoinLocked(locked) {
    if (this.game.status !== GAME_STATUS.LOBBY) {
      return { ok: false, reason: 'เกมเริ่มแล้ว ไม่สามารถเปลี่ยนการรับผู้เล่นได้' };
    }
    this.game.joinLocked = Boolean(locked);
    this._notify('join-lock-changed');
    return { ok: true };
  }

  startGame() {
    if (this.game.status !== GAME_STATUS.LOBBY) {
      return { ok: false, reason: 'เกมนี้เริ่มไปแล้ว' };
    }
    if (this.players.length < 1) {
      return { ok: false, reason: 'ต้องมีผู้เล่นอย่างน้อย 1 คนก่อนเริ่มเกม' };
    }
    this.game.joinLocked = true;
    this.game.startedAt = this.now();
    this.game.currentIndex = 0;
    this._beginCountdown(0, 'game-started');
    return { ok: true };
  }

  _beginCountdown(index, reason = 'countdown-started') {
    const now = this.now();
    this.game.status = GAME_STATUS.COUNTDOWN;
    this.game.currentIndex = index;
    this.game.answersOpen = false;
    this.game.phaseStartedAt = now;
    this.game.phaseEndsAt = now + this.game.settings.countdownMs;
    this.game.questionStartedAt = null;
    this.game.questionEndsAt = null;
    this._notify(reason);
  }

  _beginQuestion(index, reason = 'question-started') {
    const question = this.questions[index];
    if (!question) {
      this.endGame();
      return;
    }
    const now = this.now();
    this.game.status = GAME_STATUS.QUESTION;
    this.game.currentIndex = index;
    this.game.phaseStartedAt = now;
    this.game.questionStartedAt = now;
    this.game.questionEndsAt = now + Number(question.timeLimit || 20) * 1000;
    this.game.phaseEndsAt = this.game.questionEndsAt;
    this.game.answersOpen = true;
    this._notify(reason);
  }

  tick(at = this.now()) {
    const { status, phaseEndsAt, questionEndsAt, answersOpen } = this.game;
    if (status === GAME_STATUS.COUNTDOWN && phaseEndsAt && at >= phaseEndsAt) {
      this._beginQuestion(this.game.currentIndex);
      return true;
    }
    if (status === GAME_STATUS.QUESTION && answersOpen && questionEndsAt && at >= questionEndsAt) {
      this.game.answersOpen = false;
      this.game.phaseEndsAt = null;
      if (this.game.mode === GAME_MODES.AUTO) {
        this._revealCurrent('auto-time-up');
      } else {
        this._notify('time-up');
      }
      return true;
    }
    if (status === GAME_STATUS.REVEAL && this.game.mode === GAME_MODES.AUTO && phaseEndsAt && at >= phaseEndsAt) {
      this._showLeaderboard('auto-reveal-complete');
      return true;
    }
    if (
      status === GAME_STATUS.LEADERBOARD &&
      this.game.mode === GAME_MODES.AUTO &&
      phaseEndsAt &&
      at >= phaseEndsAt
    ) {
      this.next();
      return true;
    }
    return false;
  }

  submitAnswer({ token, choiceIndex, choiceIndices, questionIndex, receivedAt = this.now() }) {
    const player = this.game.players[token];
    if (!player) {
      return { ok: false, code: 'NO_PLAYER', reason: 'ไม่พบผู้เล่นในห้อง' };
    }
    if (this.game.status !== GAME_STATUS.QUESTION) {
      return { ok: false, code: 'NOT_QUESTION', reason: 'ยังไม่เปิดรับคำตอบในขณะนี้' };
    }
    if (!this.game.answersOpen) {
      return { ok: false, code: 'CLOSED', reason: 'ปิดรับคำตอบแล้ว' };
    }
    if (Number(questionIndex) !== this.game.currentIndex) {
      return { ok: false, code: 'WRONG_QUESTION', reason: 'คำถามเปลี่ยนแล้ว กรุณาตอบข้อปัจจุบัน' };
    }
    const question = this.currentQuestion;
    if (!question) {
      return { ok: false, code: 'NO_QUESTION', reason: 'ไม่พบคำถาม' };
    }
    const selection = normalizeChoiceIndices(
      Array.isArray(choiceIndices) ? choiceIndices : [choiceIndex],
    );
    if (
      !selection.length ||
      selection.some((index) => index >= question.options.length)
    ) {
      return { ok: false, code: 'BAD_CHOICE', reason: 'ตัวเลือกไม่ถูกต้อง' };
    }
    if (player.answers[this.game.currentIndex]) {
      return { ok: false, code: 'DUPLICATE', reason: 'คุณตอบคำถามข้อนี้แล้ว' };
    }
    const now = this.now();
    if (now > this.game.questionEndsAt + 150) {
      if (this.game.answersOpen) {
        this.game.answersOpen = false;
        this.game.phaseEndsAt = null;
        this._notify('time-up');
      }
      return { ok: false, code: 'TOO_LATE', reason: 'หมดเวลาตอบแล้ว' };
    }
    const elapsed = Math.max(0, Math.min(now - this.game.questionStartedAt, Number(question.timeLimit) * 1000));
    player.answers[this.game.currentIndex] = {
      choiceIndices: selection,
      choiceIndex: selection[0],
      submittedAt: now,
      responseMs: elapsed,
      points: 0,
      correct: null,
      scored: false,
    };
    player.lastSeen = now;
    this._notify('answer-submitted');
    return { ok: true, responseMs: elapsed, choiceIndices: selection };
  }

  _scoreCurrentQuestion() {
    const index = this.game.currentIndex;
    if (this.game.scoredQuestions[index]) return;
    const question = this.currentQuestion;
    if (!question) return;
    for (const player of this.players) {
      const answer = player.answers[index];
      if (!answer || answer.scored) continue;
      const selection = normalizeChoiceIndices(
        answer.choiceIndices ?? [answer.choiceIndex],
      );
      answer.choiceIndices = selection;
      answer.choiceIndex = selection[0] ?? null;
      const correct = isCorrectSelection(selection, question);
      const points = calculateAnswerPoints({
        isCorrect: correct,
        responseMs: answer.responseMs,
        timeLimitSeconds: question.timeLimit,
        basePoints: question.points,
        scoringMode: this.game.scoring,
      });
      answer.correct = correct;
      answer.points = points;
      answer.scored = true;
      player.score += points;
      if (correct) player.correctCount += 1;
    }
    this.game.scoredQuestions[index] = true;
  }

  _revealCurrent(reason = 'answer-revealed') {
    if (this.game.status !== GAME_STATUS.QUESTION) {
      return { ok: false, reason: 'ไม่สามารถเปิดเฉลยในสถานะนี้ได้' };
    }
    this.game.answersOpen = false;
    this._scoreCurrentQuestion();
    this.game.status = GAME_STATUS.REVEAL;
    this.game.phaseStartedAt = this.now();
    this.game.phaseEndsAt =
      this.game.mode === GAME_MODES.AUTO ? this.now() + this.game.settings.revealMs : null;
    this._notify(reason);
    return { ok: true };
  }

  reveal() {
    return this._revealCurrent('answer-revealed');
  }

  _showLeaderboard(reason = 'leaderboard-shown') {
    if (![GAME_STATUS.REVEAL, GAME_STATUS.QUESTION].includes(this.game.status)) {
      return { ok: false, reason: 'ไม่สามารถแสดงอันดับในสถานะนี้ได้' };
    }
    if (this.game.status === GAME_STATUS.QUESTION) {
      this._revealCurrent('leaderboard-from-question');
    }
    this.game.status = GAME_STATUS.LEADERBOARD;
    this.game.phaseStartedAt = this.now();
    this.game.phaseEndsAt =
      this.game.mode === GAME_MODES.AUTO ? this.now() + this.game.settings.leaderboardMs : null;
    this._notify(reason);
    return { ok: true };
  }

  showLeaderboard() {
    return this._showLeaderboard();
  }

  next() {
    if (![GAME_STATUS.REVEAL, GAME_STATUS.LEADERBOARD].includes(this.game.status)) {
      return { ok: false, reason: 'ยังไม่สามารถไปข้อถัดไปได้' };
    }
    if (this.game.currentIndex + 1 >= this.questions.length) {
      return this.endGame();
    }
    this._beginCountdown(this.game.currentIndex + 1, 'next-question');
    return { ok: true };
  }

  skipQuestion() {
    if (this.game.status !== GAME_STATUS.QUESTION) {
      return { ok: false, reason: 'สามารถข้ามได้เฉพาะระหว่างคำถาม' };
    }
    this.game.answersOpen = false;
    this.game.skippedQuestions[this.game.currentIndex] = true;
    if (this.game.currentIndex + 1 >= this.questions.length) {
      return this.endGame('game-ended-after-skip');
    }
    this._beginCountdown(this.game.currentIndex + 1, 'question-skipped');
    return { ok: true };
  }

  endGame(reason = 'game-ended') {
    if (this.game.status === GAME_STATUS.ENDED) return { ok: true };
    this.game.status = GAME_STATUS.ENDED;
    this.game.answersOpen = false;
    this.game.phaseEndsAt = null;
    this.game.endedAt = this.now();
    this._notify(reason);
    return { ok: true };
  }

  sweepConnections(at = this.now()) {
    let changed = false;
    const timeout = this.game.settings.disconnectAfterMs;
    for (const player of this.players) {
      if (player.connected && at - (player.lastSeen || 0) > timeout) {
        player.connected = false;
        changed = true;
      }
    }
    if (changed) this._notify('presence-changed');
    return changed;
  }

  _safePlayer(player) {
    return {
      token: player.token,
      name: player.name,
      avatar: sanitizeAvatar(player.avatar),
      score: player.score,
      connected: player.connected,
      joinedAt: player.joinedAt,
      correctCount: player.correctCount || 0,
    };
  }

  getPublicState() {
    const now = this.now();
    const currentIndex = this.game.currentIndex;
    const question = this.currentQuestion;
    const isRevealed =
      question &&
      this.game.scoredQuestions[currentIndex] === true &&
      [GAME_STATUS.REVEAL, GAME_STATUS.LEADERBOARD, GAME_STATUS.ENDED].includes(this.game.status);

    const safePlayers = this.players.map((player) => {
      const answer = player.answers[currentIndex];
      const choiceIndices = answer
        ? normalizeChoiceIndices(answer.choiceIndices ?? [answer.choiceIndex])
        : [];
      return {
        token: player.token,
        name: player.name,
        avatar: sanitizeAvatar(player.avatar),
        score: player.score,
        connected: Boolean(player.connected),
        joinedAt: player.joinedAt,
        correctCount: player.correctCount || 0,
        answeredCurrent: Boolean(answer),
        rank: 0,
        answer:
          isRevealed && answer
            ? {
                choiceIndices,
                choiceIndex: choiceIndices[0] ?? null,
                correct: Boolean(answer.correct),
                points: answer.points || 0,
                responseMs: answer.responseMs || 0,
              }
            : null,
      };
    });
    const leaderboard = buildLeaderboard(safePlayers);
    const rankByToken = new Map(leaderboard.map((player) => [player.token, player.rank]));
    for (const player of safePlayers) player.rank = rankByToken.get(player.token) || 0;

    const answerCounts = question
      ? question.options.map(
          (_, index) =>
            this.players.filter((player) => {
              const answer = player.answers[currentIndex];
              if (!answer) return false;
              return normalizeChoiceIndices(
                answer.choiceIndices ?? [answer.choiceIndex],
              ).includes(index);
            }).length,
        )
      : [];

    const publicQuestion =
      question && [GAME_STATUS.QUESTION, GAME_STATUS.REVEAL, GAME_STATUS.LEADERBOARD, GAME_STATUS.ENDED].includes(this.game.status)
        ? {
            index: currentIndex,
            number: currentIndex + 1,
            text: question.text,
            image: question.image || '',
            imageId: question.imageId || '',
            options: [...question.options],
            optionImages: [...(question.optionImages || [])],
            timeLimit: question.timeLimit,
            points: question.points,
            explanation: undefined,
            correctIndex: undefined,
          }
        : null;

    return {
      pin: this.game.pin,
      status: this.game.status,
      mode: this.game.mode,
      scoring: this.game.scoring,
      joinLocked: Boolean(this.game.joinLocked),
      quiz: {
        id: this.game.quiz?.id || '',
        title: this.game.quiz?.title || '',
        emoji: this.game.quiz?.emoji || '✨',
      },
      currentIndex,
      nextQuestionNumber:
        this.game.status === GAME_STATUS.COUNTDOWN ? currentIndex + 1 : currentIndex >= 0 ? currentIndex + 1 : 0,
      totalQuestions: this.questions.length,
      question: publicQuestion,
      showQuestionCard: Boolean(publicQuestion),
      reveal: isRevealed
        ? {
            correctIndices: correctIndicesOf(question),
            correctIndex: correctIndicesOf(question)[0] ?? null,
            explanation: question.explanation || '',
            answerCounts,
            answeredCount: this.players.filter((player) => player.answers[currentIndex]).length,
          }
        : null,
      phaseStartedAt: this.game.phaseStartedAt,
      phaseEndsAt: this.game.phaseEndsAt,
      questionStartedAt: this.game.questionStartedAt,
      questionEndsAt: this.game.questionEndsAt,
      answersOpen: Boolean(this.game.answersOpen),
      timeUp:
        this.game.status === GAME_STATUS.QUESTION && !this.game.answersOpen && Boolean(this.game.questionEndsAt),
      answeredCount: question
        ? this.players.filter((player) => player.answers[currentIndex]).length
        : 0,
      playerCount: this.players.length,
      connectedCount: this.players.filter((player) => player.connected).length,
      players: leaderboard,
      serverNow: now,
      updatedAt: this.game.updatedAt,
      hostOnline: true,
    };
  }

  /** Public state enriched for the host UI only (still no correct answer in question). */
  getHostState() {
    return this.getPublicState();
  }
}
