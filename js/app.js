/**
 * Shared UI helpers — no game logic, no persistence.
 */

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

export function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function escapeAttr(value) {
  return escapeHTML(value).replace(/`/g, '&#096;');
}

export function formatNumber(value) {
  return new Intl.NumberFormat('th-TH').format(Number(value) || 0);
}

export function formatDateTH(timestamp, options = {}) {
  if (!timestamp) return '—';
  return new Intl.DateTimeFormat('th-TH', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...options,
  }).format(new Date(timestamp));
}

export function relativeTimeTH(timestamp) {
  if (!timestamp) return '—';
  const diff = Date.now() - Number(timestamp);
  const minute = 60000;
  const hour = minute * 60;
  const day = hour * 24;
  if (diff < minute) return 'เมื่อสักครู่';
  if (diff < hour) return `${Math.floor(diff / minute)} นาทีที่แล้ว`;
  if (diff < day) return `${Math.floor(diff / hour)} ชั่วโมงที่แล้ว`;
  if (diff < day * 7) return `${Math.floor(diff / day)} วันที่แล้ว`;
  return formatDateTH(timestamp);
}

export function getInitials(name) {
  const clean = String(name || '?').trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/);
  if (parts.length > 1) return (parts[0][0] + parts[1][0]).toUpperCase();
  return [...clean].slice(0, 2).join('').toUpperCase();
}

export function isValidPin(pin) {
  return /^\d{6}$/.test(String(pin || '').trim());
}

export function readQueryParam(name) {
  return new URLSearchParams(window.location.search).get(name);
}

export function answerLetter(index) {
  return ['A', 'B', 'C', 'D'][index] || String(index + 1);
}

/* -------------------------------------------------------------------------- */
/* Admin PIN gate                                                             */
/* -------------------------------------------------------------------------- */

export const ADMIN_PIN = '11223344';
const ADMIN_UNLOCK_KEY = 'qb_admin_unlocked_v1';

export function isAdminUnlocked() {
  try {
    return sessionStorage.getItem(ADMIN_UNLOCK_KEY) === '1';
  } catch {
    return false;
  }
}

export function lockAdmin() {
  try {
    sessionStorage.removeItem(ADMIN_UNLOCK_KEY);
  } catch {
    /* Storage may be unavailable in private modes. */
  }
}

/**
 * Protect admin.html / editor.html / host.html with a local PIN screen.
 * Returns true when the page may initialise immediately.
 * The unlock is kept in sessionStorage, so a refresh stays unlocked but a
 * brand-new tab asks for the PIN again.
 */
export function guardAdminPage() {
  const lock = $('#adminLock');
  const form = $('#adminLockForm');
  const input = $('#adminPinInput');
  const error = $('#adminLockError');
  if (!lock || !form) return true;

  const setError = (message = '') => {
    if (!error) return;
    error.textContent = message;
    error.hidden = !message;
  };

  if (isAdminUnlocked()) {
    document.body.classList.remove('admin-locked');
    lock.hidden = true;
    return true;
  }

  document.body.classList.add('admin-locked');
  lock.hidden = false;
  input?.focus();

  input?.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '').slice(0, 8);
    setError();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const pin = (input?.value || '').trim();
    if (pin !== ADMIN_PIN) {
      setError('PIN ไม่ถูกต้อง กรุณาลองอีกครั้ง');
      input?.select();
      return;
    }
    try {
      sessionStorage.setItem(ADMIN_UNLOCK_KEY, '1');
    } catch {
      /* The current page can still unlock for this load. */
    }
    setError();
    document.body.classList.remove('admin-locked');
    lock.hidden = true;
    document.dispatchEvent(new CustomEvent('admin:unlocked'));
  });

  return false;
}

export class ToastManager {
  constructor() {
    this.container = null;
  }

  ensureContainer() {
    if (this.container?.isConnected) return this.container;
    this.container = document.createElement('div');
    this.container.className = 'toast-stack';
    this.container.setAttribute('aria-live', 'polite');
    this.container.setAttribute('aria-atomic', 'false');
    document.body.appendChild(this.container);
    return this.container;
  }

  show(message, type = 'info', duration = 3600) {
    const container = this.ensureContainer();
    const toast = document.createElement('div');
    const icons = {
      success: '✓',
      error: '!',
      warning: '!',
      info: 'i',
    };
    toast.className = `toast toast--${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.innerHTML = `
      <span class="toast__icon" aria-hidden="true">${icons[type] || icons.info}</span>
      <span class="toast__message">${escapeHTML(message)}</span>
      <button class="toast__close" type="button" aria-label="ปิดการแจ้งเตือน">×</button>
    `;
    const remove = () => {
      toast.classList.add('toast--leaving');
      window.setTimeout(() => toast.remove(), 180);
    };
    toast.querySelector('.toast__close').addEventListener('click', remove);
    container.appendChild(toast);
    if (duration > 0) window.setTimeout(remove, duration);
    return toast;
  }
}

export const toast = new ToastManager();
export const showToast = (message, type, duration) => toast.show(message, type, duration);

export function confirmDialog({
  title = 'ยืนยันการทำรายการ',
  message = '',
  confirmText = 'ยืนยัน',
  cancelText = 'ยกเลิก',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal-backdrop modal-backdrop--open confirm-backdrop';
    overlay.innerHTML = `
      <div class="modal confirm-modal" role="dialog" aria-modal="true" aria-labelledby="confirmTitle">
        <div class="modal__icon ${danger ? 'modal__icon--danger' : ''}" aria-hidden="true">
          ${danger ? '!' : '?'}
        </div>
        <h2 class="modal__title" id="confirmTitle">${escapeHTML(title)}</h2>
        <p class="modal__message">${escapeHTML(message)}</p>
        <div class="modal__actions">
          <button class="btn btn--ghost" type="button" data-confirm-cancel>${escapeHTML(cancelText)}</button>
          <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" type="button" data-confirm-ok>
            ${escapeHTML(confirmText)}
          </button>
        </div>
      </div>
    `;
    const previousFocus = document.activeElement;
    const close = (value) => {
      overlay.remove();
      document.removeEventListener('keydown', onKeyDown);
      previousFocus?.focus?.();
      resolve(value);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') close(false);
      if (event.key === 'Tab') {
        const focusable = [...overlay.querySelectorAll('button')];
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    overlay.querySelector('[data-confirm-cancel]').addEventListener('click', () => close(false));
    overlay.querySelector('[data-confirm-ok]').addEventListener('click', () => close(true));
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close(false);
    });
    document.addEventListener('keydown', onKeyDown);
    document.body.appendChild(overlay);
    window.setTimeout(() => overlay.querySelector('[data-confirm-ok]')?.focus(), 20);
  });
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch (error) {
    console.error('[clipboard]', error);
    return false;
  }
}

export function setButtonBusy(button, busy, busyLabel = 'กำลังทำงาน…') {
  if (!button) return;
  if (busy) {
    button.dataset.originalHtml = button.innerHTML;
    button.disabled = true;
    button.classList.add('is-busy');
    button.innerHTML = `<span class="spinner spinner--small" aria-hidden="true"></span><span>${escapeHTML(busyLabel)}</span>`;
  } else {
    button.disabled = false;
    button.classList.remove('is-busy');
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
    }
  }
}

export function setImageSource(img, src, fallbackText = 'ไม่มีรูปภาพ') {
  if (!img) return;
  if (!src) {
    img.removeAttribute('src');
    img.closest('.question-image')?.classList.add('is-empty');
    const fallback = img.closest('.question-image')?.querySelector('.question-image__fallback');
    if (fallback) fallback.textContent = fallbackText;
    return;
  }
  img.src = src;
  img.closest('.question-image')?.classList.remove('is-empty');
}

export function debounce(fn, wait = 150) {
  let timeout;
  return (...args) => {
    window.clearTimeout(timeout);
    timeout = window.setTimeout(() => fn(...args), wait);
  };
}

export function initGlobalUI() {
  $$('[data-nav-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const target = document.getElementById(button.getAttribute('aria-controls'));
      if (!target) return;
      const open = target.classList.toggle('is-open');
      button.setAttribute('aria-expanded', String(open));
    });
  });

  let lastErrorMessage = '';
  let lastErrorAt = 0;
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[unhandled rejection]', event.reason);
    const message = event.reason?.message || 'เกิดข้อผิดพลาดที่ไม่คาดคิด กรุณาลองอีกครั้ง';
    if (message === lastErrorMessage && Date.now() - lastErrorAt < 3000) return;
    lastErrorMessage = message;
    lastErrorAt = Date.now();
    showToast(message, 'error', 5000);
  });
  window.addEventListener('error', (event) => {
    if (event.target instanceof HTMLImageElement) {
      event.target.closest('.question-image')?.classList.add('is-empty');
      return;
    }
    console.error('[window error]', event.error || event.message);
  });
}

// Most pages are modules and call this explicitly, but this keeps static
// keyboard/mobile-nav polish working even if a page forgets.
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initGlobalUI, { once: true });
} else {
  initGlobalUI();
}
