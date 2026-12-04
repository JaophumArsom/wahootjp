import {
  createGameRepository,
  createImageStore,
  createQuizRepository,
  hostSession,
  uid,
} from './storage.js';
import {
  GameEngine,
  GAME_STATUS,
  GAME_MODES,
  MODE_DESCRIPTIONS,
  createInitialGame,
} from './game-engine.js';
import {
  CHANNEL_NAME,
  EVENTS,
  createCommunicationAdapter,
  sendEvent,
} from './sync.js';
import { CountdownTimer, formatClock } from './timer.js';
import {
  $,
  answerLetter,
  confirmDialog,
  copyText,
  escapeHTML,
  formatNumber,
  guardAdminPage,
  initGlobalUI,
  readQueryParam,
  setButtonBusy,
  showToast,
} from './app.js';
import { avatarMarkup } from './avatar.js';

initGlobalUI();

const EMBEDDED = readQueryParam('embed') === '1';
if (EMBEDDED) document.body.classList.add('host-embedded');

const quizRepository = createQuizRepository();
const gameRepository = createGameRepository();
const imageStore = createImageStore();

let communication = null;
let engine = null;
let pin = null;
let joinUrl = '';
let currentView = '';
let lastBroadcastAt = 0;
let lastQrPin = '';
let lastRenderedStageKey = '';
let quizzes = [];
let selectedQuizId = '';
let creating = false;
let hostId = uid('host');
let storageErrorShown = false;

const views = {
  loading: $('#loadingView'),
  setup: $('#setupView'),
  lobby: $('#lobbyView'),
  game: $('#gameView'),
  result: $('#resultView'),
};

const stageTimer = new CountdownTimer({
  interval: 80,
  onTick(remaining, elapsed, duration) {
    const value = document.querySelector('[data-host-timer]');
    if (value) value.textContent = formatClock(remaining);
    const dial = document.querySelector('[data-host-timer-dial]');
    if (dial) {
      const remainingRatio = Math.max(0, Math.min(1, remaining / duration));
      dial.style.setProperty('--progress', remainingRatio.toFixed(3));
      dial.classList.toggle('is-warning', remaining <= 5000);
    }
    const countdownNumber = document.querySelector('[data-host-countdown]');
    if (countdownNumber) {
      countdownNumber.textContent = String(Math.max(1, Math.ceil(remaining / 1000)));
    }
    document.querySelectorAll('[data-host-phase-countdown]').forEach((element) => {
      element.textContent = formatClock(remaining);
    });
  },
});

function showView(name) {
  for (const [key, element] of Object.entries(views)) {
    if (element) element.hidden = key !== name;
  }
  if (currentView && currentView !== name && name !== 'lobby') {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  currentView = name;
}

function buildJoinUrl(roomPin) {
  const url = new URL('player.html', window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('pin', roomPin);
  return url.href;
}

function formatPin(roomPin) {
  const value = String(roomPin || '');
  return value.length === 6 ? `${value.slice(0, 3)} ${value.slice(3)}` : value;
}

function modeLabel(mode) {
  return mode === GAME_MODES.AUTO ? 'Automatic' : 'Host Controlled';
}

function scoringLabel(scoring) {
  return scoring === 'speed' ? 'Speed-Based Score' : 'Standard Score';
}

function statusText(state) {
  switch (state.status) {
    case GAME_STATUS.COUNTDOWN:
      return `ข้อ ${state.nextQuestionNumber}/${state.totalQuestions} กำลังจะเริ่ม`;
    case GAME_STATUS.QUESTION:
      return state.answersOpen
        ? `ข้อ ${state.currentIndex + 1}/${state.totalQuestions} · เปิดรับคำตอบ`
        : `ข้อ ${state.currentIndex + 1}/${state.totalQuestions} · หมดเวลาตอบ`;
    case GAME_STATUS.REVEAL:
      return `เฉลยข้อ ${state.currentIndex + 1}/${state.totalQuestions}`;
    case GAME_STATUS.LEADERBOARD:
      return 'Leaderboard หลังจบข้อ';
    case GAME_STATUS.ENDED:
      return 'จบการแข่งขัน';
    default:
      return 'กำลังเล่น';
  }
}

function leaderboardRow(player, { selfToken = null, animate = false } = {}) {
  const rank = Number(player.rank) || 0;
  const rankClass = rank <= 3 ? ` leaderboard-rank--${rank}` : '';
  const isSelf = selfToken && player.token === selfToken;
  return `
    <div class="leaderboard-row${isSelf ? ' is-self' : ''}${player.connected === false ? ' is-disconnected' : ''}" ${
      animate ? 'style="animation: fade-up .25s ease both"' : ''
    }>
      <span class="leaderboard-rank${rankClass}">${rank || '—'}</span>
      ${avatarMarkup(player.avatar, player.name, 'avatar--sm')}
      <div class="leaderboard-player">
        <strong>${escapeHTML(player.name)}</strong>
        <span>
          <span class="leaderboard-status${player.connected === false ? ' leaderboard-status--offline' : ''}"></span>
          ${player.correctCount || 0} ข้อถูก${isSelf ? ' · คุณ' : ''}
        </span>
      </div>
      <span class="leaderboard-score">${formatNumber(player.score)}</span>
    </div>
  `;
}

function renderLeaderboard(players, options = {}) {
  if (!players?.length) {
    return '<div class="leaderboard-empty">ยังไม่มีผู้เล่นในห้อง</div>';
  }
  return players.map((player) => leaderboardRow(player, options)).join('');
}

async function broadcastState(state = engine?.getPublicState()) {
  if (!communication || !pin || !state) return;
  try {
    await sendEvent(communication, EVENTS.STATE, { pin, payload: state });
    lastBroadcastAt = Date.now();
  } catch (error) {
    console.error('[host] Broadcast failed', error);
  }
}

function ensureQr(container, text, key) {
  if (!container) return;
  const cacheKey = `${key}:${text}`;
  if (container.dataset.qrKey === cacheKey) return;
  container.innerHTML = '';
  container.dataset.qrKey = cacheKey;
  if (!window.QRCode) {
    container.innerHTML = `<div class="qr-fallback">QR Code library ไม่พร้อมใช้งาน<br />เปิดลิงก์ด้านล่างแทน</div>`;
    return;
  }
  try {
    new window.QRCode(container, {
      text,
      width: 256,
      height: 256,
      colorDark: '#17152f',
      colorLight: '#ffffff',
      correctLevel: window.QRCode.CorrectLevel.M,
    });
  } catch (error) {
    console.error('[host] QR generation failed', error);
    container.innerHTML = `<div class="qr-fallback">สร้าง QR Code ไม่สำเร็จ</div>`;
  }
}

async function copyRoomPin() {
  if (!pin) return;
  const ok = await copyText(pin);
  showToast(ok ? `คัดลอก PIN ${pin} แล้ว` : 'คัดลอกไม่สำเร็จ กรุณาคัดลอกด้วยตัวเอง', ok ? 'success' : 'error');
}

async function copyRoomLink() {
  if (!joinUrl) return;
  const ok = await copyText(joinUrl);
  showToast(ok ? 'คัดลอกลิงก์เข้าร่วมแล้ว' : 'คัดลอกไม่สำเร็จ', ok ? 'success' : 'error');
}

function openQrModal() {
  const modal = $('#qrModal');
  if (!modal || !joinUrl) return;
  $('#qrModalLink').textContent = joinUrl;
  modal.hidden = false;
  document.body.classList.add('is-locked');
  ensureQr($('#qrModalFrame'), joinUrl, `modal-${pin}`);
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = true;
  document.body.classList.remove('is-locked');
}

function renderSetup() {
  showView('setup');
  const options = $('#quizOptions');
  if (!quizzes.length) {
    options.innerHTML = `
      <div class="quiz-picker-empty">
        <p>ยังไม่มีชุดคำถามในระบบ</p>
        <a class="btn btn--secondary btn--sm" href="admin.html">สร้างชุดคำถาม</a>
      </div>
    `;
    $('#createGameButton').disabled = true;
    $('#createSummary').textContent = 'ต้องมีชุดคำถามอย่างน้อย 1 ชุดก่อนสร้างเกม';
    return;
  }
  const requested = readQueryParam('quiz');
  selectedQuizId =
    quizzes.find((quiz) => quiz.id === selectedQuizId)?.id ||
    quizzes.find((quiz) => quiz.id === requested)?.id ||
    quizzes[0].id;
  options.innerHTML = quizzes
    .map(
      (quiz) => `
      <label class="quiz-select-option">
        <input type="radio" name="quizId" value="${escapeHTML(quiz.id)}" ${
          quiz.id === selectedQuizId ? 'checked' : ''
        } />
        <span class="quiz-select-option__emoji">${escapeHTML(quiz.emoji || '✨')}</span>
        <span class="quiz-select-option__body">
          <strong>${escapeHTML(quiz.title)}</strong>
          <span>${quiz.questions?.length || 0} คำถาม · ${escapeHTML(quiz.description || 'ชุดคำถามพร้อมเล่น')}</span>
        </span>
        <span class="quiz-select-option__check">✓</span>
      </label>
    `,
    )
    .join('');
  options.querySelectorAll('.quiz-select-option').forEach((label, index) => {
    label.style.animation = `fade-up .3s ${index * 0.04}s var(--ease) both`;
  });
  updateCreateSummary();
}

function updateCreateSummary() {
  const quiz = quizzes.find((item) => item.id === selectedQuizId);
  const mode = document.querySelector('input[name="mode"]:checked')?.value || 'host';
  const scoring = document.querySelector('input[name="scoring"]:checked')?.value || 'standard';
  if (!quiz) {
    $('#createSummary').textContent = 'เลือกชุดคำถามเพื่อดูรายละเอียด';
    return;
  }
  const questions = quiz.questions?.length || 0;
  const totalSeconds = (quiz.questions || []).reduce((sum, question) => sum + (Number(question.timeLimit) || 0), 0);
  $('#createSummary').textContent = `${quiz.title} · ${questions} ข้อ · ประมาณ ${Math.max(
    1,
    Math.ceil(totalSeconds / 60),
  )} นาที · ${modeLabel(mode)} · ${scoringLabel(scoring)}`;
}

function renderLobby(state) {
  showView('lobby');
  joinUrl = buildJoinUrl(pin);
  document.title = `Waiting Room ${pin} — Wahoot By พี่ภูมิ`;
  $('#lobbyPin').textContent = formatPin(pin);
  $('#lobbyQuizTitle').textContent = state.quiz?.title || engine.game.quiz.title;
  $('#lobbyQuestionCount').textContent = `${state.totalQuestions} คำถาม`;
  $('#lobbyModeLabel').textContent = modeLabel(state.mode);
  $('#lobbyScoringLabel').textContent = scoringLabel(state.scoring);
  $('#lobbyPlayerBadge').textContent = `${state.playerCount} คน`;
  $('#lobbyReadyCount').textContent = `${state.connectedCount} คน`;
  $('#lobbyTotalQuestions').textContent = `${state.totalQuestions} ข้อ`;
  $('#lobbyPlayerHint').textContent = state.joinLocked
    ? 'ปิดรับผู้เล่นใหม่แล้ว'
    : state.playerCount
      ? 'รอ Host เริ่มเกม…'
      : 'กำลังรอผู้เล่นเข้าร่วม…';
  $('#lobbyJoinLockToggle').checked = Boolean(state.joinLocked);
  const startButton = $('#startGameButton');
  startButton.disabled = state.playerCount < 1;
  startButton.innerHTML =
    state.playerCount < 1
      ? 'รอผู้เล่นอย่างน้อย 1 คน'
      : `เริ่มเกม · ${state.playerCount} ผู้เล่น
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 3 14 9-14 9V3Z" /></svg>`;

  $('#lobbyQuizDescription').textContent = engine.game.quiz.description || 'ไม่มีคำอธิบาย';
  $('#lobbyModeInfo').textContent = MODE_DESCRIPTIONS[state.mode] || modeLabel(state.mode);
  $('#lobbyScoringInfo').textContent =
    state.scoring === 'speed' ? 'ตอบถูกและเร็วได้คะแนนมากขึ้น' : 'ตอบถูกได้คะแนนเต็มตามข้อ';

  const players = $('#lobbyPlayers');
  if (!state.players.length) {
    players.innerHTML = `
      <div class="players-empty">
        <span>👋</span>
        <p>ยังไม่มีผู้เล่น — แชร์ PIN ${formatPin(pin)} ให้เพื่อนก่อนเริ่มเกม</p>
      </div>
    `;
  } else {
    players.innerHTML = state.players
      .map(
        (player) => `
          <div class="lobby-player">
            ${avatarMarkup(player.avatar, player.name, 'avatar--sm')}
            <div class="lobby-player__body">
              <strong>${escapeHTML(player.name)}</strong>
              <span>เข้าร่วมแล้ว</span>
            </div>
            <span class="player-online-dot${player.connected === false ? ' player-online-dot--offline' : ''}" title="${
              player.connected === false ? 'ขาดการเชื่อมต่อ' : 'เชื่อมต่ออยู่'
            }"></span>
          </div>
        `,
      )
      .join('');
  }

  if (lastQrPin !== pin) {
    lastQrPin = pin;
    ensureQr($('#lobbyQr'), joinUrl, `lobby-${pin}`);
  }
}

function correctIndexSet(reveal) {
  if (!reveal) return new Set();
  if (Array.isArray(reveal.correctIndices)) return new Set(reveal.correctIndices);
  return new Set(reveal.correctIndex === null || reveal.correctIndex === undefined ? [] : [reveal.correctIndex]);
}

function answerGrid(question, reveal, query = '') {
  const correctSet = correctIndexSet(reveal);
  return question.options
    .map((option, index) => {
      const count = reveal?.answerCounts?.[index] || 0;
      const correctClass = reveal ? (correctSet.has(index) ? ' is-correct' : ' is-wrong') : '';
      const mark = reveal
        ? correctSet.has(index)
          ? '<span class="answer-mark answer-mark--ok">✓</span>'
          : '<span class="answer-mark answer-mark--no">✗</span>'
        : '';
      const optionImage = question.optionImages?.[index] || '';
      return `
        <div class="host-answer tone-${index}${correctClass}">
          <span class="host-answer__key">${answerLetter(index)}</span>
          <span class="host-answer__text">
            ${optionImage ? `<span class="host-answer__thumb" data-option-image-id="${escapeHTML(optionImage)}"></span>` : ''}
            ${escapeHTML(option)}
          </span>
          <span class="host-answer__count">${count}</span>
          ${mark}
        </div>
      `;
    })
    .join('');
}

function stageKey(state) {
  return [
    state.status,
    state.currentIndex,
    state.answersOpen,
    state.timeUp,
    state.answeredCount,
    Boolean(state.reveal),
    (state.reveal?.correctIndices || []).join(','),
    state.reveal?.correctIndex ?? '',
    state.players.map((player) => `${player.token}:${player.score}:${player.connected}:${player.answeredCurrent}:${player.avatar?.type || ''}`).join(','),
  ].join('|');
}

function renderQuestionStage(state) {
  const question = state.question;
  if (!question) return '';
  const reveal = state.reveal;
  const hasImage = Boolean(question.image || question.imageId);
  const answered = state.answeredCount;
  const total = state.playerCount;
  const answeredPercent = total ? Math.min(100, (answered / total) * 100) : 0;
  const isAuto = state.mode === GAME_MODES.AUTO;
  return `
    <div class="stage-top">
      <div class="stage-badges">
        <span class="badge badge--primary">ข้อ ${state.currentIndex + 1} / ${state.totalQuestions}</span>
        <span class="badge">${question.points} คะแนน</span>
        ${
          reveal
            ? '<span class="badge badge--green">เฉลยแล้ว</span>'
            : state.answersOpen
              ? '<span class="badge badge--live badge--green">เปิดรับคำตอบ</span>'
              : '<span class="badge badge--red">หมดเวลาตอบ</span>'
        }
        ${isAuto ? '<span class="badge badge--cyan">AUTO</span>' : ''}
      </div>
      ${
        state.status === GAME_STATUS.QUESTION
          ? `<div class="stage-timer">
              <div class="timer-dial" data-host-timer-dial>
                <strong data-host-timer>${formatClock(
                  Math.max(0, (state.questionEndsAt || Date.now()) - Date.now()),
                )}</strong>
              </div>
            </div>`
          : ''
      }
    </div>

    <div class="host-question">
      <div class="host-question__media${hasImage ? '' : ' is-empty'}" id="hostQuestionMedia">
        ${hasImage ? `<img id="hostQuestionImage" alt="รูปภาพประกอบคำถาม" />` : ''}
      </div>
      <h2>${escapeHTML(question.text)}</h2>
      <div class="host-answer-grid${reveal ? ' is-revealed' : ''}">
        ${answerGrid(question, reveal)}
      </div>
      ${
        reveal
          ? (() => {
              const correctSet = correctIndexSet(reveal);
              const answers = question.options
                .map((option, index) =>
                  correctSet.has(index)
                    ? `${answerLetter(index)}. ${escapeHTML(option)}`
                    : '',
                )
                .filter(Boolean)
                .join(' · ');
              return `<div class="reveal-banner">
              <span class="reveal-banner__icon">✓</span>
              <div>
                <strong>คำตอบที่ถูกต้อง: ${answers}</strong>
                <p>${escapeHTML(reveal.explanation || 'ไม่มีคำอธิบายเพิ่มเติม')}</p>
              </div>
            </div>`;
            })()
          : ''
      }
      ${state.timeUp && !reveal ? '<div class="timeup-banner">หมดเวลาตอบแล้ว — กด “เปิดเฉลย” เพื่อดูคำตอบ</div>' : ''}
      ${
        state.status === GAME_STATUS.QUESTION
          ? `<div class="answer-progress">
              <span>ตอบแล้ว <strong>${answered}</strong> / ${total} คน</span>
              <div class="progress"><div class="progress__bar${answered === total && total ? '' : ' progress__bar--danger'}" style="width: ${answeredPercent}%"></div></div>
              <span>${total ? Math.round(answeredPercent) : 0}%</span>
            </div>`
          : `<div class="answer-progress">
              <span>ตอบแล้ว <strong>${reveal?.answeredCount ?? answered}</strong> / ${total} คน</span>
              <div class="progress"><div class="progress__bar" style="width: ${
                total ? Math.round(((reveal?.answeredCount ?? answered) / total) * 100) : 0
              }%"></div></div>
              <span>${total ? Math.round(((reveal?.answeredCount ?? answered) / total) * 100) : 0}%</span>
            </div>`
      }
    </div>
  `;
}

function renderCountdownStage(state) {
  return `
    <div class="stage-top">
      <div class="stage-badges">
        <span class="badge badge--primary">ข้อ ${state.nextQuestionNumber} / ${state.totalQuestions}</span>
        <span class="badge badge--cyan">${modeLabel(state.mode)}</span>
      </div>
    </div>
    <div class="countdown-stage">
      <span class="countdown-stage__label">GET READY</span>
      <div class="countdown-big" data-host-countdown>3</div>
      <h2>ข้อ ${state.nextQuestionNumber} กำลังจะเริ่ม</h2>
      <p>ทุกคนเตรียมตัวให้พร้อม คำถามจะปรากฏบนหน้าจอผู้เล่นทุกคนพร้อมกัน</p>
    </div>
  `;
}

function renderLeaderboardStage(state) {
  const topPlayers = state.players.slice(0, 10);
  const isLast = state.currentIndex + 1 >= state.totalQuestions;
  return `
    <div class="stage-leaderboard">
      <div class="stage-leaderboard__hero">
        <div>
          <span class="section-kicker">LEADERBOARD</span>
          <h2>อันดับหลังข้อ ${state.currentIndex + 1}</h2>
          <p>${
            state.mode === GAME_MODES.AUTO
              ? `ระบบจะ${isLast ? 'สรุปผล' : 'ไปข้อถัดไป'}ในอีก <strong data-host-phase-countdown>—</strong>`
              : isLast
                ? 'กด “ดูผลสรุป” เพื่อจบการแข่งขัน'
                : 'กด “ข้อถัดไป” เมื่อพร้อม'
          }</p>
        </div>
        <span class="badge badge--primary">${state.playerCount} ผู้เล่น</span>
      </div>
      <div class="leaderboard-list">
        ${renderLeaderboard(topPlayers, { animate: true })}
      </div>
      ${state.players.length > 10 ? `<p class="muted text-center" style="margin-top: 12px; font-size: .76rem">แสดง 10 อันดับแรกจาก ${state.playerCount} คน</p>` : ''}
    </div>
  `;
}

function renderGame(state) {
  showView('game');
  document.title = `Host ${pin} — Wahoot By พี่ภูมิ`;
  joinUrl = buildJoinUrl(pin);
  $('#gamePin').textContent = pin;
  $('#gameQuizTitle').textContent = state.quiz?.title || '';
  $('#gameStatusText').textContent = statusText(state);
  $('#gamePlayerCount').textContent = `${state.connectedCount}/${state.playerCount} ผู้เล่น`;
  $('#hostBoardCount').textContent = state.playerCount;
  $('#hostInfoQuiz').textContent = state.quiz?.title || '—';
  $('#hostInfoMode').textContent = modeLabel(state.mode);
  $('#hostInfoScoring').textContent = scoringLabel(state.scoring);
  $('#hostInfoConnected').textContent = `${state.connectedCount} / ${state.playerCount}`;
  $('#hostLeaderboard').innerHTML = renderLeaderboard(state.players, { animate: true });

  const stage = $('#hostStage');
  const key = stageKey(state);
  if (key !== lastRenderedStageKey) {
    lastRenderedStageKey = key;
    if (state.status === GAME_STATUS.COUNTDOWN) {
      stage.innerHTML = renderCountdownStage(state);
    } else if (state.status === GAME_STATUS.LEADERBOARD) {
      stage.innerHTML = renderLeaderboardStage(state);
    } else {
      stage.innerHTML = renderQuestionStage(state);
    }
    hydrateStageImage(state);
  }
  renderHostControls(state);
  syncStageTimer(state);
}

function hydrateStageImage(state) {
  hydrateHostOptionThumbs(state.question);
  const img = $('#hostQuestionImage');
  if (!img || !state.question) return;
  img.onerror = () => {
    img.closest('.host-question__media')?.classList.add('is-empty');
  };
  if (state.question.imageId) {
    imageStore
      .getURL(state.question.imageId)
      .then((url) => {
        if (url) img.src = url;
        else img.closest('.host-question__media')?.classList.add('is-empty');
      })
      .catch(() => img.closest('.host-question__media')?.classList.add('is-empty'));
  } else if (state.question.image) {
    img.src = state.question.image;
  } else {
    img.closest('.host-question__media')?.classList.add('is-empty');
  }
}

function hydrateHostOptionThumbs(question) {
  if (!question?.optionImages) return;
  question.optionImages.forEach((id, index) => {
    if (!id) return;
    const holder = document.querySelector(`[data-option-image-id="${CSS.escape(id)}"]`);
    if (!holder) return;
    imageStore
      .getURL(id)
      .then((url) => {
        if (url) {
          holder.style.backgroundImage = `url("${url}")`;
          holder.classList.add('is-loaded');
        }
      })
      .catch(() => {});
  });
}

function syncStageTimer(state) {
  let deadline = null;
  let startedAt = null;
  let duration = 0;
  if (state.status === GAME_STATUS.QUESTION) {
    deadline = state.questionEndsAt;
    startedAt = state.questionStartedAt;
    duration = (state.question?.timeLimit || 0) * 1000;
  } else if (state.status === GAME_STATUS.COUNTDOWN) {
    deadline = state.phaseEndsAt;
    startedAt = state.phaseStartedAt;
    duration = engine?.game?.settings?.countdownMs || 3000;
  } else if (
    state.status === GAME_STATUS.REVEAL &&
    state.mode === GAME_MODES.AUTO
  ) {
    deadline = state.phaseEndsAt;
    startedAt = state.phaseStartedAt;
    duration = engine?.game?.settings?.revealMs || 6000;
  } else if (state.status === GAME_STATUS.LEADERBOARD && state.mode === GAME_MODES.AUTO) {
    deadline = state.phaseEndsAt;
    startedAt = state.phaseStartedAt;
    duration = engine?.game?.settings?.leaderboardMs || 5000;
  }
  if (!deadline) {
    stageTimer.stop();
    return;
  }
  if (stageTimer.endsAt === deadline) {
    stageTimer.tick();
    return;
  }
  stageTimer.start(deadline, { startedAt: startedAt || Date.now(), duration });
}

function controlInfo(state) {
  if (state.status === GAME_STATUS.COUNTDOWN) {
    return `ข้อ ${state.nextQuestionNumber} กำลังจะเริ่ม`;
  }
  if (state.status === GAME_STATUS.QUESTION) {
    if (!state.answersOpen) return 'หมดเวลาตอบแล้ว — เปิดเฉลยได้เลย';
    return `ตอบแล้ว ${state.answeredCount} / ${state.playerCount} คน`;
  }
  if (state.status === GAME_STATUS.REVEAL) {
    if (state.mode === GAME_MODES.AUTO && state.phaseEndsAt) {
      return `ระบบจะแสดง Leaderboard ในอีก <strong data-host-phase-countdown>—</strong>`;
    }
    return 'เฉลยแล้ว — เลือกไปข้อถัดไปหรือดู Leaderboard';
  }
  if (state.status === GAME_STATUS.LEADERBOARD) {
    if (state.mode === GAME_MODES.AUTO && state.phaseEndsAt) {
      return `ระบบจะไปต่อในอีก <strong data-host-phase-countdown>—</strong>`;
    }
    return 'พร้อมไปข้อถัดไป';
  }
  return '';
}

function renderHostControls(state) {
  const actions = $('#hostControlsActions');
  const info = document.querySelector('.host-controls__info');
  if (info) {
    info.innerHTML = `<span class="badge badge--primary">${escapeHTML(
      modeLabel(state.mode),
    )}</span><span>${controlInfo(state)}</span>`;
  }
  const isLast = state.currentIndex + 1 >= state.totalQuestions;
  const buttons = [];
  if (state.status === GAME_STATUS.COUNTDOWN) {
    buttons.push(`<button class="btn btn--danger-soft" type="button" data-host-action="end">จบเกม</button>`);
  } else if (state.status === GAME_STATUS.QUESTION) {
    buttons.push(
      `<button class="btn btn--primary" type="button" data-host-action="reveal">เปิดเฉลย</button>`,
    );
    buttons.push(`<button class="btn btn--secondary" type="button" data-host-action="skip">ข้ามข้อ</button>`);
    buttons.push(`<button class="btn btn--danger-soft" type="button" data-host-action="end">จบเกม</button>`);
  } else if (state.status === GAME_STATUS.REVEAL) {
    buttons.push(
      `<button class="btn btn--primary" type="button" data-host-action="next">${
        isLast ? 'ดูผลสรุป' : 'ข้อถัดไป'
      }</button>`,
    );
    buttons.push(
      `<button class="btn btn--secondary" type="button" data-host-action="leaderboard">Leaderboard</button>`,
    );
    buttons.push(`<button class="btn btn--danger-soft" type="button" data-host-action="end">จบเกม</button>`);
  } else if (state.status === GAME_STATUS.LEADERBOARD) {
    buttons.push(
      `<button class="btn btn--primary" type="button" data-host-action="next">${
        isLast ? 'ดูผลสรุป' : 'ข้อถัดไป'
      }</button>`,
    );
    buttons.push(`<button class="btn btn--danger-soft" type="button" data-host-action="end">จบเกม</button>`);
  }
  actions.innerHTML = buttons.join('');
}

function renderResult(state) {
  showView('result');
  document.title = `ผลการแข่งขัน ${pin} — Wahoot By พี่ภูมิ`;
  const players = state.players || [];
  const winner = players[0];
  $('#resultSubtitle').textContent = winner
    ? `ขอแสดงความยินดีกับ ${winner.name} ที่คว้าอันดับ 1 ไปครอง!`
    : 'ไม่มีผู้เล่นเข้าร่วมการแข่งขัน';
  $('#resultPlayerCount').textContent = `${players.length} ผู้เล่น`;
  $('#resultQuizTitle').textContent = state.quiz?.title || '—';
  $('#resultQuestionCount').textContent = `${state.totalQuestions} ข้อ`;
  $('#resultScoring').textContent = scoringLabel(state.scoring);
  $('#resultTotalPlayers').textContent = `${players.length} คน`;

  const podium = $('#resultPodium');
  if (!players.length) {
    podium.innerHTML = `<p style="padding: 30px; color: rgba(255,255,255,.55)">ยังไม่มีผู้เล่นในห้องนี้</p>`;
  } else {
    const order = [players[1], players[0], players[2]].filter(Boolean);
    podium.innerHTML = order
      .map((player) => {
        const rank = player.rank;
        return `
          <div class="podium-place podium-place--${rank}">
            ${avatarMarkup(player.avatar, player.name, 'podium-avatar')}
            <div class="podium-name">${escapeHTML(player.name)}</div>
            <div class="podium-score">${formatNumber(player.score)} คะแนน</div>
            <div class="podium-block">${rank}</div>
          </div>
        `;
      })
      .join('');
  }

  $('#resultTableBody').innerHTML = players.length
    ? players
        .map(
          (player) => `
            <tr>
              <td><span class="leaderboard-rank${player.rank <= 3 ? ` leaderboard-rank--${player.rank}` : ''}">${player.rank}</span></td>
              <td>
                <div class="result-player-cell">
                  ${avatarMarkup(player.avatar, player.name, 'avatar--sm')}
                  <strong>${escapeHTML(player.name)}</strong>
                </div>
              </td>
              <td>${player.correctCount || 0} / ${state.totalQuestions}</td>
              <td><strong>${formatNumber(player.score)}</strong></td>
            </tr>
          `,
        )
        .join('')
    : `<tr><td colspan="4" class="muted" style="text-align:center; padding: 30px">ไม่มีข้อมูลผู้เล่น</td></tr>`;
}

function renderState(state) {
  if (!state) return;
  if (state.status === GAME_STATUS.LOBBY) renderLobby(state);
  else if (state.status === GAME_STATUS.ENDED) renderResult(state);
  else renderGame(state);
}

function attachEngine(game, { notify = false } = {}) {
  pin = String(game.pin);
  joinUrl = buildJoinUrl(pin);
  engine = new GameEngine({
    game,
    saveGame: (nextGame) => gameRepository.saveGame(nextGame),
    onChange: (state) => {
      renderState(state);
      void broadcastState(state);
    },
    onError: (error) => {
      console.error('[host] Game error', error);
      if (!storageErrorShown) {
        storageErrorShown = true;
        showToast(error?.message || 'บันทึกสถานะเกมไม่สำเร็จ', 'error', 6000);
      }
    },
  });
  hostSession.write({ pin, hostId: game.hostId || hostId });
  renderState(engine.getPublicState());
  void broadcastState(engine.getPublicState());
  if (notify) {
    showToast(
      engine.getPublicState().status === GAME_STATUS.ENDED
        ? 'เปิดผลการแข่งขันเดิมอยู่'
        : 'โหลดห้องเดิมสำเร็จ สถานะเกมยังอยู่ครบ',
      'success',
    );
  }
}

async function createGame(event) {
  event?.preventDefault();
  if (creating) return;
  const form = $('#createGameForm');
  const quizId = form.querySelector('input[name="quizId"]:checked')?.value;
  const quiz = quizzes.find((item) => item.id === quizId);
  const mode = form.querySelector('input[name="mode"]:checked')?.value || GAME_MODES.HOST;
  const scoring =
    form.querySelector('input[name="scoring"]:checked')?.value || 'standard';
  const errorBox = $('#createFormError');
  errorBox.hidden = true;

  if (!quiz) {
    errorBox.textContent = 'กรุณาเลือกชุดคำถาม';
    errorBox.hidden = false;
    return;
  }
  if (!quiz.questions?.length) {
    errorBox.textContent = 'ชุดคำถามนี้ยังไม่มีคำถาม กรุณาเพิ่มคำถามก่อนสร้างเกม';
    errorBox.hidden = false;
    return;
  }

  creating = true;
  const button = $('#createGameButton');
  setButtonBusy(button, true, 'กำลังสร้างห้อง…');
  try {
    const newPin = await gameRepository.generateUniquePin();
    const game = createInitialGame({
      pin: newPin,
      hostId,
      quiz,
      mode,
      scoring,
    });
    await gameRepository.saveGame(game);
    history.replaceState(null, '', `host.html?pin=${newPin}${EMBEDDED ? '&embed=1' : ''}`);
    attachEngine(game);
    showToast(`สร้างห้อง ${newPin} สำเร็จ — แชร์ PIN ให้ผู้เล่นได้เลย`, 'success', 4500);
  } catch (error) {
    console.error('[host] Create game failed', error);
    errorBox.textContent = error.message || 'สร้างห้องไม่สำเร็จ กรุณาลองอีกครั้ง';
    errorBox.hidden = false;
  } finally {
    creating = false;
    setButtonBusy(button, false);
  }
}

async function startGame() {
  if (!engine) return;
  const result = engine.startGame();
  if (!result.ok) {
    showToast(result.reason, 'warning');
    return;
  }
  showToast('เริ่มเกมแล้ว! ข้อแรกกำลังจะมา', 'success');
}

function challengeJoinLock(checked) {
  if (!engine) return;
  const result = engine.setJoinLocked(checked);
  if (!result.ok) {
    showToast(result.reason, 'warning');
    $('#lobbyJoinLockToggle').checked = !checked;
    return;
  }
  showToast(checked ? 'ปิดรับผู้เล่นใหม่แล้ว' : 'เปิดรับผู้เล่นใหม่แล้ว', 'info');
}

async function handleHostAction(action) {
  if (!engine) return;
  if (action === 'reveal') {
    const result = engine.reveal();
    if (!result.ok) showToast(result.reason, 'warning');
    return;
  }
  if (action === 'next') {
    const result = engine.next();
    if (!result.ok) showToast(result.reason, 'warning');
    return;
  }
  if (action === 'leaderboard') {
    const result = engine.showLeaderboard();
    if (!result.ok) showToast(result.reason, 'warning');
    return;
  }
  if (action === 'skip') {
    const ok = await confirmDialog({
      title: 'ข้ามคำถามข้อนี้?',
      message: 'คะแนนของข้อนี้จะไม่ถูกนับ และระบบจะไปข้อถัดไปทันที',
      confirmText: 'ข้ามข้อนี้',
      cancelText: 'ยกเลิก',
      danger: true,
    });
    if (!ok) return;
    const result = engine.skipQuestion();
    if (!result.ok) showToast(result.reason, 'warning');
    return;
  }
  if (action === 'end') {
    await endGame();
  }
}

async function endGame() {
  if (!engine) return;
  if (!engine.game?.status || engine.game.status === GAME_STATUS.ENDED) return;
  const ok = await confirmDialog({
    title: 'จบการแข่งขันตอนนี้?',
    message: 'ผู้เล่นทุกคนจะเห็นผลสรุปทันที และจะไม่สามารถตอบข้อที่ค้างอยู่ได้',
    confirmText: 'จบเกม',
    cancelText: 'เล่นต่อ',
    danger: true,
  });
  if (!ok) return;
  engine.endGame();
  showToast('จบการแข่งขันแล้ว', 'info');
}

async function handleMessage(message) {
  if (!engine || !message || message.protocol !== 1) return;
  if (String(message.pin) !== String(pin)) return;
  const payload = message.payload || {};
  const target = message.target;
  try {
    switch (message.type) {
      case EVENTS.JOIN_REQUEST: {
        const result = engine.addPlayer({
          token: payload.token,
          name: payload.name,
          avatar: payload.avatar,
        });
        if (result.ok) {
          await sendEvent(communication, EVENTS.JOIN_ACCEPTED, {
            pin,
            target: payload.token,
            payload: { player: result.player, reconnected: Boolean(result.reconnected) },
          });
          void broadcastState();
        } else {
          await sendEvent(communication, EVENTS.JOIN_REJECTED, {
            pin,
            target: payload.token,
            payload: { reason: result.reason, code: result.code },
          });
        }
        break;
      }
      case EVENTS.REJOIN: {
        const result = engine.reconnectPlayer(payload.token);
        if (result.ok) {
          await sendEvent(communication, EVENTS.JOIN_ACCEPTED, {
            pin,
            target: payload.token,
            payload: { player: result.player, reconnected: true },
          });
          void broadcastState();
        } else {
          await sendEvent(communication, EVENTS.JOIN_REJECTED, {
            pin,
            target: payload.token,
            payload: { reason: result.reason, code: result.code },
          });
        }
        break;
      }
      case EVENTS.PLAYER_ANSWER: {
        const result = engine.submitAnswer({
          token: payload.token,
          choiceIndices: payload.choiceIndices,
          choiceIndex: payload.choiceIndex,
          questionIndex: payload.questionIndex,
          receivedAt: Date.now(),
        });
        if (result.ok) {
          await sendEvent(communication, EVENTS.ANSWER_ACCEPTED, {
            pin,
            target: payload.token,
            payload: {
              questionIndex: payload.questionIndex,
              choiceIndices: result.choiceIndices || payload.choiceIndices || [],
              choiceIndex: result.choiceIndices?.[0] ?? payload.choiceIndex,
              responseMs: result.responseMs,
            },
          });
        } else {
          await sendEvent(communication, EVENTS.ANSWER_REJECTED, {
            pin,
            target: payload.token,
            payload: {
              questionIndex: payload.questionIndex,
              reason: result.reason,
              code: result.code,
            },
          });
        }
        break;
      }
      case EVENTS.HEARTBEAT: {
        engine.heartbeat(payload.token);
        break;
      }
      case EVENTS.PLAYER_LEAVE: {
        engine.removePlayer(payload.token, { permanent: engine.game.status === GAME_STATUS.LOBBY });
        break;
      }
      case EVENTS.REQUEST_STATE: {
        if (target && engine.game.players[target]) {
          await sendEvent(communication, EVENTS.STATE, {
            pin,
            target,
            payload: engine.getPublicState(),
          });
        }
        break;
      }
      default:
        break;
    }
  } catch (error) {
    console.error('[host] Message handling failed', message?.type, error);
  }
}

function bindStaticEvents() {
  $('#createGameForm')?.addEventListener('submit', createGame);
  $('#quizOptions')?.addEventListener('change', (event) => {
    if (event.target.name === 'quizId') {
      selectedQuizId = event.target.value;
      updateCreateSummary();
    }
  });
  $('#createGameForm')?.addEventListener('change', (event) => {
    if (['mode', 'scoring'].includes(event.target.name)) updateCreateSummary();
  });
  $('#startGameButton')?.addEventListener('click', startGame);
  $('#lobbyJoinLockToggle')?.addEventListener('change', (event) => challengeJoinLock(event.target.checked));
  $('#copyPinButton')?.addEventListener('click', copyRoomPin);
  $('#gameCopyPinButton')?.addEventListener('click', copyRoomPin);
  $('#copyLinkButton')?.addEventListener('click', copyRoomLink);
  $('#gameQrButton')?.addEventListener('click', openQrModal);
  $('#resultQrButton')?.addEventListener('click', copyRoomPin);
  $('#qrModalCopyButton')?.addEventListener('click', copyRoomLink);
  $('#endGameButton')?.addEventListener('click', endGame);
  $('#newGameButton')?.addEventListener('click', () => {
    hostSession.clear();
    window.location.href = 'host.html';
  });
  $('#hostControlsActions')?.addEventListener('click', (event) => {
    const button = event.target.closest('[data-host-action]');
    if (button) handleHostAction(button.dataset.hostAction);
  });
  document.querySelectorAll('[data-close-modal]').forEach((button) => {
    button.addEventListener('click', () => closeModal(button.dataset.closeModal));
  });
  $('#qrModal')?.addEventListener('click', (event) => {
    if (event.target.id === 'qrModal') closeModal('qrModal');
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#qrModal').hidden) closeModal('qrModal');
  });
}

function startHostLoops() {
  window.setInterval(() => {
    if (!engine) return;
    try {
      engine.tick(Date.now());
      engine.sweepConnections(Date.now());
    } catch (error) {
      console.error('[host] Tick failed', error);
    }
  }, 300);

  window.setInterval(() => {
    if (!engine) return;
    if (Date.now() - lastBroadcastAt >= 1500) void broadcastState();
  }, 1000);
}

async function init() {
  bindStaticEvents();
  showView('loading');

  try {
    communication = await createCommunicationAdapter({ channelName: CHANNEL_NAME });
    communication.subscribe(handleMessage);
  } catch (error) {
    console.error('[host] Communication unavailable', error);
    showToast('ไม่สามารถเปิดช่องทางสื่อสารกับผู้เล่นได้', 'error', 6000);
  }

  await gameRepository.pruneOldGames();
  quizzes = await quizRepository.listQuizzes();

  const requestedPin = readQueryParam('pin');
  if (requestedPin) {
    const game = await gameRepository.getGame(requestedPin);
    if (game && game.quiz?.questions?.length) {
      attachEngine(game, { notify: true });
      startHostLoops();
      return;
    }
    showToast('ไม่พบห้องที่ต้องการกู้คืน กำลังกลับไปหน้าสร้างห้อง', 'warning');
    history.replaceState(null, '', `host.html${EMBEDDED ? '?embed=1' : ''}`);
  }

  renderSetup();
  startHostLoops();
}

let started = false;

function startHost() {
  if (started) return;
  started = true;
  init().catch((error) => {
    console.error('[host] Initialization failed', error);
    const loading = $('#loadingView');
    if (loading) {
      loading.innerHTML = `
        <span style="font-size: 2rem">⚠️</span>
        <strong>เปิดหน้าจอ Host ไม่สำเร็จ</strong>
        <span style="max-width: 420px; text-align: center">${escapeHTML(error?.message || 'เกิดข้อผิดพลาด')}</span>
        <a class="btn btn--secondary" href="index.html">กลับหน้าแรก</a>
      `;
    }
  });
}

if (guardAdminPage()) startHost();
document.addEventListener('admin:unlocked', startHost);
