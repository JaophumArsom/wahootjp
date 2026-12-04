import {
  createGameRepository,
  createImageStore,
  createQuizRepository,
  collectUsedImageIds,
  uid,
} from './storage.js';
import {
  $,
  confirmDialog,
  escapeHTML,
  formatDateTH,
  guardAdminPage,
  initGlobalUI,
  readQueryParam,
  setButtonBusy,
  showToast,
} from './app.js';
import { correctIndicesOf, normalizeChoiceIndices } from './scoring.js';

initGlobalUI();

const quizRepository = createQuizRepository();
const gameRepository = createGameRepository();
const imageStore = createImageStore();

const MAX_OPTIONS = 4;
const MIN_OPTIONS = 2;
const DEFAULT_TIME = 20;
const DEFAULT_POINTS = 1000;

const state = {
  quiz: null,
  activeId: null,
  draft: null,
  isNew: false,
  dirty: false,
  imageUrl: '',
  unsavedUploadIds: new Set(),
  orphanImageIds: new Set(),
  saving: false,
};

const els = {
  empty: $('#editorEmpty'),
  panel: $('#questionEditorPanel'),
  list: $('#editorQuestionList'),
  form: $('#questionForm'),
  options: $('#optionEditorList'),
  imagePreview: $('#imagePreview'),
  imageInput: $('#questionImageInput'),
  uploader: $('#imageUploader'),
};

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

function clone(value) {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
}

function blankQuestion() {
  return {
    id: uid('q'),
    text: '',
    image: '',
    imageId: '',
    options: ['', ''],
    optionImages: ['', ''],
    correctIndices: [0],
    correctIndex: 0,
    timeLimit: DEFAULT_TIME,
    points: DEFAULT_POINTS,
    explanation: '',
  };
}

function totalSeconds() {
  return (state.quiz?.questions || []).reduce(
    (sum, question) => sum + (Number(question.timeLimit) || 0),
    0,
  );
}

function setSaveState(text, dirty) {
  const element = $('#editorSaveState');
  if (!element) return;
  element.textContent = text;
  element.classList.toggle('is-dirty', Boolean(dirty));
}

function markDirty() {
  if (state.dirty) return;
  state.dirty = true;
  setSaveState('มีการแก้ไขที่ยังไม่บันทึก', true);
}

function setModalOpen(id, open) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = !open;
  const anyOpen = [...document.querySelectorAll('.modal-backdrop')].some(
    (item) => !item.hidden,
  );
  document.body.classList.toggle('is-locked', anyOpen);
}

function closeModal(id) {
  setModalOpen(id, false);
}

function currentIndex() {
  if (!state.quiz || !state.activeId) return -1;
  return state.quiz.questions.findIndex((question) => question.id === state.activeId);
}

/* -------------------------------------------------------------------------- */
/* Sidebar + header                                                            */
/* -------------------------------------------------------------------------- */

function renderQuizCard() {
  const quiz = state.quiz;
  if (!quiz) return;
  $('#editorQuizEmoji').textContent = quiz.emoji || '✨';
  $('#editorQuizName').textContent = quiz.title;
  $('#editorQuizDescription').textContent = quiz.description || 'ยังไม่มีคำอธิบาย';
  $('#editorQuizQuestionCount').textContent = String(quiz.questions?.length || 0);
  $('#editorQuizUpdatedAt').textContent = quiz.updatedAt
    ? formatDateTH(quiz.updatedAt, { day: 'numeric', month: 'short' })
    : '—';
  $('#editorListCount').textContent = String(quiz.questions?.length || 0);
  $('#editorQuizTitle').textContent = quiz.title;
  document.title = `${quiz.title} — Question Editor`;
  const playLink = $('#editorPlayButton');
  if (playLink) {
    playLink.href = `host.html?quiz=${encodeURIComponent(quiz.id)}`;
    playLink.classList.toggle('is-disabled', !(quiz.questions?.length));
    playLink.setAttribute('aria-disabled', quiz.questions?.length ? 'false' : 'true');
  }
}

function renderQuestionList() {
  const quiz = state.quiz;
  if (!quiz) return;
  const questions = quiz.questions || [];
  if (!questions.length && !state.isNew) {
    els.list.innerHTML = `<div class="editor-empty-list">ยังไม่มีคำถาม — กด + เพื่อเพิ่มข้อแรก</div>`;
    return;
  }

  const items = questions.map((question, index) => {
    const active = question.id === state.activeId;
    return `
      <div
        class="editor-question-item${active ? ' is-active' : ''}"
        data-question-id="${escapeHTML(question.id)}"
        role="button"
        tabindex="0"
        aria-current="${active ? 'true' : 'false'}"
      >
        <span class="editor-question-item__number">${String(index + 1).padStart(2, '0')}</span>
        <span class="editor-question-item__body">
          <strong>${escapeHTML(question.text || 'คำถามใหม่')}</strong>
          <span>${question.options?.length || 0} ตัวเลือก · ${question.timeLimit || 0} วิ · ${question.points || 0} คะแนน</span>
        </span>
        <span class="editor-question-item__move">
          <button type="button" data-move="up" title="เลื่อนขึ้น" aria-label="เลื่อนคำถามขึ้น" ${
            index === 0 ? 'disabled' : ''
          }>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="m6 15 6-6 6 6" />
            </svg>
          </button>
          <button type="button" data-move="down" title="เลื่อนลง" aria-label="เลื่อนคำถามลง" ${
            index === questions.length - 1 ? 'disabled' : ''
          }>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </span>
      </div>
    `;
  });

  if (state.isNew) {
    items.push(`
      <div class="editor-question-item is-active" data-question-id="__new__" role="button" tabindex="0">
        <span class="editor-question-item__number">+</span>
        <span class="editor-question-item__body">
          <strong>คำถามใหม่ (ยังไม่บันทึก)</strong>
          <span>กรอกข้อมูลแล้วกดบันทึกคำถาม</span>
        </span>
      </div>
    `);
  }

  els.list.innerHTML = items.join('');
  const activeItem = els.list.querySelector('.editor-question-item.is-active');
  activeItem?.scrollIntoView({ block: 'nearest' });
}

/* -------------------------------------------------------------------------- */
/* Question form                                                               */
/* -------------------------------------------------------------------------- */

function renderOptionRows(options, correctIndices = [0], optionImages = []) {
  const correctSet = new Set(normalizeChoiceIndices(correctIndices));
  els.options.innerHTML = options
    .map((option, index) => {
      const imageId = optionImages?.[index] || '';
      return `
        <div class="option-editor-row" data-option-index="${index}">
          <span class="option-editor-row__letter tone-${index}">${String.fromCharCode(65 + index)}</span>
          <div class="option-editor-row__main">
            <input
              class="input"
              type="text"
              data-option-input
              value="${escapeHTML(option)}"
              maxlength="120"
              placeholder="ตัวเลือก ${String.fromCharCode(65 + index)}"
              aria-label="ตัวเลือก ${String.fromCharCode(65 + index)}"
            />
            <div class="option-editor-row__image" data-option-image-wrap>
              <input type="file" accept="image/*" data-option-image-input hidden aria-label="เลือกรูปตัวเลือก ${String.fromCharCode(65 + index)}" />
              ${
                imageId
                  ? `<span class="option-editor-row__thumb" data-option-image-thumb><img alt="" data-option-image-img /></span>`
                  : ''
              }
              <button type="button" class="option-editor-row__image-btn" data-option-image-btn title="เพิ่มรูปตัวเลือก" aria-label="เพิ่มรูปตัวเลือก ${String.fromCharCode(65 + index)}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                  <circle cx="8.5" cy="8.5" r="1.5" />
                  <path d="m21 15-5-5L5 21" />
                </svg>
              </button>
              ${
                imageId
                  ? `<button type="button" class="option-editor-row__image-remove" data-option-image-remove title="ลบรูปตัวเลือก" aria-label="ลบรูปตัวเลือก ${String.fromCharCode(65 + index)}">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12" /></svg>
                    </button>`
                  : ''
              }
            </div>
          </div>
          <label class="option-editor-row__correct" title="ทำเครื่องหมายเป็นคำตอบที่ถูกต้อง (เลือกได้หลายข้อ)">
            <input
              type="checkbox"
              name="correctOption"
              value="${index}"
              ${correctSet.has(index) ? 'checked' : ''}
              aria-label="ตัวเลือก ${String.fromCharCode(65 + index)} เป็นคำตอบที่ถูกต้อง"
            />
            <span>✓</span>
          </label>
          <button
            class="option-editor-row__remove"
            type="button"
            data-remove-option
            title="ลบตัวเลือก"
            aria-label="ลบตัวเลือก ${String.fromCharCode(65 + index)}"
            ${options.length <= MIN_OPTIONS ? 'disabled' : ''}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v5M14 11v5" />
            </svg>
          </button>
        </div>
      `;
    })
    .join('');
  $('#addOptionButton').disabled = options.length >= MAX_OPTIONS;
  hydrateOptionImageThumbs(optionImages);
}

function refreshImagePreview() {
  const draft = state.draft;
  const preview = els.imagePreview;
  if (!draft || !preview) return;
  const removeButton = $('#removeImageButton');
  const hasImage = Boolean(draft.imageId || draft.image);

  if (!hasImage) {
    preview.innerHTML = '<span>🖼️</span>';
    if (removeButton) removeButton.hidden = true;
    $('#chooseImageButton').textContent = 'เลือกรูปภาพ';
    return;
  }

  if (removeButton) removeButton.hidden = false;
  $('#chooseImageButton').textContent = 'เปลี่ยนรูปภาพ';
  preview.innerHTML = '<span>กำลังโหลดรูป…</span>';

  const apply = (url) => {
    if (!url) {
      preview.innerHTML = '<span>🖼️</span>';
      return;
    }
    state.imageUrl = url;
    preview.innerHTML = `<img src="${escapeHTML(url)}" alt="รูปภาพประกอบคำถาม" />`;
  };

  if (draft.imageId) {
    imageStore
      .getURL(draft.imageId)
      .then(apply)
      .catch(() => apply(''));
  } else {
    apply(draft.image);
  }
}

function renderForm() {
  const draft = state.draft;
  const index = currentIndex();
  const isNew = state.isNew || index < 0;

  els.empty.hidden = true;
  els.panel.hidden = false;
  $('#questionEditorNumber').textContent = isNew
    ? '+'
    : String(index + 1).padStart(2, '0');
  $('#questionEditorTitle').textContent = isNew ? 'สร้างคำถามใหม่' : 'แก้ไขคำถาม';
  $('#questionEditorSubtitle').textContent = isNew
    ? 'กรอกข้อมูลให้ครบแล้วกดบันทึก'
    : `คำถามข้อ ${index + 1} จาก ${state.quiz.questions.length}`;
  $('#duplicateQuestionButton').disabled = isNew;
  $('#deleteQuestionButton').disabled = isNew;
  $('#questionTextInput').value = draft.text || '';
  $('#questionTimeInput').value = String(draft.timeLimit ?? DEFAULT_TIME);
  $('#questionPointsInput').value = String(draft.points ?? DEFAULT_POINTS);
  $('#questionExplanationInput').value = draft.explanation || '';
  $('#questionFormError').hidden = true;
  renderOptionRows(
    draft.options?.length ? draft.options : ['', ''],
    correctIndicesOf(draft),
    draft.optionImages || [],
  );
  refreshImagePreview();
  setSaveState(state.dirty ? 'มีการแก้ไขที่ยังไม่บันทึก' : 'บันทึกแล้ว', state.dirty);
}

function showEmptyState() {
  els.panel.hidden = true;
  els.empty.hidden = false;
  $('#editorEmpty').dataset.empty = 'true';
}

async function loadQuestion(id, { isNew = false, keepDirty = false } = {}) {
  const question = isNew
    ? blankQuestion()
    : state.quiz.questions.find((item) => item.id === id);
  if (!question) return;
  if (!keepDirty) {
    state.dirty = false;
    setSaveState('บันทึกแล้ว', false);
  }
  state.activeId = question.id;
  state.draft = clone(question);
  state.isNew = isNew;
  if (isNew) {
    state.unsavedUploadIds = new Set();
    state.dirty = false;
    setSaveState('คำถามใหม่', false);
  }
  renderQuestionList();
  renderForm();
  if (!isNew) {
    // Keep the list scroll position while the form is re-rendered.
    els.panel.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } else {
    $('#questionTextInput').focus();
  }
}

/* -------------------------------------------------------------------------- */
/* Unsaved changes                                                            */
/* -------------------------------------------------------------------------- */

async function guardUnsaved(actionLabel = 'ทำรายการต่อ') {
  if (!state.dirty) return true;
  return confirmDialog({
    title: 'มีการแก้ไขที่ยังไม่บันทึก',
    message: `หาก${actionLabel} การแก้ไขคำถามข้อนี้จะหายไป ต้องการดำเนินการต่อหรือไม่`,
    confirmText: 'ทิ้งการแก้ไข',
    cancelText: 'กลับไปแก้ไข',
    danger: true,
  });
}

async function discardDraftUploads() {
  if (!state.unsavedUploadIds.size) return;
  const ids = [...state.unsavedUploadIds];
  state.unsavedUploadIds.clear();
  for (const id of ids) {
    try {
      await imageStore.delete(id);
    } catch (error) {
      console.warn('[editor] Unable to delete unused upload', id, error);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Collect + validate                                                          */
/* -------------------------------------------------------------------------- */

function collectDraft({ validate = false } = {}) {
  const draft = state.draft;
  if (!draft) return { ok: false, reason: 'ไม่พบคำถามที่กำลังแก้ไข' };
  const text = $('#questionTextInput').value.trim();
  const rawOptions = [...els.options.querySelectorAll('[data-option-input]')].map((input) =>
    input.value.trim(),
  );
  const optionImages = [...(draft.optionImages || [])];
  while (optionImages.length < rawOptions.length) optionImages.push('');
  const correctIndices = normalizeChoiceIndices(
    [...els.options.querySelectorAll('input[name="correctOption"]:checked')].map((input) =>
      Number(input.value),
    ),
  );
  const timeLimit = Number($('#questionTimeInput').value);
  const points = Number($('#questionPointsInput').value);
  const explanation = $('#questionExplanationInput').value.trim();

  draft.text = text;
  draft.options = rawOptions;
  draft.optionImages = optionImages.slice(0, rawOptions.length);
  draft.correctIndices = correctIndices;
  draft.correctIndex = correctIndices[0] ?? 0;
  draft.timeLimit = timeLimit;
  draft.points = points;
  draft.explanation = explanation;

  if (!validate) return { ok: true };

  if (text.length < 3) {
    return { ok: false, reason: 'กรุณากรอกข้อความคำถามอย่างน้อย 3 ตัวอักษร', field: '#questionTextInput' };
  }
  if (text.length > 500) {
    return { ok: false, reason: 'ข้อความคำถามต้องไม่เกิน 500 ตัวอักษร', field: '#questionTextInput' };
  }
  if (rawOptions.length < MIN_OPTIONS) {
    return { ok: false, reason: 'ต้องมีตัวเลือกอย่างน้อย 2 ข้อ' };
  }
  if (rawOptions.length > MAX_OPTIONS) {
    return { ok: false, reason: 'มีตัวเลือกได้ไม่เกิน 4 ข้อ' };
  }
  const hasContent = (index) => Boolean(rawOptions[index] || optionImages[index]);
  if (rawOptions.some((option, index) => !hasContent(index))) {
    return { ok: false, reason: 'กรุณากรอกตัวเลือกให้ครบทุกช่อง หรือเพิ่มรูปตัวเลือก' };
  }
  const texts = rawOptions.map((option) => option.toLowerCase()).filter(Boolean);
  if (new Set(texts).size !== texts.length) {
    return { ok: false, reason: 'ตัวเลือกต้องไม่ซ้ำกัน' };
  }
  if (!draft.correctIndices.length) {
    return { ok: false, reason: 'กรุณาเลือกคำตอบที่ถูกต้องอย่างน้อย 1 ข้อ' };
  }
  if (draft.correctIndices.some((index) => index >= rawOptions.length)) {
    return { ok: false, reason: 'คำตอบที่ถูกต้องไม่ตรงกับตัวเลือก' };
  }
  if (!Number.isFinite(timeLimit) || timeLimit < 5 || timeLimit > 300) {
    return { ok: false, reason: 'เวลาในการตอบต้องอยู่ระหว่าง 5–300 วินาที', field: '#questionTimeInput' };
  }
  if (!Number.isFinite(points) || points < 0 || points > 10000) {
    return { ok: false, reason: 'คะแนนต้องอยู่ระหว่าง 0–10,000', field: '#questionPointsInput' };
  }
  return { ok: true };
}

function showFormError(message, field) {
  const box = $('#questionFormError');
  box.textContent = message;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (field) $(field)?.focus();
}

/* -------------------------------------------------------------------------- */
/* Save / delete / duplicate                                                   */
/* -------------------------------------------------------------------------- */

async function saveQuestion(event) {
  event?.preventDefault();
  if (state.saving || !state.draft) return;
  const result = collectDraft({ validate: true });
  if (!result.ok) {
    showFormError(result.reason, result.field);
    return;
  }

  state.saving = true;
  const button = $('#saveQuestionButton');
  setButtonBusy(button, true, 'กำลังบันทึก…');
  const wasNew = state.isNew;
  const question = clone(state.draft);
  const uploadIds = [...state.unsavedUploadIds];

  try {
    const quiz = state.quiz;
    if (wasNew) {
      quiz.questions.push(question);
    } else {
      const index = quiz.questions.findIndex((item) => item.id === question.id);
      if (index < 0) throw new Error('ไม่พบคำถามนี้ อาจถูกลบไปแล้ว');
      quiz.questions[index] = question;
    }
    const saved = await quizRepository.saveQuiz(quiz);
    state.quiz = saved;
    state.unsavedUploadIds.clear();
    state.isNew = false;
    state.dirty = false;
    state.activeId = question.id;
    state.draft = clone(question);
    state.imageUrl = '';

    await cleanupOrphanImages();

    renderQuizCard();
    renderQuestionList();
    renderForm();
    setSaveState('บันทึกแล้ว', false);
    showToast(wasNew ? 'เพิ่มคำถามแล้ว' : 'บันทึกคำถามแล้ว', 'success', 2200);

    // Keep the image ID referenced; nothing else to clean for this save.
    for (const id of uploadIds) state.orphanImageIds.delete(id);
  } catch (error) {
    console.error('[editor] Save question failed', error);
    showFormError(error?.message || 'บันทึกคำถามไม่สำเร็จ');
  } finally {
    state.saving = false;
    setButtonBusy(button, false);
  }
}

async function cleanupOrphanImages() {
  if (!state.orphanImageIds.size) return;
  try {
    const used = await collectUsedImageIds(quizRepository, gameRepository);
    const candidates = [...state.orphanImageIds];
    for (const id of candidates) {
      if (used.has(id)) continue;
      try {
        await imageStore.delete(id);
      } catch (error) {
        console.warn('[editor] Unable to delete orphan image', id, error);
      }
      state.orphanImageIds.delete(id);
    }
  } catch (error) {
    console.warn('[editor] Orphan image cleanup skipped', error);
  }
}

async function deleteQuestion() {
  const index = currentIndex();
  if (index < 0) return;
  const question = state.quiz.questions[index];
  const ok = await confirmDialog({
    title: `ลบคำถามข้อ ${index + 1} ?`,
    message: 'คำถามนี้จะถูกลบออกจากชุดคำถามอย่างถาวร',
    confirmText: 'ลบคำถาม',
    cancelText: 'ยกเลิก',
    danger: true,
  });
  if (!ok) return;

  try {
    if (question.imageId) state.orphanImageIds.add(question.imageId);
    for (const id of question.optionImages || []) {
      if (id) state.orphanImageIds.add(id);
    }
    state.quiz.questions.splice(index, 1);
    const saved = await quizRepository.saveQuiz(state.quiz);
    state.quiz = saved;
    state.dirty = false;
    state.isNew = false;
    await cleanupOrphanImages();
    renderQuizCard();
    const next = state.quiz.questions[Math.min(index, state.quiz.questions.length - 1)];
    if (next) {
      await loadQuestion(next.id);
    } else {
      state.activeId = null;
      state.draft = null;
      renderQuestionList();
      showEmptyState();
      setSaveState('บันทึกแล้ว', false);
    }
    showToast('ลบคำถามแล้ว', 'info');
  } catch (error) {
    console.error('[editor] Delete question failed', error);
    showToast(error?.message || 'ลบคำถามไม่สำเร็จ', 'error');
  }
}

async function duplicateQuestion() {
  const index = currentIndex();
  if (index < 0) return;
  if (!(await guardUnsaved('ทำสำเนาคำถาม'))) return;
  try {
    const source = state.quiz.questions[index];
    const copy = {
      ...clone(source),
      id: uid('q'),
      text: `${source.text} (สำเนา)`,
    };
    state.quiz.questions.splice(index + 1, 0, copy);
    const saved = await quizRepository.saveQuiz(state.quiz);
    state.quiz = saved;
    state.dirty = false;
    renderQuizCard();
    await loadQuestion(copy.id);
    showToast('ทำสำเนาคำถามแล้ว', 'success', 2000);
  } catch (error) {
    console.error('[editor] Duplicate question failed', error);
    showToast(error?.message || 'ทำสำเนาไม่สำเร็จ', 'error');
  }
}

async function moveQuestion(id, direction) {
  const index = state.quiz.questions.findIndex((question) => question.id === id);
  if (index < 0) return;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= state.quiz.questions.length) return;
  const [moved] = state.quiz.questions.splice(index, 1);
  state.quiz.questions.splice(target, 0, moved);
  try {
    const saved = await quizRepository.saveQuiz(state.quiz);
    state.quiz = saved;
    renderQuizCard();
    renderQuestionList();
    if (!state.isNew && state.draft) {
      // Refresh the "question N of M" label without touching the draft.
      const newIndex = currentIndex();
      if (newIndex >= 0) {
        $('#questionEditorNumber').textContent = String(newIndex + 1).padStart(2, '0');
        $('#questionEditorSubtitle').textContent = `คำถามข้อ ${newIndex + 1} จาก ${state.quiz.questions.length}`;
      }
    }
    showToast('จัดลำดับคำถามแล้ว', 'success', 1600);
  } catch (error) {
    console.error('[editor] Reorder failed', error);
    showToast(error?.message || 'จัดลำดับไม่สำเร็จ', 'error');
  }
}

/* -------------------------------------------------------------------------- */
/* Add question / select                                                      */
/* -------------------------------------------------------------------------- */

async function addQuestion() {
  if (state.dirty && !(await guardUnsaved('เพิ่มคำถามใหม่'))) return;
  if (state.isNew) {
    // Already editing a blank question.
    $('#questionTextInput')?.focus();
    return;
  }
  renderQuizCard();
  await loadQuestion(null, { isNew: true });
  renderQuestionList();
}

async function selectQuestion(id) {
  if (state.isNew) {
    if (state.dirty && !(await guardUnsaved('เลือกคำถามอื่น'))) return;
    await discardDraftUploads();
    state.isNew = false;
    state.dirty = false;
  }
  if (id === state.activeId && !state.isNew) return;
  if (state.dirty && !(await guardUnsaved('เปลี่ยนคำถาม'))) return;
  await loadQuestion(id);
}

/* -------------------------------------------------------------------------- */
/* Image upload                                                               */
/* -------------------------------------------------------------------------- */

async function handleImageFile(file) {
  if (!file || !state.draft) return;
  if (!file.type.startsWith('image/')) {
    showToast('กรุณาเลือกไฟล์รูปภาพเท่านั้น', 'warning');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast('รูปภาพต้องมีขนาดไม่เกิน 5 MB', 'warning');
    return;
  }
  const button = $('#chooseImageButton');
  setButtonBusy(button, true, 'กำลังอัปโหลด…');
  try {
    const record = await imageStore.saveFile(file);
    if (state.draft.imageId) state.orphanImageIds.add(state.draft.imageId);
    state.draft.imageId = record.id;
    state.draft.image = '';
    state.unsavedUploadIds.add(record.id);
    markDirty();
    refreshImagePreview();
    showToast('อัปโหลดรูปภาพแล้ว อย่าลืมกดบันทึกคำถาม', 'success', 3200);
  } catch (error) {
    console.error('[editor] Upload failed', error);
    showToast(error?.message || 'อัปโหลดรูปภาพไม่สำเร็จ', 'error');
  } finally {
    setButtonBusy(button, false);
    if (els.imageInput) els.imageInput.value = '';
  }
}

async function handleOptionImageFile(file, index) {
  if (!file || !state.draft) return;
  if (!file.type.startsWith('image/')) {
    showToast('กรุณาเลือกไฟล์รูปภาพเท่านั้น', 'warning');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast('รูปภาพต้องมีขนาดไม่เกิน 5 MB', 'warning');
    return;
  }
  try {
    const record = await imageStore.saveFile(file);
    const images = [...(state.draft.optionImages || [])];
    while (images.length < state.draft.options.length) images.push('');
    const previous = images[index] || '';
    if (previous) {
      if (state.unsavedUploadIds.has(previous)) {
        state.unsavedUploadIds.delete(previous);
        imageStore.delete(previous).catch(() => {});
      } else {
        state.orphanImageIds.add(previous);
      }
    }
    images[index] = record.id;
    state.draft.optionImages = images;
    state.unsavedUploadIds.add(record.id);
    markDirty();
    renderOptionRows(
      [...els.options.querySelectorAll('[data-option-input]')].map((input) => input.value),
      normalizeChoiceIndices(
        [...els.options.querySelectorAll('input[name="correctOption"]:checked')].map((input) =>
          Number(input.value),
        ),
      ),
      images,
    );
    showToast('เพิ่มรูปตัวเลือกแล้ว อย่าลืมกดบันทึกคำถาม', 'success', 3200);
  } catch (error) {
    console.error('[editor] Option upload failed', error);
    showToast(error?.message || 'อัปโหลดรูปภาพไม่สำเร็จ', 'error');
  }
}

function hydrateOptionImageThumbs(optionImages = []) {
  els.options.querySelectorAll('[data-option-image-thumb]').forEach((thumb, index) => {
    const id = optionImages[index];
    const img = thumb.querySelector('[data-option-image-img]');
    if (!img || !id) return;
    imageStore
      .getURL(id)
      .then((url) => {
        if (url) img.src = url;
        else thumb.remove();
      })
      .catch(() => thumb.remove());
  });
}

function removeQuestionImage() {
  if (!state.draft) return;
  if (state.draft.imageId) {
    if (state.unsavedUploadIds.has(state.draft.imageId)) {
      state.unsavedUploadIds.delete(state.draft.imageId);
      imageStore.delete(state.draft.imageId).catch(() => {});
    } else {
      state.orphanImageIds.add(state.draft.imageId);
    }
  }
  state.draft.imageId = '';
  state.draft.image = '';
  state.imageUrl = '';
  markDirty();
  refreshImagePreview();
}

/* -------------------------------------------------------------------------- */
/* Preview                                                                    */
/* -------------------------------------------------------------------------- */

function previewMarkup(question) {
  const options = question.options || [];
  const correctSet = new Set(correctIndicesOf(question));
  return `
    <div class="preview-question__head">
      <span class="badge badge--primary">ตัวอย่างคำถาม</span>
      <span class="badge">${question.points || 0} คะแนน · ${question.timeLimit || 0} วินาที</span>
    </div>
    ${
      question.imageId || question.image
        ? `<div class="preview-question__media" data-preview-media><span class="muted" style="display:block;padding:20px">กำลังโหลดรูป…</span></div>`
        : ''
    }
    <h3>${escapeHTML(question.text || 'ยังไม่ได้กรอกคำถาม')}</h3>
    <div class="preview-answers">
      ${options
        .map(
          (option, index) => `
            <div class="preview-answer tone-${index}${correctSet.has(index) ? ' is-correct' : ''}">
              <span>${String.fromCharCode(65 + index)}</span>
              ${
                question.optionImages?.[index]
                  ? `<span class="preview-answer__thumb" data-option-image-id="${escapeHTML(question.optionImages[index])}"></span>`
                  : ''
              }
              ${escapeHTML(option || `ตัวเลือก ${String.fromCharCode(65 + index)}`)}
            </div>
          `,
        )
        .join('')}
    </div>
    ${
      question.explanation
        ? `<div class="preview-explanation"><strong>คำอธิบาย: </strong>${escapeHTML(
            question.explanation,
          )}</div>`
        : ''
    }
  `;
}

async function hydratePreviewImage(question, container) {
  const holder = container.querySelector('[data-preview-media]');
  if (!holder) return;
  try {
    let url = '';
    if (question.imageId) url = await imageStore.getURL(question.imageId);
    else url = question.image || '';
    if (url) holder.innerHTML = `<img src="${escapeHTML(url)}" alt="รูปภาพประกอบคำถาม" />`;
    else holder.remove();
  } catch {
    holder.remove();
  }
}

function hydratePreviewOptionThumbs(question, container) {
  if (!question?.optionImages) return;
  question.optionImages.forEach((id, index) => {
    if (!id) return;
    const holder = container.querySelector(`[data-option-image-id="${CSS.escape(id)}"]`);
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

function openPreview(questions, startIndex = 0, title = 'ตัวอย่างคำถาม') {
  const list = questions.filter(Boolean);
  if (!list.length) {
    showToast('ยังไม่มีคำถามให้แสดงตัวอย่าง', 'warning');
    return;
  }
  let index = Math.max(0, Math.min(startIndex, list.length - 1));
  const content = $('#previewQuestionContent');
  $('#previewModalTitle').textContent = title;

  const render = () => {
    const question = list[index];
    content.innerHTML = `
      ${previewMarkup(question)}
      ${
        list.length > 1
          ? `<div class="form-actions" style="justify-content: space-between; margin-top: 6px">
              <button class="btn btn--ghost btn--sm" type="button" data-preview-prev ${
                index === 0 ? 'disabled' : ''
              }>← ก่อนหน้า</button>
              <span class="muted" style="font-size: .72rem">ข้อ ${index + 1} / ${list.length}</span>
              <button class="btn btn--secondary btn--sm" type="button" data-preview-next ${
                index === list.length - 1 ? 'disabled' : ''
              }>ถัดไป →</button>
            </div>`
          : ''
      }
    `;
    hydratePreviewImage(question, content);
    hydratePreviewOptionThumbs(question, content);
  };

  content.onclick = (event) => {
    if (event.target.closest('[data-preview-prev]')) {
      index = Math.max(0, index - 1);
      render();
    } else if (event.target.closest('[data-preview-next]')) {
      index = Math.min(list.length - 1, index + 1);
      render();
    }
  };

  render();
  setModalOpen('previewModal', true);
}

function previewCurrentQuestion() {
  if (!state.draft) return;
  const result = collectDraft();
  if (!result.ok) return;
  const draft = { ...clone(state.draft), image: state.imageUrl || state.draft.image };
  // Keep the IndexedDB reference so preview can resolve uploaded images.
  openPreview([draft], 0, 'ตัวอย่างคำถาม');
}

function previewWholeQuiz() {
  if (!state.quiz?.questions?.length) {
    showToast('ชุดคำถามนี้ยังไม่มีคำถาม', 'warning');
    return;
  }
  openPreview(state.quiz.questions, Math.max(0, currentIndex()), 'ตัวอย่างชุดคำถาม');
}

/* -------------------------------------------------------------------------- */
/* Quiz metadata modal                                                        */
/* -------------------------------------------------------------------------- */

function openMetaModal() {
  const quiz = state.quiz;
  if (!quiz) return;
  $('#metaQuizTitle').value = quiz.title || '';
  $('#metaQuizDescription').value = quiz.description || '';
  $('#quizMetaError').hidden = true;
  const emojiInput =
    [...document.querySelectorAll('#metaEmojiSelect input')].find(
      (input) => input.value === quiz.emoji,
    ) || document.querySelector('#metaEmojiSelect input');
  if (emojiInput) emojiInput.checked = true;
  const themeInput =
    [...document.querySelectorAll('#metaThemeSelect input')].find(
      (input) => input.value === quiz.color,
    ) || document.querySelector('#metaThemeSelect input');
  if (themeInput) themeInput.checked = true;
  setModalOpen('quizMetaModal', true);
  window.setTimeout(() => $('#metaQuizTitle').focus(), 60);
}

async function saveMeta(event) {
  event.preventDefault();
  const quiz = state.quiz;
  if (!quiz) return;
  const title = $('#metaQuizTitle').value.trim();
  const description = $('#metaQuizDescription').value.trim();
  const emoji =
    document.querySelector('#metaEmojiSelect input:checked')?.value || quiz.emoji || '✨';
  const color =
    document.querySelector('#metaThemeSelect input:checked')?.value || quiz.color || 'violet';
  const errorBox = $('#quizMetaError');
  errorBox.hidden = true;
  if (title.length < 2) {
    errorBox.textContent = 'ชื่อชุดคำถามต้องมีอย่างน้อย 2 ตัวอักษร';
    errorBox.hidden = false;
    return;
  }
  try {
    const saved = await quizRepository.saveQuiz({ ...quiz, title, description, emoji, color });
    state.quiz = saved;
    renderQuizCard();
    setModalOpen('quizMetaModal', false);
    showToast('บันทึกข้อมูลชุดคำถามแล้ว', 'success');
  } catch (error) {
    console.error('[editor] Save meta failed', error);
    errorBox.textContent = error?.message || 'บันทึกไม่สำเร็จ';
    errorBox.hidden = false;
  }
}

/* -------------------------------------------------------------------------- */
/* Events                                                                     */
/* -------------------------------------------------------------------------- */

function bindEvents() {
  els.form?.addEventListener('submit', saveQuestion);

  els.form?.addEventListener('input', (event) => {
    if (event.target.closest('#optionEditorList')) return;
    markDirty();
  });
  els.form?.addEventListener('change', (event) => {
    if (event.target.closest('#optionEditorList')) return;
    markDirty();
  });

  els.options?.addEventListener('input', (event) => {
    if (event.target.matches('[data-option-input]')) markDirty();
  });
  els.options?.addEventListener('change', (event) => {
    if (event.target.matches('input[name="correctOption"]')) markDirty();
  });

  els.options?.addEventListener('click', (event) => {
    const remove = event.target.closest('[data-remove-option]');
    if (remove) {
      const row = remove.closest('.option-editor-row');
      const rows = [...els.options.querySelectorAll('.option-editor-row')];
      if (rows.length <= MIN_OPTIONS) return;
      const removedIndex = Number(row.dataset.optionIndex);
      const values = [...els.options.querySelectorAll('[data-option-input]')].map(
        (input) => input.value,
      );
      const optionImages = (state.draft?.optionImages || []).filter(
        (_, index) => index !== removedIndex,
      );
      const checked = normalizeChoiceIndices(
        [...els.options.querySelectorAll('input[name="correctOption"]:checked')].map((input) =>
          Number(input.value),
        ),
      );
      const nextValues = values.filter((_, index) => index !== removedIndex);
      const nextCorrect = checked
        .filter((index) => index !== removedIndex)
        .map((index) => (index > removedIndex ? index - 1 : index));
      renderOptionRows(nextValues, nextCorrect.length ? nextCorrect : [0], optionImages);
      markDirty();
    }
  });

  $('#addOptionButton')?.addEventListener('click', () => {
    const values = [...els.options.querySelectorAll('[data-option-input]')].map(
      (input) => input.value,
    );
    if (values.length >= MAX_OPTIONS) return;
    const correctIndices = normalizeChoiceIndices(
      [...els.options.querySelectorAll('input[name="correctOption"]:checked')].map((input) =>
        Number(input.value),
      ),
    );
    const optionImages = [...(state.draft?.optionImages || []), ''];
    renderOptionRows([...values, ''], correctIndices.length ? correctIndices : [0], optionImages);
    markDirty();
    const inputs = els.options.querySelectorAll('[data-option-input]');
    inputs[inputs.length - 1]?.focus();
  });

  // Option image upload / remove.
  els.options?.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-option-image-btn]');
    const rm = event.target.closest('[data-option-image-remove]');
    const row = event.target.closest('.option-editor-row');
    if (!row) return;
    const index = Number(row.dataset.optionIndex);
    if (btn) {
      row.querySelector('[data-option-image-input]')?.click();
      return;
    }
    if (rm) {
      const images = [...(state.draft?.optionImages || [])];
      const oldId = images[index] || '';
      if (oldId && state.unsavedUploadIds.has(oldId)) {
        state.unsavedUploadIds.delete(oldId);
        imageStore.delete(oldId).catch(() => {});
      } else if (oldId) {
        state.orphanImageIds.add(oldId);
      }
      images[index] = '';
      state.draft.optionImages = images;
      renderOptionRows(
        [...els.options.querySelectorAll('[data-option-input]')].map((input) => input.value),
        normalizeChoiceIndices(
          [...els.options.querySelectorAll('input[name="correctOption"]:checked')].map((input) =>
            Number(input.value),
          ),
        ),
        images,
      );
      markDirty();
    }
  });

  els.options?.addEventListener('change', (event) => {
    const input = event.target.closest('[data-option-image-input]');
    if (!input) return;
    const row = input.closest('.option-editor-row');
    if (!row) return;
    const index = Number(row.dataset.optionIndex);
    const [file] = input.files || [];
    input.value = '';
    if (file) void handleOptionImageFile(file, index);
  });

  $('#chooseImageButton')?.addEventListener('click', () => els.imageInput?.click());
  els.imageInput?.addEventListener('change', (event) => {
    const [file] = event.target.files || [];
    if (file) void handleImageFile(file);
  });
  $('#removeImageButton')?.addEventListener('click', removeQuestionImage);

  els.uploader?.addEventListener('dragover', (event) => {
    event.preventDefault();
    els.uploader.classList.add('is-dragging');
  });
  els.uploader?.addEventListener('dragleave', () => {
    els.uploader.classList.remove('is-dragging');
  });
  els.uploader?.addEventListener('drop', (event) => {
    event.preventDefault();
    els.uploader.classList.remove('is-dragging');
    const [file] = event.dataTransfer?.files || [];
    if (file) void handleImageFile(file);
  });

  $('#addQuestionButton')?.addEventListener('click', () => void addQuestion());
  document.querySelectorAll('[data-add-question]').forEach((button) => {
    button.addEventListener('click', () => void addQuestion());
  });

  els.list?.addEventListener('click', (event) => {
    const moveButton = event.target.closest('[data-move]');
    if (moveButton) {
      event.stopPropagation();
      const item = moveButton.closest('[data-question-id]');
      if (item?.dataset.questionId) {
        void moveQuestion(item.dataset.questionId, moveButton.dataset.move);
      }
      return;
    }
    const item = event.target.closest('[data-question-id]');
    if (!item) return;
    const id = item.dataset.questionId;
    if (id === '__new__') return;
    void selectQuestion(id);
  });

  els.list?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const item = event.target.closest('[data-question-id]');
    if (!item || event.target.closest('button')) return;
    event.preventDefault();
    if (item.dataset.questionId !== '__new__') void selectQuestion(item.dataset.questionId);
  });

  $('#duplicateQuestionButton')?.addEventListener('click', () => void duplicateQuestion());
  $('#deleteQuestionButton')?.addEventListener('click', () => void deleteQuestion());

  $('#resetQuestionButton')?.addEventListener('click', async () => {
    if (state.isNew) {
      if (!(await guardUnsaved('ยกเลิกคำถามใหม่'))) return;
      await discardDraftUploads();
      state.isNew = false;
      state.dirty = false;
      const first = state.quiz.questions[0];
      if (first) await loadQuestion(first.id);
      else {
        state.activeId = null;
        state.draft = null;
        renderQuestionList();
        showEmptyState();
      }
      return;
    }
    if (!state.dirty) {
      showToast('ไม่มีการแก้ไขที่ต้องยกเลิก', 'info', 1800);
      return;
    }
    const ok = await confirmDialog({
      title: 'ยกเลิกการแก้ไข?',
      message: 'การแก้ไขทั้งหมดในคำถามข้อนี้จะถูกทิ้ง และกลับไปใช้ข้อมูลที่บันทึกไว้',
      confirmText: 'ยกเลิกการแก้ไข',
      cancelText: 'แก้ไขต่อ',
      danger: true,
    });
    if (!ok) return;
    await loadQuestion(state.activeId);
  });

  $('#previewQuestionButton')?.addEventListener('click', previewCurrentQuestion);
  $('#previewQuizButton')?.addEventListener('click', previewWholeQuiz);
  $('#editQuizMetaButton')?.addEventListener('click', openMetaModal);
  $('#quizMetaForm')?.addEventListener('submit', saveMeta);

  document.addEventListener('click', (event) => {
    const closeButton = event.target.closest('[data-close-modal]');
    if (closeButton) closeModal(closeButton.dataset.closeModal);
    if (event.target.classList?.contains('modal-backdrop')) {
      event.target.hidden = true;
      document.body.classList.remove('is-locked');
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop').forEach((modal) => {
        modal.hidden = true;
      });
      document.body.classList.remove('is-locked');
    }
  });

  $('#editorPlayButton')?.addEventListener('click', (event) => {
    if (!state.quiz?.questions?.length) {
      event.preventDefault();
      showToast('เพิ่มคำถามอย่างน้อย 1 ข้อก่อนเปิดเล่น', 'warning');
      return;
    }
    if (state.dirty) {
      event.preventDefault();
      void (async () => {
        const ok = await confirmDialog({
          title: 'ยังมีการแก้ไขที่ไม่ถูกบันทึก',
          message: 'หากเปิดเล่นตอนนี้ การแก้ไขล่าสุดจะไม่ถูกนำไปใช้ ต้องการบันทึกก่อนหรือไม่',
          confirmText: 'เปิดเล่นเลย',
          cancelText: 'กลับไปบันทึก',
          danger: true,
        });
        if (ok) window.location.href = $('#editorPlayButton').href;
      })();
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  });
}

function reindexOptions() {
  const rows = [...els.options.querySelectorAll('.option-editor-row')];
  rows.forEach((row, index) => {
    row.dataset.optionIndex = String(index);
    const letter = row.querySelector('.option-editor-row__letter');
    if (letter) {
      letter.textContent = String.fromCharCode(65 + index);
      letter.className = `option-editor-row__letter tone-${index}`;
    }
    const checkbox = row.querySelector('input[name="correctOption"]');
    if (checkbox) checkbox.value = String(index);
    const input = row.querySelector('[data-option-input]');
    if (input) {
      input.placeholder = `ตัวเลือก ${String.fromCharCode(65 + index)}`;
      input.setAttribute('aria-label', `ตัวเลือก ${String.fromCharCode(65 + index)}`);
    }
    const remove = row.querySelector('[data-remove-option]');
    if (remove) remove.disabled = rows.length <= MIN_OPTIONS;
  });
  $('#addOptionButton').disabled = rows.length >= MAX_OPTIONS;
}

/* -------------------------------------------------------------------------- */
/* Init                                                                       */
/* -------------------------------------------------------------------------- */

async function init() {
  bindEvents();

  const quizId = readQueryParam('quiz');
  if (!quizId) {
    showToast('ไม่พบชุดคำถามที่ต้องการแก้ไข กำลังกลับไปหน้า Admin', 'warning');
    window.setTimeout(() => {
      window.location.href = 'admin.html';
    }, 900);
    return;
  }

  try {
    const quiz = await quizRepository.getQuiz(quizId);
    if (!quiz) {
      $('#editorQuizTitle').textContent = 'ไม่พบชุดคำถาม';
      els.empty.innerHTML = `
        <div class="editor-empty__icon">🔍</div>
        <h2>ไม่พบชุดคำถามนี้</h2>
        <p>ชุดคำถามอาจถูกลบไปแล้ว หรือลิงก์ไม่ถูกต้อง</p>
        <a class="btn btn--primary" href="admin.html">กลับไปหน้า Admin</a>
      `;
      return;
    }
    quiz.questions ||= [];
    state.quiz = quiz;
    renderQuizCard();
    renderQuestionList();

    if (quiz.questions.length) {
      await loadQuestion(quiz.questions[0].id);
    } else {
      showEmptyState();
    }
    setSaveState('บันทึกแล้ว', false);
  } catch (error) {
    console.error('[editor] Initialization failed', error);
    $('#editorQuizTitle').textContent = 'เกิดข้อผิดพลาด';
    els.empty.innerHTML = `
      <div class="editor-empty__icon">⚠️</div>
      <h2>เปิดหน้าคำถามไม่สำเร็จ</h2>
      <p>${escapeHTML(error?.message || 'เกิดข้อผิดพลาด')}</p>
      <a class="btn btn--secondary" href="admin.html">กลับไปหน้า Admin</a>
    `;
  }
}

let started = false;

function startEditor() {
  if (started) return;
  started = true;
  init().catch((error) => {
    console.error('[editor] Initialization failed', error);
    showToast(error?.message || 'เปิดหน้าคำถามไม่สำเร็จ', 'error', 5000);
  });
}

if (guardAdminPage()) startEditor();
document.addEventListener('admin:unlocked', startEditor);
