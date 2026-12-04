import {
  createGameRepository,
  createImageStore,
  createQuizRepository,
  collectUsedImageIds,
} from './storage.js';
import { GAME_STATUS } from './game-engine.js';
import { correctIndicesOf } from './scoring.js';
import {
  $,
  confirmDialog,
  debounce,
  escapeHTML,
  formatNumber,
  guardAdminPage,
  initGlobalUI,
  relativeTimeTH,
  setButtonBusy,
  showToast,
} from './app.js';

initGlobalUI();

const quizRepository = createQuizRepository();
const gameRepository = createGameRepository();
const imageStore = createImageStore();

const quizGrid = $('#quizGrid');
const activeGameList = $('#activeGameList');
const quizForm = $('#quizForm');

let quizzes = [];
let activeGames = [];
let activeRefreshTimer = null;
let submittingQuiz = false;
let editingQuizId = null;

const STATUS_LABELS = {
  [GAME_STATUS.LOBBY]: 'Waiting Room',
  [GAME_STATUS.COUNTDOWN]: 'กำลังเริ่มข้อถัดไป',
  [GAME_STATUS.QUESTION]: 'กำลังเล่น',
  [GAME_STATUS.REVEAL]: 'เปิดเฉลย',
  [GAME_STATUS.LEADERBOARD]: 'Leaderboard',
  [GAME_STATUS.ENDED]: 'จบแล้ว',
};

function statusLabel(status) {
  return STATUS_LABELS[status] || 'ไม่ทราบสถานะ';
}

function totalSeconds(quiz) {
  return (quiz.questions || []).reduce(
    (sum, question) => sum + (Number(question.timeLimit) || 0),
    0,
  );
}

function quizThemeClass(color) {
  return ['teal', 'pink', 'yellow'].includes(color) ? ` quiz-card--${color}` : '';
}

function setModalOpen(id, open) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = !open;
  document.body.classList.toggle('is-locked', open);
}

function closeAllModals() {
  document.querySelectorAll('.modal-backdrop').forEach((modal) => {
    modal.hidden = true;
  });
  document.body.classList.remove('is-locked');
}

/* -------------------------------------------------------------------------- */
/* Stats                                                                       */
/* -------------------------------------------------------------------------- */

async function renderStats() {
  const questionCount = quizzes.reduce(
    (sum, quiz) => sum + (quiz.questions?.length || 0),
    0,
  );
  $('#statQuizCount').textContent = formatNumber(quizzes.length);
  $('#statQuestionCount').textContent = formatNumber(questionCount);
  $('#statActiveRooms').textContent = formatNumber(activeGames.length);

  try {
    const images = await imageStore.count();
    $('#statImages').textContent = formatNumber(images);
  } catch (error) {
    console.warn('[admin] Image store unavailable', error);
    const element = $('#statImages');
    element.textContent = '—';
    element.title = 'ไม่สามารถเข้าถึง IndexedDB ได้ในเบราว์เซอร์นี้';
  }
}

/* -------------------------------------------------------------------------- */
/* Quiz cards                                                                  */
/* -------------------------------------------------------------------------- */

function quizCardMarkup(quiz) {
  const questions = quiz.questions?.length || 0;
  const minutes = Math.max(1, Math.ceil(totalSeconds(quiz) / 60));
  const updated = relativeTimeTH(quiz.updatedAt || quiz.createdAt);
  return `
    <article class="quiz-card${quizThemeClass(quiz.color)}" data-quiz-id="${escapeHTML(quiz.id)}">
      <div class="quiz-card__top">
        <div class="quiz-card__emoji" aria-hidden="true">${escapeHTML(quiz.emoji || '✨')}</div>
        <div class="quiz-card__title">
          <h3 title="${escapeHTML(quiz.title)}">${escapeHTML(quiz.title)}</h3>
          <p>${escapeHTML(quiz.description || 'ยังไม่มีคำอธิบายชุดคำถาม')}</p>
        </div>
        <div class="quiz-card__menu">
          <button type="button" data-quiz-action="duplicate" title="ทำสำเนา" aria-label="ทำสำเนาชุดคำถาม">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <rect x="9" y="9" width="11" height="11" rx="2" />
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
            </svg>
          </button>
          <button type="button" data-quiz-action="delete" title="ลบ" aria-label="ลบชุดคำถาม">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" />
            </svg>
          </button>
        </div>
      </div>
      <div class="quiz-card__meta">
        <span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v5l3 2" />
          </svg>
          ${questions} คำถาม · ~${minutes} นาที
        </span>
        <span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="m5 12 4 4L19 6" />
          </svg>
          ${questions ? 'พร้อมเล่น' : 'ยังไม่มีคำถาม'}
        </span>
      </div>
      <div class="quiz-card__footer">
        <time datetime="${new Date(quiz.updatedAt || quiz.createdAt || Date.now()).toISOString()}">อัปเดต ${updated}</time>
        <div class="quiz-card__actions">
          <button class="btn btn--ghost" type="button" data-quiz-action="preview" ${questions ? '' : 'disabled'}>
            ดูตัวอย่าง
          </button>
          <a class="btn btn--secondary" href="editor.html?quiz=${encodeURIComponent(quiz.id)}">แก้ไข</a>
          <a
            class="btn btn--primary"
            href="host.html?quiz=${encodeURIComponent(quiz.id)}"
            ${questions ? '' : 'aria-disabled="true" tabindex="-1"'}
            data-quiz-play
          >เล่น</a>
        </div>
      </div>
    </article>
  `;
}

function renderQuizGrid() {
  if (!quizzes.length) {
    quizGrid.innerHTML = `
      <div class="admin-empty" style="grid-column: 1 / -1">
        <span>📚</span>
        <h3>ยังไม่มีชุดคำถาม</h3>
        <p>สร้างชุดคำถามแรก แล้วเพิ่มคำถามพร้อมรูปภาพได้ทันที</p>
        <button class="btn btn--primary btn--sm" type="button" data-create-quiz>สร้างชุดคำถาม</button>
      </div>
    `;
    return;
  }
  quizGrid.innerHTML = quizzes.map(quizCardMarkup).join('');
}

async function reloadQuizzes({ silent = false } = {}) {
  try {
    quizzes = await quizRepository.listQuizzes();
    quizzes.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    renderQuizGrid();
    await renderStats();
    if (!silent) showToast('อัปเดตรายการชุดคำถามแล้ว', 'success', 2000);
  } catch (error) {
    console.error('[admin] Load quizzes failed', error);
    quizGrid.innerHTML = `
      <div class="admin-empty" style="grid-column: 1 / -1">
        <span>⚠️</span>
        <h3>โหลดชุดคำถามไม่สำเร็จ</h3>
        <p>${escapeHTML(error?.message || 'กรุณาลองรีเฟรชหน้า')}</p>
      </div>
    `;
    showToast(error?.message || 'โหลดชุดคำถามไม่สำเร็จ', 'error');
  }
}

/* -------------------------------------------------------------------------- */
/* Create / edit quiz metadata                                                 */
/* -------------------------------------------------------------------------- */

function fillQuizForm(quiz = null) {
  editingQuizId = quiz?.id || null;
  $('#quizModalTitle').textContent = quiz ? 'แก้ไขข้อมูลชุดคำถาม' : 'สร้างชุดคำถามใหม่';
  $('#quizSubmitButton').textContent = quiz ? 'บันทึกข้อมูล' : 'สร้างและไปเพิ่มคำถาม';
  $('#quizIdInput').value = quiz?.id || '';
  $('#quizTitleInput').value = quiz?.title || '';
  $('#quizDescriptionInput').value = quiz?.description || '';
  const emoji = quiz?.emoji || '✨';
  const theme = quiz?.color || 'violet';
  const emojiInput =
    [...quizForm.querySelectorAll('input[name="quizEmoji"]')].find((input) => input.value === emoji) ||
    quizForm.querySelector('input[name="quizEmoji"]');
  if (emojiInput) emojiInput.checked = true;
  const themeInput =
    [...quizForm.querySelectorAll('input[name="quizTheme"]')].find((input) => input.value === theme) ||
    quizForm.querySelector('input[name="quizTheme"]');
  if (themeInput) themeInput.checked = true;
  $('#quizFormError').hidden = true;
}

function openCreateQuizModal() {
  fillQuizForm(null);
  setModalOpen('quizModal', true);
  window.setTimeout(() => $('#quizTitleInput')?.focus(), 60);
}

function openEditQuizModal(quiz) {
  fillQuizForm(quiz);
  setModalOpen('quizModal', true);
  window.setTimeout(() => $('#quizTitleInput')?.focus(), 60);
}

async function handleQuizSubmit(event) {
  event.preventDefault();
  if (submittingQuiz) return;
  const errorBox = $('#quizFormError');
  errorBox.hidden = true;

  const title = $('#quizTitleInput').value.trim();
  const description = $('#quizDescriptionInput').value.trim();
  const emoji = quizForm.querySelector('input[name="quizEmoji"]:checked')?.value || '✨';
  const color = quizForm.querySelector('input[name="quizTheme"]:checked')?.value || 'violet';

  if (title.length < 2) {
    errorBox.textContent = 'กรุณาระบุชื่อชุดคำถามอย่างน้อย 2 ตัวอักษร';
    errorBox.hidden = false;
    $('#quizTitleInput').focus();
    return;
  }
  if (title.length > 80) {
    errorBox.textContent = 'ชื่อชุดคำถามต้องไม่เกิน 80 ตัวอักษร';
    errorBox.hidden = false;
    return;
  }

  submittingQuiz = true;
  const button = $('#quizSubmitButton');
  setButtonBusy(button, true, editingQuizId ? 'กำลังบันทึก…' : 'กำลังสร้าง…');
  try {
    if (editingQuizId) {
      const quiz = await quizRepository.getQuiz(editingQuizId);
      if (!quiz) throw new Error('ไม่พบชุดคำถามนี้ อาจถูกลบไปแล้ว');
      await quizRepository.saveQuiz({ ...quiz, title, description, emoji, color });
      setModalOpen('quizModal', false);
      showToast('บันทึกข้อมูลชุดคำถามแล้ว', 'success');
      await reloadQuizzes({ silent: true });
    } else {
      const quiz = await quizRepository.createQuiz({
        title,
        description,
        emoji,
        color,
      });
      showToast('สร้างชุดคำถามสำเร็จ กำลังไปหน้าเพิ่มคำถาม', 'success');
      window.location.href = `editor.html?quiz=${encodeURIComponent(quiz.id)}`;
    }
  } catch (error) {
    console.error('[admin] Save quiz failed', error);
    errorBox.textContent = error?.message || 'บันทึกชุดคำถามไม่สำเร็จ';
    errorBox.hidden = false;
  } finally {
    submittingQuiz = false;
    setButtonBusy(button, false);
  }
}

/* -------------------------------------------------------------------------- */
/* Quiz actions                                                                */
/* -------------------------------------------------------------------------- */

async function deleteQuiz(quiz) {
  const ok = await confirmDialog({
    title: `ลบ “${quiz.title}” ?`,
    message:
      'คำถามทั้งหมดในชุดนี้จะถูกลบอย่างถาวร และไม่สามารถกู้คืนได้ (รูปภาพที่ใช้ในชุดอื่นจะไม่ถูกลบ)',
    confirmText: 'ลบชุดคำถาม',
    cancelText: 'ยกเลิก',
    danger: true,
  });
  if (!ok) return;
  try {
    await quizRepository.deleteQuiz(quiz.id);
    await cleanUnusedImages();
    showToast('ลบชุดคำถามแล้ว', 'info');
    await reloadQuizzes({ silent: true });
  } catch (error) {
    console.error('[admin] Delete quiz failed', error);
    showToast(error?.message || 'ลบชุดคำถามไม่สำเร็จ', 'error');
  }
}

async function duplicateQuiz(quiz) {
  try {
    const copy = await quizRepository.duplicateQuiz(quiz.id);
    showToast(`ทำสำเนาเป็น “${copy.title}” แล้ว`, 'success');
    await reloadQuizzes({ silent: true });
  } catch (error) {
    console.error('[admin] Duplicate quiz failed', error);
    showToast(error?.message || 'ทำสำเนาไม่สำเร็จ', 'error');
  }
}

async function cleanUnusedImages() {
  try {
    const used = await collectUsedImageIds(quizRepository, gameRepository);
    await imageStore.prune(used);
    await renderStats();
  } catch (error) {
    console.warn('[admin] Image cleanup skipped', error);
  }
}

function previewQuiz(quiz) {
  const modal = document.getElementById('previewQuizModal');
  if (!modal) return;
  const questions = quiz.questions || [];
  let index = 0;

  const render = () => {
    const question = questions[index];
    if (!question) return;
    const correctSet = new Set(correctIndicesOf(question));
    const answers = question.options
      .map(
        (option, optionIndex) => `
          <div class="preview-answer tone-${optionIndex}${
            correctSet.has(optionIndex) ? ' is-correct' : ''
          }">
            <span>${String.fromCharCode(65 + optionIndex)}</span>
            ${
              question.optionImages?.[optionIndex]
                ? `<span class="preview-answer__thumb" data-option-image-id="${escapeHTML(question.optionImages[optionIndex])}"></span>`
                : ''
            }
            ${escapeHTML(option)}
          </div>
        `,
      )
      .join('');
    $('#previewQuizContent').innerHTML = `
      <div class="preview-question__head">
        <span class="badge badge--primary">ข้อ ${index + 1} / ${questions.length}</span>
        <span class="badge">${question.points} คะแนน · ${question.timeLimit} วินาที</span>
      </div>
      ${
        question.image || question.imageId
          ? `<div class="preview-question__media" data-preview-media><span class="muted">กำลังโหลดรูป…</span></div>`
          : ''
      }
      <h3>${escapeHTML(question.text)}</h3>
      <div class="preview-answers">${answers}</div>
      ${
        question.explanation
          ? `<div class="preview-explanation"><strong>คำอธิบาย: </strong>${escapeHTML(
              question.explanation,
            )}</div>`
          : ''
      }
      <div class="form-actions" style="justify-content: space-between; margin-top: 6px">
        <button class="btn btn--ghost btn--sm" type="button" data-preview-prev ${
          index === 0 ? 'disabled' : ''
        }>← ก่อนหน้า</button>
        <span class="muted" style="font-size: .72rem">ตัวอย่างสำหรับ Admin · แสดงเฉลย</span>
        <button class="btn btn--secondary btn--sm" type="button" data-preview-next ${
          index === questions.length - 1 ? 'disabled' : ''
        }>ถัดไป →</button>
      </div>
    `;
    modal.querySelector('[data-preview-prev]').addEventListener('click', () => {
      index = Math.max(0, index - 1);
      render();
    });
    modal.querySelector('[data-preview-next]').addEventListener('click', () => {
      index = Math.min(questions.length - 1, index + 1);
      render();
    });
    if (question.imageId) {
      imageStore
        .getURL(question.imageId)
        .then((url) => {
          const holder = modal.querySelector('[data-preview-media]');
          if (holder && url) holder.innerHTML = `<img src="${url}" alt="" />`;
        })
        .catch(() => {});
    } else if (question.image) {
      const holder = modal.querySelector('[data-preview-media]');
      if (holder) holder.innerHTML = `<img src="${escapeHTML(question.image)}" alt="" />`;
    }
    if (question.optionImages) {
      question.optionImages.forEach((id) => {
        if (!id) return;
        const holder = modal.querySelector(`[data-option-image-id="${CSS.escape(id)}"]`);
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
  };

  render();
  setModalOpen('previewQuizModal', true);
}

/* -------------------------------------------------------------------------- */
/* Active games                                                               */
/* -------------------------------------------------------------------------- */

function activeGameMarkup(game) {
  const players = Object.keys(game.players || {}).length;
  const connected = Object.values(game.players || {}).filter((player) => player.connected).length;
  const questionNumber =
    Number.isInteger(game.currentIndex) && game.currentIndex >= 0 ? game.currentIndex + 1 : 0;
  const total = game.quiz?.questions?.length || 0;
  return `
    <div class="active-game" data-game-pin="${escapeHTML(game.pin)}">
      <span class="active-game__pin">${escapeHTML(game.pin)}</span>
      <div class="active-game__body">
        <strong>${escapeHTML(game.quiz?.title || 'ชุดคำถาม')}</strong>
        <span>
          <span>${escapeHTML(statusLabel(game.status))}</span>
          <span>· ${players} ผู้เล่น (${connected} เชื่อมต่อ)</span>
          <span>· ${game.mode === 'auto' ? 'Automatic' : 'Host Controlled'}</span>
          <span>· ${questionNumber}/${total} ข้อ</span>
          <span>· ${relativeTimeTH(game.updatedAt)}</span>
        </span>
      </div>
      <div class="active-game__actions">
        <a class="btn btn--secondary" href="host.html?pin=${encodeURIComponent(game.pin)}">เปิด Host</a>
        <button class="btn btn--danger-soft" type="button" data-game-action="delete">ลบ</button>
      </div>
    </div>
  `;
}

function renderActiveGames() {
  $('#activeRoomBadge').textContent = `${activeGames.length} ห้อง`;
  if (!activeGames.length) {
    activeGameList.innerHTML = `
      <div class="admin-empty">
        <span>🕹️</span>
        <p>ยังไม่มีห้องที่กำลังใช้งาน — เปิดหน้า Host เพื่อสร้างห้องใหม่</p>
        <a class="btn btn--secondary btn--sm" href="host.html">สร้างห้องเกม</a>
      </div>
    `;
    return;
  }
  activeGameList.innerHTML = activeGames.map(activeGameMarkup).join('');
}

async function reloadActiveGames() {
  try {
    activeGames = await gameRepository.listActiveGames();
    renderActiveGames();
    $('#statActiveRooms').textContent = formatNumber(activeGames.length);
  } catch (error) {
    console.error('[admin] Load active games failed', error);
    activeGameList.innerHTML = `
      <div class="admin-empty">
        <span>⚠️</span>
        <p>โหลดรายการห้องไม่สำเร็จ</p>
      </div>
    `;
  }
}

async function deleteGame(pin) {
  const ok = await confirmDialog({
    title: `ลบห้อง ${pin} ?`,
    message:
      'ข้อมูลห้องและคะแนนทั้งหมดจะถูกลบออกจากเครื่องนี้ ผู้เล่นที่เปิดค้างไว้จะไม่สามารถเชื่อมต่อได้อีก',
    confirmText: 'ลบห้อง',
    cancelText: 'ยกเลิก',
    danger: true,
  });
  if (!ok) return;
  try {
    await gameRepository.deleteGame(pin);
    showToast(`ลบห้อง ${pin} แล้ว`, 'info');
    await reloadActiveGames();
  } catch (error) {
    console.error('[admin] Delete game failed', error);
    showToast(error?.message || 'ลบห้องไม่สำเร็จ', 'error');
  }
}

/* -------------------------------------------------------------------------- */
/* Navigation / events                                                        */
/* -------------------------------------------------------------------------- */

function bindSidebar() {
  const sidebar = $('#adminSidebar');
  const overlay = $('#adminSidebarOverlay');
  const toggle = $('#adminMenuButton');
  if (!sidebar || !toggle) return;

  const setOpen = (open) => {
    sidebar.classList.toggle('is-open', open);
    overlay.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };

  toggle.addEventListener('click', () => setOpen(!sidebar.classList.contains('is-open')));
  overlay?.addEventListener('click', () => setOpen(false));
  sidebar.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener('click', () => setOpen(false));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') setOpen(false);
  });
}

function bindHashNav() {
  const links = document.querySelectorAll('.sidebar-nav a[href*="#"]');
  const sections = ['overview', 'quizzes', 'active-games']
    .map((id) => document.getElementById(id))
    .filter(Boolean);
  if (!('IntersectionObserver' in window) || !sections.length) return;
  const observer = new IntersectionObserver(
    (entries) => {
      if (document.getElementById('hostView')?.hidden === false) return;
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (!visible) return;
      links.forEach((link) => {
        const target = link.getAttribute('href')?.split('#')[1];
        link.classList.toggle('is-active', target === visible.target.id);
      });
    },
    { rootMargin: '-30% 0px -55% 0px', threshold: [0.05, 0.3, 0.6] },
  );
  sections.forEach((section) => observer.observe(section));
}

let hostFrameLoaded = false;

function setAdminView(view) {
  const content = $('#overview');
  const hostView = $('#hostView');
  const frame = $('#hostFrame');
  if (!content || !hostView) return;
  const isHost = view === 'host';
  content.hidden = isHost;
  hostView.hidden = !isHost;
  document.body.classList.toggle('admin-host-mode', isHost);

  document.querySelectorAll('[data-open-host]').forEach((element) => {
    element.classList.toggle('is-active', isHost);
  });
  document.querySelectorAll('[data-admin-view="dashboard"]').forEach((element) => {
    element.classList.toggle('is-active', !isHost);
  });
  if (isHost) {
    document.querySelectorAll('.sidebar-nav .sidebar-link').forEach((link) => {
      if (link.matches('[data-open-host]')) return;
      link.classList.remove('is-active');
    });
  }

  const title = document.querySelector('.admin-topbar__title h1');
  if (title) title.textContent = isHost ? 'ห้องเกม / Host' : 'จัดการคำถามและเกม';

  if (isHost && !hostFrameLoaded && frame) {
    frame.src = 'host.html?embed=1';
    hostFrameLoaded = true;
  }

  try {
    history.replaceState(null, '', isHost ? 'admin.html#host' : 'admin.html#overview');
  } catch {
    /* History may be unavailable in some embedded contexts. */
  }
}

function bindHostView() {
  document.addEventListener('click', (event) => {
    const hostTrigger = event.target.closest('[data-open-host]');
    if (hostTrigger) {
      event.preventDefault();
      setAdminView('host');
      return;
    }

    const dashboardTrigger = event.target.closest('[data-admin-view="dashboard"]');
    if (dashboardTrigger) {
      event.preventDefault();
      setAdminView('dashboard');
      return;
    }

    const hashLink = event.target.closest('.sidebar-link[href^="#"]');
    if (hashLink && document.getElementById('hostView')?.hidden === false) {
      setAdminView('dashboard');
    }
  });
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    const createButton = event.target.closest('[data-create-quiz]');
    if (createButton) {
      event.preventDefault();
      openCreateQuizModal();
      return;
    }

    const quizActionButton = event.target.closest('[data-quiz-action]');
    if (quizActionButton) {
      const card = quizActionButton.closest('[data-quiz-id]');
      const quiz = quizzes.find((item) => item.id === card?.dataset.quizId);
      if (!quiz) return;
      const action = quizActionButton.dataset.quizAction;
      if (action === 'delete') void deleteQuiz(quiz);
      else if (action === 'duplicate') void duplicateQuiz(quiz);
      else if (action === 'preview') previewQuiz(quiz);
      return;
    }

    const playLink = event.target.closest('[data-quiz-play]');
    if (playLink && playLink.getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
      showToast('ชุดคำถามนี้ยังไม่มีคำถาม กรุณาเพิ่มคำถามก่อน', 'warning');
      return;
    }

    const closeButton = event.target.closest('[data-close-modal]');
    if (closeButton) {
      setModalOpen(closeButton.dataset.closeModal, false);
      return;
    }

    const gameAction = event.target.closest('[data-game-action]');
    if (gameAction) {
      const row = gameAction.closest('[data-game-pin]');
      if (row) void deleteGame(row.dataset.gamePin);
      return;
    }

    if (event.target.classList?.contains('modal-backdrop')) {
      closeAllModals();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAllModals();
  });

  quizForm?.addEventListener('submit', handleQuizSubmit);
  $('#refreshQuizzesButton')?.addEventListener('click', () => {
    void reloadQuizzes();
    void reloadActiveGames();
  });

  const debouncedRefresh = debounce(() => void reloadActiveGames(), 300);
  window.addEventListener('focus', debouncedRefresh);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') debouncedRefresh();
  });
}

async function init() {
  bindSidebar();
  bindHashNav();
  bindHostView();
  bindEvents();

  if (window.location.hash === '#host') setAdminView('host');

  try {
    await gameRepository.pruneOldGames();
  } catch (error) {
    console.error('[admin] Prune failed', error);
  }

  await Promise.allSettled([reloadQuizzes({ silent: true }), reloadActiveGames()]);

  activeRefreshTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void reloadActiveGames();
  }, 10000);
}

window.addEventListener('pagehide', () => {
  if (activeRefreshTimer) window.clearInterval(activeRefreshTimer);
});

let started = false;

function startAdmin() {
  if (started) return;
  started = true;
  init().catch((error) => {
    console.error('[admin] Initialization failed', error);
    showToast(error?.message || 'เปิดหน้า Admin ไม่สำเร็จ กรุณารีเฟรชหน้า', 'error', 6000);
    if (quizGrid) {
      quizGrid.innerHTML = `
        <div class="admin-empty" style="grid-column: 1 / -1">
          <span>⚠️</span>
          <h3>เปิดหน้า Admin ไม่สำเร็จ</h3>
          <p>${escapeHTML(error?.message || 'เกิดข้อผิดพลาด')}</p>
          <button class="btn btn--secondary btn--sm" type="button" onclick="location.reload()">ลองใหม่</button>
        </div>
      `;
    }
  });
}

if (guardAdminPage()) startAdmin();
document.addEventListener('admin:unlocked', startAdmin);
