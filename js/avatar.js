/**
 * Player avatar (logo) helpers.
 *
 * Avatars are intentionally tiny: either a single emoji or a 128×128 image
 * compressed to a data URL. Keeping them small means they can travel with the
 * player record through BroadcastChannel and LocalStorage without eating the
 * storage quota.
 */

import { escapeAttr, escapeHTML, getInitials } from './app.js';

export const AVATAR_EMOJIS = [
  '🦊',
  '🐱',
  '🐶',
  '🐼',
  '🐸',
  '🐵',
  '🦁',
  '🐯',
  '🐨',
  '🐷',
  '🐙',
  '🦄',
  '🐝',
  '🦋',
  '🐳',
  '🚀',
  '⚡',
  '🔥',
  '🌟',
  '🎮',
  '🎯',
  '🍀',
];

export const PENDING_AVATAR_KEY = 'qb_pending_avatar_v1';

const MAX_IMAGE_DATA_LENGTH = 220 * 1024;
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const AVATAR_PIXELS = 128;
const IMAGE_PATTERN = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i;

/** Keep only avatars we understand, and drop anything oversized or unsafe. */
export function sanitizeAvatar(avatar) {
  if (!avatar || typeof avatar !== 'object') return null;
  if (avatar.type === 'emoji') {
    const value = String(avatar.value ?? '').trim().slice(0, 16);
    return value ? { type: 'emoji', value } : null;
  }
  if (avatar.type === 'image') {
    const value = String(avatar.value ?? '');
    if (!IMAGE_PATTERN.test(value) || value.length > MAX_IMAGE_DATA_LENGTH) return null;
    return { type: 'image', value };
  }
  return null;
}

/** Render a player's avatar (or their initials when they have none). */
export function avatarMarkup(avatar, name = '', extraClass = '') {
  const safe = sanitizeAvatar(avatar);
  const classes = ['avatar', extraClass].filter(Boolean).join(' ');
  if (safe?.type === 'emoji') {
    return `<span class="${classes} avatar--emoji" aria-hidden="true">${escapeHTML(safe.value)}</span>`;
  }
  if (safe?.type === 'image') {
    return `<span class="${classes} avatar--image"><img src="${escapeAttr(safe.value)}" alt="" loading="lazy" /></span>`;
  }
  return `<span class="${classes}" aria-hidden="true">${escapeHTML(getInitials(name))}</span>`;
}

export function stashPendingAvatar(avatar) {
  try {
    const safe = sanitizeAvatar(avatar);
    if (safe) sessionStorage.setItem(PENDING_AVATAR_KEY, JSON.stringify(safe));
    else sessionStorage.removeItem(PENDING_AVATAR_KEY);
  } catch {
    /* Session storage may be unavailable in private modes. */
  }
}

export function takePendingAvatar() {
  try {
    const raw = sessionStorage.getItem(PENDING_AVATAR_KEY);
    sessionStorage.removeItem(PENDING_AVATAR_KEY);
    return raw ? sanitizeAvatar(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('อ่านไฟล์รูปภาพไม่สำเร็จ'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('ไม่สามารถอ่านรูปภาพนี้ได้'));
    image.src = src;
  });
}

async function fileToAvatar(file) {
  if (!file) return null;
  if (!file.type.startsWith('image/')) {
    throw new Error('กรุณาเลือกไฟล์รูปภาพ');
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('ไฟล์รูปใหญ่เกิน 8MB กรุณาเลือกรูปที่เล็กลง');
  }
  const source = await readFileAsDataURL(file);
  const image = await loadImage(source);
  const canvas = document.createElement('canvas');
  canvas.width = AVATAR_PIXELS;
  canvas.height = AVATAR_PIXELS;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('เบราว์เซอร์นี้ไม่รองรับการย่อรูป');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, AVATAR_PIXELS, AVATAR_PIXELS);
  const scale = Math.max(AVATAR_PIXELS / image.width, AVATAR_PIXELS / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  context.drawImage(
    image,
    (AVATAR_PIXELS - width) / 2,
    (AVATAR_PIXELS - height) / 2,
    width,
    height,
  );
  const webp = canvas.toDataURL('image/webp', 0.82);
  const value = webp.startsWith('data:image/webp')
    ? webp
    : canvas.toDataURL('image/jpeg', 0.85);
  return sanitizeAvatar({ type: 'image', value });
}

/**
 * Build the avatar picker inside `mount`.
 * Returns `{ getValue, setValue, clear }`.
 */
export function createAvatarPicker(mount, { initial = null, name = '', onChange = () => {} } = {}) {
  if (!mount) return null;
  let avatar = sanitizeAvatar(initial);

  const emojiButtons = AVATAR_EMOJIS.map(
    (emoji) =>
      `<button class="avatar-choice" type="button" data-avatar-emoji="${escapeAttr(
        emoji,
      )}" aria-pressed="false" aria-label="ใช้ ${escapeAttr(emoji)} เป็นโลโก้">${emoji}</button>`,
  ).join('');

  mount.innerHTML = `
    <div class="avatar-picker">
      <div class="avatar-picker__top">
        <span class="avatar-picker__frame" data-avatar-preview></span>
        <div class="avatar-picker__meta">
          <strong>โลโก้ของคุณ</strong>
          <span>เลือกอีโมจิ หรืออัปโหลดรูปก็ได้</span>
        </div>
      </div>
      <div class="avatar-picker__emojis" role="group" aria-label="เลือกอีโมจิเป็นโลโก้">
        ${emojiButtons}
      </div>
      <div class="avatar-picker__actions">
        <label class="btn btn--ghost btn--sm avatar-picker__upload">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
          อัปโหลดรูป
          <input type="file" accept="image/*" data-avatar-file hidden />
        </label>
        <button class="btn btn--ghost btn--sm" type="button" data-avatar-clear>ใช้ชื่อย่อ</button>
      </div>
      <div class="avatar-picker__error" data-avatar-error role="alert" hidden></div>
    </div>
  `;

  const preview = mount.querySelector('[data-avatar-preview]');
  const fileInput = mount.querySelector('[data-avatar-file]');
  const errorBox = mount.querySelector('[data-avatar-error]');

  const setError = (message = '') => {
    if (!errorBox) return;
    errorBox.textContent = message;
    errorBox.hidden = !message;
  };

  const render = () => {
    if (preview) {
      preview.innerHTML = avatarMarkup(avatar, name, 'avatar--lg');
    }
    mount.querySelectorAll('[data-avatar-emoji]').forEach((button) => {
      const selected = avatar?.type === 'emoji' && avatar.value === button.dataset.avatarEmoji;
      button.classList.toggle('is-selected', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    mount.querySelector('[data-avatar-clear]')?.classList.toggle('is-active', !avatar);
  };

  const setValue = (next) => {
    avatar = sanitizeAvatar(next);
    setError();
    render();
    try {
      onChange(avatar);
    } catch (error) {
      console.error('[avatar] onChange failed', error);
    }
  };

  mount.addEventListener('click', (event) => {
    const emojiButton = event.target.closest('[data-avatar-emoji]');
    if (emojiButton) {
      const value = emojiButton.dataset.avatarEmoji;
      setValue(avatar?.type === 'emoji' && avatar.value === value ? null : { type: 'emoji', value });
      return;
    }
    if (event.target.closest('[data-avatar-clear]')) setValue(null);
  });

  fileInput?.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    setError();
    try {
      const next = await fileToAvatar(file);
      if (next) setValue(next);
      else setError('รูปภาพนี้เล็กหรือใหญ่เกินไป กรุณาเลือกไฟล์อื่น');
    } catch (error) {
      setError(error?.message || 'อัปโหลดรูปไม่สำเร็จ');
    }
  });

  render();

  return {
    getValue: () => avatar,
    setValue,
    clear: () => setValue(null),
  };
}
