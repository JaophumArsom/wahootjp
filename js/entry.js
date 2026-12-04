import { createGameRepository, preferences } from './storage.js';
import {
  $,
  escapeHTML,
  isValidPin,
  readQueryParam,
  setButtonBusy,
} from './app.js';
import { createAvatarPicker, stashPendingAvatar, takePendingAvatar } from './avatar.js';

const gameRepository = createGameRepository();

const form = $('#entryForm');
const pinInput = $('#entryPin');
const nameInput = $('#entryName');
const button = $('#entryJoinButton');
const errorBox = $('#entryError');
const roomPreview = $('#entryRoomPreview');

let previewToken = 0;
let avatarPicker = null;

/** Decorative game-tile mosaic for the Roblox-style entry canvas. */
function renderMosaic() {
  const mosaic = $('#entryMosaic');
  if (!mosaic) return;
  // Duotone game-thumbnail palette: playful like a quiz demo, still crisp.
  const palette = [
    [222, 264],
    [268, 318],
    [344, 14],
    [20, 44],
    [158, 188],
    [194, 226],
    [44, 22],
    [300, 252],
  ];
  const turns = [-3.5, 2.5, -1.5, 4, 0, -2.5, 3, -4];
  const fragment = document.createDocumentFragment();
  const columns = window.matchMedia('(max-width: 760px)').matches ? 16 : 24;

  for (let index = 0; index < columns; index += 1) {
    const [hue, hue2] = palette[index % palette.length];
    const tile = document.createElement('span');
    tile.className = `entry-mosaic__tile entry-mosaic__tile--${index % 4}`;
    tile.style.setProperty('--tile-hue', String(hue));
    tile.style.setProperty('--tile-hue2', String(hue2));
    tile.style.setProperty('--tile-turn', `${turns[index % turns.length]}deg`);
    tile.style.setProperty('--tile-delay', `${(index % 12) * 45}ms`);
    fragment.append(tile);
  }

  mosaic.replaceChildren(fragment);
}

function setError(message = '') {
  errorBox.textContent = message;
  errorBox.hidden = !message;
}

function cleanPin() {
  return pinInput.value.replace(/\D/g, '').slice(0, 6);
}

function cleanName() {
  return nameInput.value.trim().replace(/\s+/g, ' ');
}

function showRoomPreview(state) {
  if (!state) {
    roomPreview.hidden = true;
    return;
  }
  roomPreview.hidden = false;
  roomPreview.className = `entry-room entry-room--${state.kind}`;
  roomPreview.innerHTML = state.html;
}

async function updateRoomPreview() {
  const pin = cleanPin();
  if (!isValidPin(pin)) {
    showRoomPreview(null);
    return;
  }
  const token = ++previewToken;
  try {
    const game = await gameRepository.getGame(pin);
    if (token !== previewToken) return;
    if (!game) {
      showRoomPreview({
        kind: 'error',
        html: 'ไม่พบห้องนี้ในเครื่อง — ตรวจสอบรหัสอีกครั้ง',
      });
      return;
    }
    const count = Object.keys(game.players || {}).length;
    showRoomPreview({
      kind: 'ok',
      html: `✅ พบห้อง <strong>${escapeHTML(game.quiz?.title || 'ชุดคำถาม')}</strong> · ${count} ผู้เล่น`,
    });
  } catch (error) {
    console.error('[entry] Room preview failed', error);
    showRoomPreview(null);
  }
}

form?.addEventListener('submit', (event) => {
  event.preventDefault();
  setError();

  const pin = cleanPin();
  const name = cleanName();
  pinInput.value = pin;

  if (!isValidPin(pin)) {
    setError('กรุณากรอกรหัสห้องให้ครบ 6 หลัก');
    pinInput.focus();
    return;
  }
  if (name.length < 2 || name.length > 24) {
    setError('ชื่อเล่นต้องมีความยาว 2–24 ตัวอักษร');
    nameInput.focus();
    return;
  }

  preferences.setLastName(name);
  stashPendingAvatar(avatarPicker?.getValue());
  setButtonBusy(button, true, 'กำลังเข้าสู่ห้อง…');
  const params = new URLSearchParams({ pin, name });
  window.location.href = `player.html?${params.toString()}`;
});

pinInput?.addEventListener('input', () => {
  pinInput.value = cleanPin();
  if (pinInput.value.length === 6) void updateRoomPreview();
  else showRoomPreview(null);
});

pinInput?.addEventListener('blur', () => {
  void updateRoomPreview();
});

nameInput?.addEventListener('input', () => setError());

async function init() {
  renderMosaic();

  const queryPin = readQueryParam('pin') || readQueryParam('room');
  const queryName = readQueryParam('name');

  if (queryPin) pinInput.value = queryPin.replace(/\D/g, '').slice(0, 6);
  nameInput.value = queryName || preferences.getLastName();

  avatarPicker = createAvatarPicker($('#entryAvatarPicker'), {
    initial: takePendingAvatar(),
    name: nameInput.value,
  });

  if (pinInput.value) void updateRoomPreview();
  if (pinInput.value.length === 6 && nameInput.value) button.focus();
  else if (pinInput.value.length === 6) nameInput.focus();
}

init().catch((error) => {
  console.error('[entry] Initialization failed', error);
});
