import {
  createGameRepository,
  createImageStore,
  preferences,
  playerSession,
  uid,
} from './storage.js';
import {
  CHANNEL_NAME,
  EVENTS,
  createCommunicationAdapter,
  sendEvent,
} from './sync.js';
import { GAME_STATUS } from './game-engine.js';
import {
  avatarMarkup,
  createAvatarPicker,
  sanitizeAvatar,
  takePendingAvatar,
} from './avatar.js';
import { normalizeChoiceIndices } from './scoring.js';
import { CountdownTimer, formatClock } from './timer.js';
import {
  $,
  answerLetter,
  confirmDialog,
  escapeHTML,
  formatNumber,
  initGlobalUI,
  isValidPin,
  readQueryParam,
  setButtonBusy,
  showToast,
} from './app.js';

initGlobalUI();

const gameRepository = createGameRepository();
const imageStore = createImageStore();

let communication = null;
let joined = false;
let joining = false;
let leaving = false;
let joinTimeout = null;
let reconnectTimer = null;
let lastStateAt = 0;
let reconnectAnnounced = false;

const local = {
  pin: null,
  token: null,
  name: null,
  avatar: null,
  state: null,
  questionIndex: -1,
  selectedChoices: [],
  pendingChoices: null,
  submitted: false,
  answerError: '',
  locallyExpired: false,
  lastStageKey: '',
  connectionErrorShown: false,
};

const views = {
  join: $('#joinView'),
  waiting: $('#waitingView'),
  game: $('#gameView'),
  result: $('#resultView'),
};

let avatarPicker = null;

const stageTimer = new CountdownTimer({
  interval: 100,
  onTick(remaining, elapsed, duration) {
    const value = document.querySelector('[data-player-timer-value]');
    if (value) value.textContent = String(Math.max(0, Math.ceil(remaining / 1000)));
    const bar = document.querySelector('[data-player-timer-bar]');
    if (bar) bar.style.width = `${Math.max(0, Math.min(100, (remaining / duration) * 100))}%`;
    const timer = document.querySelector('.player-timer');
    if (timer) timer.classList.toggle('is-warning', remaining <= 5000);
    const countdown = document.querySelector('[data-player-countdown]');
    if (countdown) countdown.textContent = String(Math.max(1, Math.ceil(remaining / 1000)));
    document.querySelectorAll('[data-player-phase-countdown]').forEach((element) => {
      element.textContent = formatClock(remaining);
    });
    if (
      remaining <= 0 &&
      local.state?.status === GAME_STATUS.QUESTION &&
      !local.locallyExpired
    ) {
      local.locallyExpired = true;
      document.querySelectorAll('[data-answer-index], [data-submit-answer]').forEach((button) => {
        button.disabled = true;
      });
      const note = document.querySelector('[data-answer-note]');
      if (note && !local.submitted) {
        note.className = 'answer-sent-note answer-sent-note--error';
        note.innerHTML = '<span>⏰</span><span>หมดเวลาตอบแล้ว</span>';
      }
    }
  },
});

function setView(name) {
  for (const [key, element] of Object.entries(views)) {
    if (element) element.hidden = key !== name;
  }
}

function showOverlay({ title, text, actionLabel = '', action = null, spinner = true }) {
  const overlay = $('#playerOverlay');
  overlay.hidden = false;
  $('#playerOverlayTitle').textContent = title;
  $('#playerOverlayText').textContent = text;
  $('#playerOverlaySpinner').hidden = !spinner;
  const button = $('#playerOverlayAction');
  button.hidden = !actionLabel;
  button.textContent = actionLabel;
  button.onclick = action;
  document.body.classList.add('is-locked');
}

function hideOverlay() {
  const overlay = $('#playerOverlay');
  if (!overlay) return;
  overlay.hidden = true;
  document.body.classList.remove('is-locked');
  $('#playerOverlayAction').onclick = null;
}

function setJoinError(message = '') {
  const box = $('#joinError');
  box.textContent = message;
  box.hidden = !message;
}

function setTopbarVisibility(show) {
  $('#playerTopbarPin').hidden = !show;
  $('#leaveButton').hidden = !show;
  if (show && local.pin) $('#playerTopbarPinValue').textContent = local.pin;
}

function resetLocalState() {
  stageTimer.stop();
  local.state = null;
  local.questionIndex = -1;
  local.selectedChoices = [];
  local.pendingChoices = null;
  local.submitted = false;
  local.answerError = '';
  local.locallyExpired = false;
  local.lastStageKey = '';
  local.connectionErrorShown = false;
  lastStateAt = 0;
  reconnectAnnounced = false;
  $('#connectionBanner').hidden = true;
  setTopbarVisibility(false);
}

function showJoinView({ error = '', pin: joinPin = '', name = '' } = {}) {
  joined = false;
  joining = false;
  clearTimeout(joinTimeout);
  joinTimeout = null;
  resetLocalState();
  hideOverlay();
  setView('join');
  setJoinError(error);
  if (joinPin) $('#joinPin').value = joinPin;
  if (name) $('#joinName').value = name;
  $('#joinButton').disabled = false;
  setButtonBusy($('#joinButton'), false);
  history.replaceState(null, '', joinPin ? `player.html?pin=${joinPin}` : 'player.html');
  document.title = 'Join Game — Wahoot By พี่ภูมิ';
  updateRoomPreview(joinPin);
}

function acceptedSession({ pin: roomPin, token, name, avatar }) {
  local.pin = String(roomPin);
  local.token = token;
  local.name = name;
  local.avatar = sanitizeAvatar(avatar) || local.avatar || avatarPicker?.getValue() || null;
  joined = true;
  joining = false;
  clearTimeout(joinTimeout);
  joinTimeout = null;
  playerSession.write({ pin: roomPin, token, name, avatar: local.avatar });
  preferences.setLastName(name);
  history.replaceState(null, '', `player.html?pin=${roomPin}`);
  setTopbarVisibility(true);
  setButtonBusy($('#joinButton'), false);
  setJoinError();
  hideOverlay();
}

function confirmJoinFromState(state) {
  if (joined) return;
  const pin = state.pin;
  const token = local.token;
  if (!pin || !token) return;
  const player = state.players?.find((item) => item.token === token);
  if (!player) return;
  acceptedSession({ pin, token, name: player.name, avatar: player.avatar });
  $('#waitingName').textContent = player.name;
  if (!reconnectAnnounced && local.state === null) {
    reconnectAnnounced = true;
  }
  showToast('เข้าร่วมห้องสำเร็จ!', 'success', 2200);
}

async function joinGame(event) {
  event.preventDefault();
  if (joining || joined) return;
  setJoinError();
  const pinValue = $('#joinPin').value.replace(/\D/g, '').slice(0, 6);
  const name = $('#joinName').value.trim().replace(/\s+/g, ' ');
  if (!isValidPin(pinValue)) {
    setJoinError('กรุณากรอก PIN ให้ครบ 6 หลัก');
    $('#joinPin').focus();
    return;
  }
  if (name.length < 2 || name.length > 24) {
    setJoinError('ชื่อเล่นต้องมีความยาว 2–24 ตัวอักษร');
    $('#joinName').focus();
    return;
  }
  if (!communication) {
    setJoinError('ไม่สามารถเชื่อมต่อช่องทางสื่อสารได้ กรุณารีเฟรชหน้า');
    return;
  }

  try {
    const game = await gameRepository.getGame(pinValue);
    if (!game) {
      setJoinError('ไม่พบห้องหมายเลขนี้ กรุณาตรวจสอบ PIN อีกครั้ง');
      return;
    }
    if (game.status !== GAME_STATUS.LOBBY) {
      setJoinError('เกมนี้เริ่มไปแล้ว ไม่สามารถเข้าร่วมใหม่ได้');
      return;
    }
    if (game.joinLocked) {
      setJoinError('Host ปิดรับผู้เล่นในห้องนี้แล้ว');
      return;
    }
  } catch (error) {
    console.error('[player] Room lookup failed', error);
    setJoinError('ตรวจสอบห้องไม่สำเร็จ กรุณาลองอีกครั้ง');
    return;
  }

  const token = uid('pl');
  const avatar = sanitizeAvatar(avatarPicker?.getValue() ?? local.avatar);
  local.pin = pinValue;
  local.token = token;
  local.name = name;
  local.avatar = avatar;
  joining = true;
  local.state = null;
  local.questionIndex = -1;
  local.lastStageKey = '';
  $('#joinPin').value = pinValue;
  setTopbarVisibility(false);
  const button = $('#joinButton');
  setButtonBusy(button, true, 'กำลังเข้าร่วม…');

  try {
    await sendEvent(communication, EVENTS.JOIN_REQUEST, {
      pin: pinValue,
      payload: { token, name, avatar },
    });
  } catch (error) {
    console.error('[player] Join send failed', error);
    joining = false;
    setButtonBusy(button, false);
    setJoinError('ส่งคำขอเข้าร่วมไม่สำเร็จ กรุณาลองอีกครั้ง');
    return;
  }

  clearTimeout(joinTimeout);
  joinTimeout = window.setTimeout(() => {
    if (joined) return;
    joining = false;
    setButtonBusy(button, false);
    setJoinError('ไม่พบ Host ที่เปิดอยู่ ตรวจสอบว่าเปิดหน้า Host ไว้ในเบราว์เซอร์เดียวกัน');
    local.pin = null;
    local.token = null;
    local.name = null;
  }, 8000);
}

function updateJoinPinPreview() {
  const value = $('#joinPin').value.replace(/\D/g, '').slice(0, 6);
  $('#joinPin').value = value;
  if (isValidPin(value)) updateRoomPreview(value);
  else {
    const preview = $('#roomPreview');
    preview.hidden = true;
  }
}

async function updateRoomPreview(roomPin) {
  if (!isValidPin(roomPin)) return;
  const preview = $('#roomPreview');
  try {
    const game = await gameRepository.getGame(roomPin);
    if (!game) {
      preview.className = 'join-room-preview join-room-preview--error';
      preview.textContent = 'ไม่พบห้องนี้ในเครื่อง';
      preview.hidden = false;
      return;
    }
    if (game.status !== GAME_STATUS.LOBBY) {
      preview.className = 'join-room-preview join-room-preview--error';
      preview.textContent = 'ห้องนี้เริ่มเกมไปแล้ว';
      preview.hidden = false;
      return;
    }
    if (game.joinLocked) {
      preview.className = 'join-room-preview join-room-preview--error';
      preview.textContent = 'ห้องนี้ปิดรับผู้เล่นแล้ว';
      preview.hidden = false;
      return;
    }
    preview.className = 'join-room-preview';
    preview.innerHTML = `✅ พบห้อง <strong>${escapeHTML(game.quiz?.title || 'ชุดคำถาม')}</strong> · ${
      Object.keys(game.players || {}).length
    } ผู้เล่น · พร้อมเข้าร่วม`;
    preview.hidden = false;
  } catch (error) {
    console.error('[player] Preview failed', error);
    preview.hidden = true;
  }
}

function renderWaiting(state) {
  setView('waiting');
  setTopbarVisibility(true);
  document.title = `Waiting Room ${state.pin} — Wahoot By พี่ภูมิ`;
  const own = state.players.find((player) => player.token === local.token);
  if (own) {
    local.name = own.name;
    local.avatar = sanitizeAvatar(own.avatar) || local.avatar;
  }
  $('#waitingName').textContent = local.name || 'ผู้เล่น';
  $('#waitingAvatar').innerHTML = avatarMarkup(local.avatar, local.name, 'avatar--lg');
  $('#waitingPin').textContent = state.pin;
  $('#waitingPlayerCount').textContent = `${state.playerCount} คน`;
  const container = $('#waitingPlayers');
  if (!state.players.length) {
    container.innerHTML = '<span class="muted" style="font-size:.76rem">กำลังรอผู้เล่นคนอื่น…</span>';
  } else {
    container.innerHTML = state.players
      .map(
        (player) => `
          <span class="roster-chip${player.token === local.token ? ' is-me' : ''}">
            ${avatarMarkup(player.avatar, player.name)}
            ${escapeHTML(player.name)}
          </span>
        `,
      )
      .join('');
  }
}

function renderMiniPodium(players) {
  if (!players?.length) return '';
  const order = [players[1], players[0], players[2]].filter(Boolean);
  return order
    .map(
      (player) => `
        <div class="mini-podium__item mini-podium__item--${player.rank}">
          ${avatarMarkup(player.avatar, player.name, 'mini-podium__avatar')}
          <span class="mini-podium__name">${escapeHTML(player.name)}</span>
          <span class="mini-podium__score">${formatNumber(player.score)}</span>
          <span class="mini-podium__block"></span>
        </div>
      `,
    )
    .join('');
}

function playerLeaderboardRow(player) {
  const rankClass = player.rank <= 3 ? ` leaderboard-rank--${player.rank}` : '';
  return `
    <div class="leaderboard-row${player.token === local.token ? ' is-self' : ''}${
      player.connected === false ? ' is-disconnected' : ''
    }">
      <span class="leaderboard-rank${rankClass}">${player.rank}</span>
      ${avatarMarkup(player.avatar, player.name, 'avatar--sm')}
      <div class="leaderboard-player">
        <strong>${escapeHTML(player.name)}${player.token === local.token ? ' · คุณ' : ''}</strong>
        <span>
          <span class="leaderboard-status${player.connected === false ? ' leaderboard-status--offline' : ''}"></span>
          ${player.correctCount || 0} ข้อถูก
        </span>
      </div>
      <span class="leaderboard-score">${formatNumber(player.score)}</span>
    </div>
  `;
}

function questionImageMarkup(state, className) {
  const question = state.question;
  if (!question?.image && !question?.imageId) return '';
  return `
    <div class="${className}" id="playerQuestionMedia">
      <img id="playerQuestionImage" alt="รูปภาพประกอบคำถาม" />
    </div>
  `;
}

function hydratePlayerImage(state) {
  hydrateOptionThumbs(state.question);
  const img = $('#playerQuestionImage');
  if (!img || !state.question) return;
  img.onerror = () => img.closest('.player-question-media')?.classList.add('is-empty');
  if (state.question.imageId) {
    imageStore
      .getURL(state.question.imageId)
      .then((url) => {
        if (url) img.src = url;
        else img.closest('.player-question-media')?.classList.add('is-empty');
      })
      .catch(() => img.closest('.player-question-media')?.classList.add('is-empty'));
  } else if (state.question.image) {
    img.src = state.question.image;
  }
}

function hydrateOptionThumbs(question) {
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

function currentPlayer(state) {
  return state.players?.find((player) => player.token === local.token) || null;
}

function renderQuestionStage(state) {
  const question = state.question;
  if (!question) return '';
  const own = currentPlayer(state);
  if (own?.answeredCurrent) {
    local.submitted = true;
    local.pendingChoices = null;
  }
  const selected = new Set(local.pendingChoices ?? local.selectedChoices);
  const locked =
    local.submitted || local.pendingChoices !== null || local.locallyExpired || !state.answersOpen;
  const options = question.options
    .map((option, index) => {
      const isSelected = selected.has(index);
      const optionImage = question.optionImages?.[index] || '';
      return `
        <button
          class="player-answer tone-${index}${isSelected ? ' is-selected' : ''}"
          type="button"
          data-answer-index="${index}"
          aria-pressed="${isSelected}"
          ${locked ? 'disabled' : ''}
        >
          <span class="player-answer__shape">${answerLetter(index)}</span>
          <span class="player-answer__text">
            ${optionImage ? `<span class="player-answer__thumb" data-option-image-id="${escapeHTML(optionImage)}"></span>` : ''}
            ${escapeHTML(option)}
          </span>
          ${isSelected ? '<span class="player-answer__shape" aria-hidden="true">✓</span>' : ''}
        </button>
      `;
    })
    .join('');

  let note = '';
  if (local.answerError) {
    note = `<div class="answer-sent-note answer-sent-note--error" data-answer-note><span>⚠️</span><span>${escapeHTML(
      local.answerError,
    )}</span></div>`;
  } else if (local.pendingChoices !== null) {
    note = `<div class="answer-sent-note" data-answer-note><span class="spinner"></span><span>กำลังส่งคำตอบ…</span></div>`;
  } else if (local.submitted) {
    note = `<div class="answer-sent-note answer-sent-note--success" data-answer-note><span>✓</span><span>ส่งคำตอบแล้ว — รอเพื่อน ๆ และ Host เปิดเฉลย</span></div>`;
  } else if (local.locallyExpired || !state.answersOpen) {
    note = `<div class="answer-sent-note answer-sent-note--error" data-answer-note><span>⏰</span><span>ปิดรับคำตอบแล้ว</span></div>`;
  } else {
    note = `<div class="answer-sent-note" data-answer-note><span>👆</span><span>เลือกคำตอบที่คิดว่าถูกต้อง แล้วกด “ส่งคำตอบ”</span></div>`;
  }

  const canSubmit = !locked && selected.size > 0;

  return `
    <div class="player-question-card">
      <div class="player-stage-top">
        <span class="question-counter"><strong>${state.currentIndex + 1}</strong> / ${state.totalQuestions}</span>
        <div class="player-timer${local.locallyExpired ? ' is-warning' : ''}">
          <span class="player-timer__icon" data-player-timer-value>${formatClock(
            Math.max(0, (state.questionEndsAt || Date.now()) - Date.now()),
          )}</span>
          <div class="player-timer-bar"><span data-player-timer-bar style="width: 100%"></span></div>
        </div>
      </div>
      ${questionImageMarkup(state, 'player-question-media')}
      <h1>${escapeHTML(question.text)}</h1>
      <p class="player-multi-hint">เลือกคำตอบได้ข้อเดียว</p>
      <div class="player-answer-grid">${options}</div>
      ${
        !local.submitted && local.pendingChoices === null && state.answersOpen
          ? `<div class="player-submit-row">
              <button class="btn btn--primary btn--lg btn--block" type="button" data-submit-answer ${
                canSubmit ? '' : 'disabled'
              }>ส่งคำตอบ</button>
            </div>`
          : ''
      }
      ${note}
    </div>
  `;
}

function renderRevealStage(state) {
  const question = state.question;
  const reveal = state.reveal;
  if (!question || !reveal) return '';
  const own = currentPlayer(state);
  const answer = own?.answer;
  let bannerClass = 'is-missed';
  let icon = '•';
  let title = 'ไม่ได้ตอบข้อนี้';
  let subtitle = 'ไม่เป็นไร เก็บไว้ข้อถัดไป';
  if (answer) {
    if (answer.correct) {
      bannerClass = '';
      icon = '✓';
      title = 'ตอบถูก!';
      subtitle = `ใช้เวลา ${(answer.responseMs / 1000).toFixed(1)} วินาที`;
    } else {
      bannerClass = 'is-wrong';
      icon = '×';
      title = 'ยังไม่ถูกในข้อนี้';
      subtitle = 'ดูคำตอบที่ถูกต้องด้านล่าง';
    }
  }
  const correctSet = new Set(
    reveal.correctIndices ??
      (reveal.correctIndex === null || reveal.correctIndex === undefined
        ? []
        : [reveal.correctIndex]),
  );
  const mineSet = new Set(
    answer?.choiceIndices ??
      (answer?.choiceIndex === null || answer?.choiceIndex === undefined
        ? []
        : [answer.choiceIndex]),
  );
  const options = question.options
    .map((option, index) => {
      const isCorrect = correctSet.has(index);
      const isMine = mineSet.has(index);
      const classes = [
        'player-answer',
        `tone-${index}`,
        isCorrect ? 'is-correct' : 'is-dimmed',
        isMine && !isCorrect ? 'is-wrong' : '',
        isMine ? 'is-selected' : '',
      ]
        .filter(Boolean)
        .join(' ');
      const mark = isCorrect ? '<span class="answer-mark answer-mark--ok">✓</span>' : isMine ? '<span class="answer-mark answer-mark--no">✗</span>' : '';
      const optionImage = question.optionImages?.[index] || '';
      return `
        <button class="${classes}" type="button" disabled>
          <span class="player-answer__shape">${answerLetter(index)}</span>
          <span class="player-answer__text">
            ${optionImage ? `<span class="player-answer__thumb" data-option-image-id="${escapeHTML(optionImage)}"></span>` : ''}
            ${escapeHTML(option)}
          </span>
          <span class="answer-count">${reveal.answerCounts?.[index] || 0}</span>
          ${mark}
        </button>
      `;
    })
    .join('');
  const phaseNote =
    state.mode === 'auto' && state.phaseEndsAt
      ? `<div class="answer-sent-note"><span>🏁</span><span>Leaderboard จะแสดงในอีก <strong data-player-phase-countdown>—</strong></span></div>`
      : `<div class="answer-sent-note"><span>⏳</span><span>รอ Host เปิด Leaderboard หรือข้อถัดไป</span></div>`;

  return `
    <div class="player-question-card">
      <div class="player-stage-top">
        <span class="question-counter"><strong>${state.currentIndex + 1}</strong> / ${state.totalQuestions}</span>
        <span class="badge badge--green">เฉลยแล้ว</span>
      </div>
      <div class="player-reveal-banner ${bannerClass}">
        <div class="player-reveal-banner__icon">${icon}</div>
        <div>
          <strong>${title}</strong>
          <p>${subtitle}</p>
        </div>
        <div class="player-reveal-banner__points">${answer?.points ? `+${formatNumber(answer.points)}` : '0'}<br /><span style="font-size:.62rem;font-weight:500">คะแนน</span></div>
      </div>
      ${questionImageMarkup(state, 'player-question-media')}
      <h1>${escapeHTML(question.text)}</h1>
      <div class="player-answer-grid is-revealed">${options}</div>
      ${
        reveal.explanation
          ? `<div class="reveal-explanation">
              <strong>💡 คำอธิบาย</strong>
              <p>${escapeHTML(reveal.explanation)}</p>
            </div>`
          : ''
      }
      ${phaseNote}
    </div>
  `;
}

function renderCountdownStage(state) {
  return `
    <div class="player-countdown">
      <span class="badge badge--primary">ข้อ ${state.nextQuestionNumber} / ${state.totalQuestions}</span>
      <div class="countdown-big" data-player-countdown>3</div>
      <h2>เตรียมตัวให้พร้อม!</h2>
      <p>คำถามข้อ ${state.nextQuestionNumber} กำลังจะเริ่ม</p>
    </div>
  `;
}

function renderLeaderboardStage(state) {
  const isLast = state.currentIndex + 1 >= state.totalQuestions;
  return `
    <div class="player-leaderboard">
      <div class="player-leaderboard__head">
        <span class="badge badge--primary">LEADERBOARD</span>
        <h1>อันดับหลังข้อ ${state.currentIndex + 1}</h1>
        <p>${
          state.mode === 'auto'
            ? isLast
              ? 'กำลังสรุปผลการแข่งขัน…'
              : `ข้อถัดไปจะเริ่มใน <strong data-player-phase-countdown>—</strong>`
            : 'รอ Host เริ่มข้อถัดไป'
        }</p>
      </div>
      <div class="mini-podium">${renderMiniPodium(state.players)}</div>
      <div class="leaderboard-list">${state.players.map(playerLeaderboardRow).join('')}</div>
    </div>
  `;
}

function stageKey(state) {
  const own = currentPlayer(state);
  const base = [
    state.status,
    state.currentIndex,
    state.answersOpen,
    state.timeUp,
    (state.reveal?.correctIndices || []).join(','),
    state.reveal?.correctIndex ?? '',
    own?.rank,
    own?.score,
    own?.answeredCurrent,
    (own?.answer?.choiceIndices || []).join(','),
    own?.answer?.choiceIndex ?? '',
    local.selectedChoices.join(','),
    local.pendingChoices?.join(',') ?? '',
    local.submitted,
    local.locallyExpired,
    local.answerError,
    state.mode,
    state.phaseEndsAt,
  ];
  if (state.status === GAME_STATUS.LEADERBOARD || state.status === GAME_STATUS.ENDED) {
    base.push(state.players.map((player) => `${player.token}:${player.score}:${player.rank}`).join(','));
  }
  return base.join('|');
}

function updateGameBar(state) {
  const own = currentPlayer(state);
  $('#playerRank').textContent = own?.rank ? `#${own.rank}` : '—';
  $('#playerScore').textContent = formatNumber(own?.score || 0);
  $('#playerGamePhase').textContent = `ข้อ ${Math.max(1, state.currentIndex + 1)} / ${state.totalQuestions}`;
  const progress = state.totalQuestions
    ? Math.min(100, ((state.currentIndex + 1) / state.totalQuestions) * 100)
    : 0;
  $('#playerProgressBar').style.width = `${progress}%`;
  $('#playerConnectionStatus').textContent = 'เชื่อมต่อ';
}

function syncStageTimer(state) {
  let deadline = null;
  let duration = 0;
  if (state.status === GAME_STATUS.QUESTION) {
    deadline = state.questionEndsAt;
    duration = (state.question?.timeLimit || 0) * 1000;
  } else if (state.status === GAME_STATUS.COUNTDOWN) {
    deadline = state.phaseEndsAt;
    duration = Math.max(1, (state.phaseEndsAt || 0) - (state.phaseStartedAt || 0));
  } else if (state.mode === 'auto' && [GAME_STATUS.REVEAL, GAME_STATUS.LEADERBOARD].includes(state.status)) {
    deadline = state.phaseEndsAt;
    duration = Math.max(1, (state.phaseEndsAt || 0) - (state.phaseStartedAt || 0));
  }
  if (!deadline) {
    stageTimer.stop();
    return;
  }
  if (stageTimer.endsAt === deadline) {
    stageTimer.tick();
    return;
  }
  stageTimer.start(deadline, { startedAt: state.phaseStartedAt || Date.now(), duration });
}

function renderGame(state) {
  setView('game');
  setTopbarVisibility(true);
  updateGameBar(state);
  const stage = $('#playerStage');
  const key = stageKey(state);
  if (key !== local.lastStageKey) {
    local.lastStageKey = key;
    if (state.status === GAME_STATUS.COUNTDOWN) {
      stage.innerHTML = renderCountdownStage(state);
    } else if (state.status === GAME_STATUS.QUESTION) {
      stage.innerHTML = renderQuestionStage(state);
      hydratePlayerImage(state);
    } else if (state.status === GAME_STATUS.REVEAL) {
      stage.innerHTML = renderRevealStage(state);
      hydratePlayerImage(state);
    } else if (state.status === GAME_STATUS.LEADERBOARD) {
      stage.innerHTML = renderLeaderboardStage(state);
    }
  }
  syncStageTimer(state);
  document.title = `ข้อ ${Math.max(1, state.currentIndex + 1)} — Wahoot By พี่ภูมิ`;
}

function renderResult(state) {
  setView('result');
  setTopbarVisibility(true);
  stageTimer.stop();
  local.lastStageKey = '';
  const own = currentPlayer(state);
  if (own) local.avatar = sanitizeAvatar(own.avatar) || local.avatar;
  const rank = own?.rank || '—';
  const total = state.totalQuestions || 0;
  const correct = own?.correctCount || 0;
  const accuracy = total ? Math.round((correct / total) * 100) : 0;
  $('#playerResultRank').textContent = String(rank);
  $('#playerResultAvatar').innerHTML = avatarMarkup(
    local.avatar,
    own?.name || local.name,
    'avatar--lg',
  );
  $('#playerResultName').textContent = own?.name || local.name || 'ผู้เล่น';
  $('#playerResultScore').textContent = formatNumber(own?.score || 0);
  $('#playerResultCorrect').textContent = String(correct);
  $('#playerResultTotal').textContent = String(total);
  $('#playerResultAccuracy').textContent = `${accuracy}%`;
  $('#playerResultPodium').innerHTML = renderMiniPodium(state.players || []);
  $('#playerFinalList').innerHTML = (state.players || []).map(playerLeaderboardRow).join('') ||
    '<div class="leaderboard-empty">ไม่มีข้อมูลผู้เล่น</div>';
  document.title = 'ผลการแข่งขัน — Wahoot By พี่ภูมิ';
}

function renderState(state) {
  if (!joined) {
    confirmJoinFromState(state);
    if (!joined) return;
  }
  const own = state.players?.find((player) => player.token === local.token);
  if (!own) {
    // The room no longer knows this tab (for example, storage was cleared).
    playerSession.clear();
    showJoinView({ error: 'ไม่พบข้อมูลผู้เล่นในห้องนี้ กรุณาเข้าร่วมใหม่' });
    return;
  }
  local.state = state;
  local.name = own.name;
  lastStateAt = Date.now();
  $('#connectionBanner').hidden = true;

  if (state.currentIndex !== local.questionIndex) {
    local.questionIndex = state.currentIndex;
    local.selectedChoices = [];
    local.pendingChoices = null;
    local.submitted = false;
    local.answerError = '';
    local.locallyExpired = false;
    local.lastStageKey = '';
  }
  if (state.status === GAME_STATUS.QUESTION && own.answeredCurrent) {
    local.submitted = true;
    local.pendingChoices = null;
  }

  if (state.status === GAME_STATUS.LOBBY) {
    if (local.state && !reconnectAnnounced) {
      reconnectAnnounced = true;
    }
    renderWaiting(state);
  } else if (state.status === GAME_STATUS.ENDED) {
    renderResult(state);
  } else {
    renderGame(state);
  }
}

function toggleAnswerChoice(index) {
  const state = local.state;
  if (!state || state.status !== GAME_STATUS.QUESTION || !state.answersOpen) return;
  if (local.submitted || local.pendingChoices !== null || local.locallyExpired) return;
  const already = local.selectedChoices.length === 1 && local.selectedChoices[0] === index;
  local.selectedChoices = already ? [] : [index];
  local.answerError = '';
  local.lastStageKey = '';
  renderGame(state);
}

async function submitAnswer(choiceIndices) {
  const state = local.state;
  if (!state || state.status !== GAME_STATUS.QUESTION || !state.answersOpen) return;
  if (local.submitted || local.pendingChoices !== null || local.locallyExpired) return;
  const selection = normalizeChoiceIndices(choiceIndices);
  if (!selection.length) return;
  if (!communication) {
    showToast('ไม่สามารถส่งคำตอบได้: การเชื่อมต่อขาดหาย', 'error');
    return;
  }
  local.answerError = '';
  local.pendingChoices = selection;
  local.selectedChoices = selection;
  local.lastStageKey = '';
  renderGame(state);
  try {
    await sendEvent(communication, EVENTS.PLAYER_ANSWER, {
      pin: local.pin,
      payload: {
        token: local.token,
        choiceIndices: selection,
        questionIndex: state.currentIndex,
      },
    });
  } catch (error) {
    console.error('[player] Answer send failed', error);
    local.pendingChoices = null;
    local.answerError = 'ส่งคำตอบไม่สำเร็จ กรุณาลองอีกครั้ง';
    local.lastStageKey = '';
    if (local.state) renderGame(local.state);
  }
}

function markAnswerRejected(payload) {
  if (payload.questionIndex !== undefined && payload.questionIndex !== local.questionIndex) return;
  local.pendingChoices = null;
  local.submitted = false;
  local.selectedChoices = [];
  local.answerError = payload.reason || 'ส่งคำตอบไม่สำเร็จ';
  if (['CLOSED', 'TOO_LATE', 'NOT_QUESTION', 'WRONG_QUESTION'].includes(payload.code)) {
    local.locallyExpired = true;
  }
  local.lastStageKey = '';
  if (local.state) renderGame(local.state);
}

function markAnswerAccepted(payload) {
  if (payload.questionIndex !== undefined && payload.questionIndex !== local.questionIndex) return;
  local.pendingChoices = null;
  local.submitted = true;
  local.selectedChoices = normalizeChoiceIndices(
    payload.choiceIndices ?? [payload.choiceIndex],
  );
  local.answerError = '';
  local.lastStageKey = '';
  if (local.state) renderGame(local.state);
}

function startRejoinFlow(session) {
  local.pin = String(session.pin);
  local.token = session.token;
  local.name = session.name;
  local.avatar = sanitizeAvatar(session.avatar) || local.avatar;
  joined = false;
  joining = false;
  local.state = null;
  local.questionIndex = -1;
  local.lastStageKey = '';
  setTopbarVisibility(true);
  setView('join');
  showOverlay({
    title: 'กำลังพาคุณกลับเข้าห้อง',
    text: `พบเซสชันเดิมของ ${session.name} กำลังเชื่อมต่อกับ Host…`,
  });
  sendRejoin();
}

async function sendRejoin() {
  if (!communication || !local.pin || !local.token) return;
  reconnectAnnounced = false;
  try {
    await sendEvent(communication, EVENTS.REJOIN, {
      pin: local.pin,
      target: local.token,
      payload: { token: local.token, name: local.name },
    });
  } catch (error) {
    console.error('[player] Rejoin failed', error);
  }
  clearTimeout(reconnectTimer);
  reconnectTimer = window.setTimeout(() => {
    if (joined) return;
    showOverlay({
      title: 'ยังไม่พบ Host',
      text: 'ตรวจสอบว่าแท็บ Host ยังเปิดอยู่ แล้วลองอีกครั้ง หรือกลับไปเข้าร่วมใหม่',
      actionLabel: 'ลองเชื่อมต่ออีกครั้ง',
      action: () => {
        showOverlay({
          title: 'กำลังพาคุณกลับเข้าห้อง',
          text: `กำลังเชื่อมต่อกับห้อง ${local.pin}…`,
        });
        sendRejoin();
      },
    });
  }, 7000);
}

async function leaveGame({ ask = true } = {}) {
  if (!joined) {
    showJoinView();
    return;
  }
  if (ask) {
    const ok = await confirmDialog({
      title: 'ออกจากห้องนี้?',
      message:
        local.state?.status === GAME_STATUS.ENDED
          ? 'คุณจะกลับไปหน้าเข้าร่วมห้อง'
          : 'คะแนนที่สะสมไว้จะยังอยู่กับ Host แต่คุณจะไม่เห็นคำถามข้อถัดไป',
      confirmText: 'ออกจากห้อง',
      cancelText: 'เล่นต่อ',
      danger: true,
    });
    if (!ok) return;
  }
  leaving = true;
  try {
    if (communication && local.pin && local.token) {
      await sendEvent(communication, EVENTS.PLAYER_LEAVE, {
        pin: local.pin,
        payload: { token: local.token },
      });
    }
  } catch (error) {
    console.error('[player] Leave failed', error);
  }
  playerSession.clear();
  const oldPin = local.pin;
  local.pin = null;
  local.token = null;
  local.name = null;
  leaving = false;
  showJoinView({ pin: '', name: preferences.getLastName() });
  if (oldPin) showToast('ออกจากห้องแล้ว', 'info');
}

function handleMessage(message) {
  if (!message || message.protocol !== 1) return;
  if (leaving) return;
  if (!local.pin || String(message.pin) !== String(local.pin)) return;
  if (message.target && message.target !== local.token) return;

  switch (message.type) {
    case EVENTS.STATE: {
      const state = message.payload;
      if (!state) return;
      const hasPlayer = state.players?.some((player) => player.token === local.token);
      if (!hasPlayer && !joined) return;
      if (!hasPlayer && joined) {
        playerSession.clear();
        showJoinView({ error: 'คุณหลุดออกจากห้องนี้แล้ว กรุณาเข้าร่วมใหม่' });
        return;
      }
      if (!joined) {
        const me = state.players.find((player) => player.token === local.token);
        local.name = me?.name || local.name;
        local.avatar = sanitizeAvatar(me?.avatar) || local.avatar;
        acceptedSession({ pin: state.pin, token: local.token, name: local.name, avatar: local.avatar });
      }
      renderState(state);
      break;
    }
    case EVENTS.JOIN_ACCEPTED: {
      const player = message.payload?.player;
      if (!player || player.token !== local.token) return;
      if (!joined) {
        acceptedSession({
          pin: local.pin,
          token: local.token,
          name: player.name,
          avatar: player.avatar,
        });
        $('#waitingName').textContent = player.name;
        setView('waiting');
        $('#playerTopbarPinValue').textContent = local.pin;
        showToast('เข้าร่วมห้องสำเร็จ!', 'success', 2200);
      }
      // Ask for a fresh snapshot in case the broadcast arrived first.
      if (communication) {
        void sendEvent(communication, EVENTS.REQUEST_STATE, {
          pin: local.pin,
          target: local.token,
          payload: { token: local.token },
        });
      }
      break;
    }
    case EVENTS.JOIN_REJECTED: {
      const reason = message.payload?.reason || 'ไม่สามารถเข้าร่วมห้องได้';
      const wasJoined = joined;
      joined = false;
      joining = false;
      clearTimeout(joinTimeout);
      setButtonBusy($('#joinButton'), false);
      hideOverlay();
      playerSession.clear();
      if (wasJoined || local.token) {
        showJoinView({ error: reason });
      } else {
        setView('join');
        setJoinError(reason);
      }
      break;
    }
    case EVENTS.ANSWER_ACCEPTED:
      markAnswerAccepted(message.payload || {});
      break;
    case EVENTS.ANSWER_REJECTED:
      markAnswerRejected(message.payload || {});
      break;
    default:
      break;
  }
}

function heartbeat() {
  if (!joined || !communication || !local.pin || !local.token) return;
  sendEvent(communication, EVENTS.HEARTBEAT, {
    pin: local.pin,
    payload: { token: local.token },
  }).catch((error) => console.error('[player] Heartbeat failed', error));
}

function checkConnection() {
  if (!joined || !local.pin) {
    $('#connectionBanner').hidden = true;
    return;
  }
  if (!lastStateAt) return;
  const silentFor = Date.now() - lastStateAt;
  const banner = $('#connectionBanner');
  if (silentFor > 18000) {
    banner.hidden = false;
    banner.className = 'connection-banner connection-banner--error';
    banner.textContent = 'การเชื่อมต่อกับ Host ขาดหาย — กรุณารอหรือให้ Host เปิดหน้าเดิมอีกครั้ง';
    $('#playerConnectionStatus').textContent = 'ขาดการเชื่อมต่อ';
  } else if (silentFor > 8000) {
    banner.hidden = false;
    banner.className = 'connection-banner';
    banner.textContent = 'กำลังรอข้อมูลจาก Host…';
    $('#playerConnectionStatus').textContent = 'กำลังเชื่อมต่อ';
  } else {
    banner.hidden = true;
    $('#playerConnectionStatus').textContent = 'เชื่อมต่อ';
  }
}

function bindEvents() {
  $('#joinForm')?.addEventListener('submit', joinGame);
  $('#joinPin')?.addEventListener('input', updateJoinPinPreview);
  $('#leaveButton')?.addEventListener('click', () => leaveGame({ ask: true }));
  $('#playAgainButton')?.addEventListener('click', () => {
    playerSession.clear();
    showJoinView({ name: preferences.getLastName() });
  });
  $('#playerStage')?.addEventListener('click', (event) => {
    if (event.target.closest('[data-submit-answer]')) {
      void submitAnswer(local.selectedChoices);
      return;
    }
    const button = event.target.closest('[data-answer-index]');
    if (!button || button.disabled) return;
    toggleAnswerChoice(Number(button.dataset.answerIndex));
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && joined) {
      heartbeat();
      if (communication) {
        void sendEvent(communication, EVENTS.REQUEST_STATE, {
          pin: local.pin,
          target: local.token,
          payload: { token: local.token },
        });
      }
    }
  });
  window.addEventListener('beforeunload', () => {
    // Do not send PLAYER_LEAVE here: a refresh should keep the player's slot.
    // Host presence tracking marks truly closed tabs offline after a timeout.
  });
}

async function init() {
  bindEvents();
  setView('join');
  setTopbarVisibility(false);

  try {
    communication = await createCommunicationAdapter({ channelName: CHANNEL_NAME });
    communication.subscribe(handleMessage);
  } catch (error) {
    console.error('[player] Communication unavailable', error);
    showToast('ไม่สามารถเปิดช่องทางสื่อสารได้ กรุณารีเฟรชหน้า', 'error', 6000);
    $('#joinButton').disabled = true;
    setJoinError('เบราว์เซอร์ไม่สามารถเปิดช่องทาง Local Multiplayer ได้');
  }

  const queryPin = readQueryParam('pin');
  const queryName = readQueryParam('name');
  const session = playerSession.read();
  const preferredName = (queryName || preferences.getLastName() || '').trim().slice(0, 24);

  const pendingAvatar = takePendingAvatar();
  avatarPicker = createAvatarPicker($('#joinAvatarPicker'), {
    initial: pendingAvatar || sanitizeAvatar(session?.avatar),
    name: preferredName,
    onChange: (avatar) => {
      local.avatar = sanitizeAvatar(avatar);
    },
  });
  local.avatar = avatarPicker?.getValue() || null;

  if (queryPin) $('#joinPin').value = queryPin.replace(/\D/g, '').slice(0, 6);
  else if (session?.pin) $('#joinPin').value = session.pin;
  if (preferredName) $('#joinName').value = preferredName;

  if (queryPin && isValidPin(queryPin)) updateRoomPreview(queryPin);

  if (session?.pin && session?.token && session?.name) {
    if (queryPin && String(queryPin) !== String(session.pin)) {
      // A different room was explicitly requested from the entry page.
      playerSession.clear();
      showJoinView({ pin: queryPin, name: preferredName });
    } else {
      try {
        const game = await gameRepository.getGame(session.pin);
        if (!game || !game.players?.[session.token]) {
          playerSession.clear();
          showJoinView({
            pin: session.pin,
            name: preferredName,
            error: 'ไม่พบข้อมูลห้องเดิม กรุณาเข้าร่วมอีกครั้ง',
          });
        } else {
          $('#joinPin').value = session.pin;
          $('#joinName').value = session.name;
          startRejoinFlow(session);
        }
      } catch (error) {
        console.error('[player] Session lookup failed', error);
        startRejoinFlow(session);
      }
    }
  } else {
    showJoinView({ pin: queryPin || '', name: preferredName });
  }

  window.setInterval(heartbeat, 3000);
  window.setInterval(checkConnection, 2000);

  // The entry page passes ?pin=&name= for a one-step join.
  const autoName = (queryName || '').trim();
  const autoPin = String(queryPin || '').replace(/\D/g, '').slice(0, 6);
  if (
    !playerSession.read() &&
    isValidPin(autoPin) &&
    autoName.length >= 2 &&
    autoName.length <= 24
  ) {
    $('#joinPin').value = autoPin;
    $('#joinName').value = autoName;
    $('#joinForm')?.requestSubmit();
  }
}

init().catch((error) => {
  console.error('[player] Initialization failed', error);
  hideOverlay();
  showJoinView({ error: error?.message || 'เปิดหน้าผู้เล่นไม่สำเร็จ กรุณารีเฟรชหน้า' });
});
