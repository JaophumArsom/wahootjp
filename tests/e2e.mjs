/**
 * End-to-end checks for Wahoot By พี่ภูมิ Local.
 *
 * Prerequisites:
 *   1. npm install
 *   2. npx playwright install chromium
 *   3. npm run serve (in another terminal, from the project root)
 *   4. npm run test:e2e
 *
 * Override the target server with BASE_URL=http://127.0.0.1:4173 if needed.
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const BASE = process.env.BASE_URL || 'http://127.0.0.1:4173';
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==',
  'base64',
);

const FIXTURE_QUIZ_ID = 'quiz_fixture';
const FIXTURE_QUIZ = {
  id: FIXTURE_QUIZ_ID,
  title: 'ชุดทดสอบ E2E',
  description: 'สร้างจาก automated test ไม่ใช่ข้อมูลตัวอย่างในแอป',
  emoji: '🧪',
  color: 'violet',
  createdAt: Date.now() - 60_000,
  updatedAt: Date.now() - 60_000,
  questions: [
    {
      id: 'q_fixture_1',
      text: 'ข้อใดเป็นดาวเคราะห์? (เลือกได้หลายข้อ)',
      image: '',
      options: ['ดาวพุธ', 'ดวงอาทิตย์', 'โลก', 'ดวงจันทร์'],
      correctIndices: [0, 2],
      correctIndex: 0,
      timeLimit: 20,
      points: 1000,
      explanation: 'ดาวพุธและโลกเป็นดาวเคราะห์',
    },
    {
      id: 'q_fixture_2',
      text: 'ข้อใดเป็นสัตว์เลี้ยงลูกด้วยนม?',
      image: '',
      options: ['ปลา', 'โลมา', 'กบ', 'นก'],
      correctIndices: [1],
      correctIndex: 1,
      timeLimit: 20,
      points: 1000,
      explanation: 'โลมาเป็นสัตว์เลี้ยงลูกด้วยนม',
    },
    {
      id: 'q_fixture_3',
      text: 'ข้อสามจากชุดทดสอบ?',
      image: '',
      options: ['คำตอบ A', 'คำตอบ B'],
      correctIndices: [0],
      correctIndex: 0,
      timeLimit: 20,
      points: 1000,
      explanation: 'คำตอบ A ถูกต้อง',
    },
    {
      id: 'q_fixture_4',
      text: 'ข้อสี่จากชุดทดสอบ?',
      image: '',
      options: ['คำตอบ A', 'คำตอบ B'],
      correctIndices: [1],
      correctIndex: 1,
      timeLimit: 20,
      points: 1000,
      explanation: 'คำตอบ B ถูกต้อง',
    },
  ],
};

/** Seed a quiz using the same storage key the app uses. */
async function useFixture(context) {
  await context.addInitScript((fixture) => {
    if (!localStorage.getItem('qb_quizzes_v1')) {
      localStorage.setItem('qb_quizzes_v1', JSON.stringify([fixture]));
    }
  }, FIXTURE_QUIZ);
}

const browser = await chromium.launch({
  headless: true,
  // Optional escape hatch for CI images that already ship a Chromium binary.
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const failures = [];

function watch(page, label, errors) {
  page.on('pageerror', (error) => errors.push(`[${label}] ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`[${label}] ${message.text()}`);
  });
}

async function open(context, path, errors, label) {
  const page = await context.newPage();
  watch(page, label, errors);
  await page.goto(`${BASE}${path}`, { waitUntil: 'networkidle' });
  return page;
}

async function createRoom(host, { auto = false, speed = false, navigate = true } = {}) {
  if (navigate) await host.goto(`${BASE}/host.html`, { waitUntil: 'networkidle' });
  await unlockHost(host);
  if (auto) await host.locator('label.select-card', { hasText: 'Automatic' }).click();
  if (speed) await host.locator('label.select-card', { hasText: 'Speed-Based' }).click();
  await host.click('#createGameButton');
  await host.waitForSelector('#lobbyView:not([hidden])');
  await host.waitForTimeout(700); // allow the lobby entrance animation to settle
  return (await host.locator('#lobbyPin').textContent()).replace(/\s/g, '');
}

async function joinRoom(page, pin, name, { avatarImage = false } = {}) {
  await page.goto(`${BASE}/player.html?pin=${pin}`, { waitUntil: 'networkidle' });
  await page.fill('#joinName', name);
  if (avatarImage) {
    await page.setInputFiles('[data-avatar-file]', {
      name: 'avatar.png',
      mimeType: 'image/png',
      buffer: PNG_1PX,
    });
    await page.waitForSelector('[data-avatar-preview] .avatar--image img', { timeout: 8_000 });
  }
  await page.click('#joinButton');
  await page.waitForSelector('#waitingView:not([hidden])', { timeout: 10_000 });
}

async function joinFromEntry(page, pin, name, emoji = '') {
  await page.goto(`${BASE}/index.html`, { waitUntil: 'networkidle' });
  await page.fill('#entryPin', pin);
  await page.fill('#entryName', name);
  if (emoji) await page.locator(`[data-avatar-emoji="${emoji}"]`).click();
  await page.click('#entryJoinButton');
  await page.waitForURL(/player\.html\?/, { timeout: 10_000 });
  await page.waitForSelector('#waitingView:not([hidden])', { timeout: 15_000 });
}

async function unlockAdmin(page) {
  await page.waitForSelector('#adminLockForm', { state: 'attached', timeout: 10_000 });
  if (await page.locator('#adminLock').isVisible()) {
    // Wrong PIN stays locked and shows an error.
    await page.fill('#adminPinInput', '00000000');
    await page.click('#adminLockForm button[type="submit"]');
    await page.waitForSelector('#adminLockError:not([hidden])', { timeout: 5_000 });
    assert.match(await page.locator('#adminLockError').textContent(), /PIN/);

    await page.fill('#adminPinInput', '11223344');
    await page.click('#adminLockForm button[type="submit"]');
  }
  await page.waitForSelector('#adminLock', { state: 'hidden', timeout: 10_000 });
  await page.waitForSelector('#quizGrid .quiz-card, #quizGrid .admin-empty', { timeout: 15_000 });
}

async function unlockHost(page) {
  await page.waitForSelector('#adminLockForm', { state: 'attached', timeout: 10_000 });
  if (await page.locator('#adminLock').isVisible()) {
    await page.fill('#adminPinInput', '11223344');
    await page.click('#adminLockForm button[type="submit"]');
  }
  await page.waitForSelector('#adminLock', { state: 'hidden', timeout: 10_000 });
  await page.waitForSelector('#setupView:not([hidden]), #lobbyView:not([hidden]), #gameView:not([hidden]), #resultView:not([hidden])', {
    timeout: 15_000,
  });
}

async function answer(page, ...indices) {
  for (const index of indices) {
    await page.locator(`#playerStage [data-answer-index="${index}"]`).click();
  }
  await page.locator('#playerStage [data-submit-answer]').click();
}

async function run(name, fn) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 } });
  // Force local mode so the suite never touches the real Firebase project.
  await context.addInitScript(() => {
    try {
      localStorage.setItem('qb_force_local_v1', '1');
    } catch {
      /* ignore */
    }
  });
  const errors = [];
  try {
    await fn(context, errors);
    assert.deepEqual(errors, [], `browser errors:\n${errors.join('\n')}`);
    console.log(`✓ ${name}`);
  } catch (error) {
    failures.push({ name, error });
    console.error(`✗ ${name}\n  ${error.message}`);
    if (errors.length) console.error(errors.map((line) => `  ${line}`).join('\n'));
  } finally {
    await context.close();
  }
}

/* -------------------------------------------------------------------------- */
/* 1. Pages, admin dashboard and editor                                       */
/* -------------------------------------------------------------------------- */

await run('entry page, empty first run, admin PIN gate and editor fixtures', async (context, errors) => {
  const entry = await open(context, '/index.html', errors, 'entry');
  await entry.waitForSelector('#entryForm');
  assert.ok(await entry.locator('#entryPin').isVisible());
  assert.ok(await entry.locator('#entryName').isVisible());
  await entry.fill('#entryPin', '123');
  await entry.fill('#entryName', 'ผู้ทดสอบ');
  await entry.click('#entryJoinButton');
  await entry.waitForSelector('#entryError:not([hidden])');
  assert.match(await entry.locator('#entryError').textContent(), /6 หลัก/);
  assert.ok(await entry.locator('#entryAvatarPicker .avatar-picker').isVisible());
  assert.ok(await entry.locator('.entry-admin-link').isVisible());
  await entry.click('.entry-admin-link');
  await entry.waitForURL(/admin\.html/, { timeout: 10_000 });
  await entry.waitForSelector('#adminLockForm', { state: 'attached' });
  assert.ok(await entry.locator('#adminLock').isVisible(), 'admin link should reach the PIN gate');
  await entry.close();

  // Editor is protected by the same PIN gate in a fresh tab.
  const editorLock = await open(context, '/editor.html?quiz=quiz_missing', errors, 'editor-lock');
  await editorLock.waitForSelector('#adminLockForm');
  assert.ok(await editorLock.locator('#adminLock').isVisible());
  await editorLock.close();

  // Host (room creation) is admin-only too.
  const hostLock = await open(context, '/host.html', errors, 'host-lock');
  await hostLock.waitForSelector('#adminLockForm');
  assert.ok(await hostLock.locator('#adminLock').isVisible());
  await hostLock.close();

  // First run is empty: no built-in sample quizzes.
  const admin = await open(context, '/admin.html', errors, 'admin');
  await unlockAdmin(admin);
  assert.equal(await admin.locator('#quizGrid .quiz-card').count(), 0, 'first run should not seed quizzes');
  assert.ok(await admin.locator('#quizGrid .admin-empty').isVisible(), 'admin should show an empty state');
  assert.equal((await admin.locator('#statQuizCount').textContent()).trim(), '0');

  // Seed a test fixture programmatically, then reload the dashboard.
  await admin.evaluate((fixture) => {
    localStorage.setItem('qb_quizzes_v1', JSON.stringify([fixture]));
  }, FIXTURE_QUIZ);
  await admin.reload({ waitUntil: 'networkidle' });
  await admin.waitForSelector('#quizGrid .quiz-card', { timeout: 10_000 });
  const cards = await admin.locator('#quizGrid .quiz-card').count();
  assert.equal(cards, 1);
  assert.equal((await admin.locator('#statQuizCount').textContent()).trim(), String(cards));

  // Host is embedded in the same admin workspace and reuses the PIN unlock.
  await admin.locator('[data-open-host]').first().click();
  await admin.waitForSelector('#hostView:not([hidden])');
  const adminHostFrame = admin.frameLocator('#hostFrame');
  await adminHostFrame
    .locator('#setupView:not([hidden])')
    .waitFor({ timeout: 15_000 });
  assert.equal(
    await adminHostFrame.locator('#adminLock').isVisible(),
    false,
    'embedded host should share the admin unlock',
  );
  await admin.click('[data-admin-view="dashboard"]');
  await admin.waitForSelector('#overview:not([hidden])');

  // A refresh in the same tab keeps the sessionStorage unlock.
  await admin.reload({ waitUntil: 'networkidle' });
  await admin.waitForSelector('#quizGrid .quiz-card', { timeout: 10_000 });
  assert.equal(await admin.locator('#adminLock').isVisible(), false);

  // Preview modal from the admin dashboard.
  await admin.locator('[data-quiz-action="preview"]').first().click();
  await admin.waitForSelector('#previewQuizModal:not([hidden])');
  assert.ok((await admin.locator('#previewQuizContent').textContent()).length > 10);
  const next = admin.locator('#previewQuizModal [data-preview-next]');
  if (await next.isEnabled()) {
    const before = await admin.locator('#previewQuizContent').textContent();
    await next.click();
    assert.notEqual(await admin.locator('#previewQuizContent').textContent(), before);
  }
  await admin.click('#previewQuizModal [data-close-modal]');

  // Navigating in the same tab keeps the sessionStorage unlock.
  const editor = admin;
  await editor.goto(`${BASE}/editor.html?quiz=${FIXTURE_QUIZ_ID}`, { waitUntil: 'networkidle' });
  await editor.waitForSelector('#questionEditorPanel:not([hidden])');
  assert.equal(await editor.locator('#editorQuestionList .editor-question-item').count(), 4);
});

/* -------------------------------------------------------------------------- */
/* 2. Host controlled game, standard scoring, refresh recovery                */
/* -------------------------------------------------------------------------- */

await run('host + player tabs, answers, reveal, leaderboard, result', async (context, errors) => {
  await useFixture(context);
  const host = await open(context, '/host.html', errors, 'host');
  await unlockHost(host);
  // The first question has two correct options (Mercury 0 + Earth 2); players pick one.
  await host.evaluate(() => {
    const key = 'qb_quizzes_v1';
    const quizzes = JSON.parse(localStorage.getItem(key) || '[]');
    const quiz = quizzes.find((item) => item.id === 'quiz_fixture');
    if (quiz) {
      quiz.questions[0].correctIndices = [0, 2];
      quiz.questions[0].correctIndex = 0;
    }
    localStorage.setItem(key, JSON.stringify(quizzes));
  });
  const pin = await createRoom(host);

  const p1 = await open(context, '/index.html', errors, 'player-1');
  const p2 = await open(context, '/player.html', errors, 'player-2');
  await joinFromEntry(p1, pin, 'ผู้เล่นหนึ่ง', '🦊');
  await joinRoom(p2, pin, 'ผู้เล่นสอง', { avatarImage: true });
  assert.match((await p1.locator('#waitingAvatar').textContent()).trim(), /🦊/);
  assert.equal(await p2.locator('#waitingAvatar .avatar--image img').count(), 1);
  await host.bringToFront();
  await host.waitForFunction(() => document.querySelector('#lobbyPlayerBadge')?.textContent?.includes('2'));
  assert.equal(await host.locator('#lobbyPlayers .avatar--emoji').count(), 1);
  assert.equal(await host.locator('#lobbyPlayers .avatar--image img').count(), 1);

  // Duplicate nicknames are rejected.
  const p3 = await open(context, `/player.html?pin=${pin}`, errors, 'player-3');
  await p3.fill('#joinName', 'ผู้เล่นหนึ่ง');
  await p3.click('#joinButton');
  await p3.waitForSelector('#joinError:not([hidden])', { timeout: 10_000 });
  assert.match(await p3.locator('#joinError').textContent(), /ถูกใช้/);
  await p3.close();

  await host.click('#startGameButton');
  await host.waitForSelector('#hostStage .host-question', { timeout: 15_000 });
  await p1.waitForSelector('.player-question-card', { timeout: 15_000 });

  const playerTones = await p1.$$eval('.player-answer', (nodes) =>
    nodes.map((node) => getComputedStyle(node).backgroundColor),
  );
  assert.equal(new Set(playerTones).size, playerTones.length, 'player answers should be colour-coded');
  const hostTones = await host.$$eval('.host-answer', (nodes) =>
    nodes.map((node) => getComputedStyle(node).backgroundColor),
  );
  assert.equal(new Set(hostTones).size, hostTones.length, 'host answers should be colour-coded');

  await p1.bringToFront();
  await answer(p1, 0);
  await p1.waitForSelector('.answer-sent-note--success', { timeout: 8_000 });

  await host.bringToFront();
  await host.click('[data-host-action="reveal"]');
  await host.waitForSelector('.reveal-banner', { timeout: 8_000 });
  await p1.waitForSelector('.player-reveal-banner', { timeout: 8_000 });
  const revealText = await host.locator('.reveal-banner').textContent();
  assert.match(revealText, /ดาวพุธ/);
  assert.match(revealText, /โลก/);
  assert.equal(await p1.locator('.player-answer.is-correct').count(), 2);

  await host.click('[data-host-action="leaderboard"]');
  await host.waitForSelector('.stage-leaderboard', { timeout: 8_000 });
  await p1.waitForSelector('.player-leaderboard', { timeout: 8_000 });
  assert.equal(
    await p1.locator('.player-leaderboard .leaderboard-row').first().evaluate((el) => getComputedStyle(el).display),
    'flex',
    'player leaderboard rows lost their shared styles',
  );
  assert.ok((await host.locator('.stage-leaderboard .avatar--emoji').count()) >= 1);
  assert.ok((await host.locator('.stage-leaderboard .avatar--image img').count()) >= 1);
  assert.ok((await p1.locator('.player-leaderboard .avatar--emoji').count()) >= 1);

  await host.click('[data-host-action="next"]');
  await host.waitForSelector('#hostStage .host-question', { timeout: 10_000 });
  await p1.waitForSelector('.player-question-card', { timeout: 10_000 });
  await p1.bringToFront();
  await answer(p1, 1);
  await p1.waitForSelector('.answer-sent-note--success', { timeout: 8_000 });

  await host.bringToFront();
  await host.click('[data-host-action="reveal"]');
  await host.waitForSelector('.reveal-banner', { timeout: 8_000 });
  assert.equal((await p1.locator('#playerScore').textContent()).replace(/,/g, ''), '2000');

  // Refresh recovery while the result view is active.
  await host.click('#endGameButton');
  await host.waitForSelector('.confirm-backdrop');
  await host.click('[data-confirm-ok]');
  await host.waitForSelector('#resultView:not([hidden])', { timeout: 8_000 });
  await p1.waitForSelector('#resultView:not([hidden])', { timeout: 8_000 });
  assert.match(await p1.locator('#playerResultRank').textContent(), /1/);
  assert.equal(await p1.locator('#playerResultAvatar .avatar--emoji').count(), 1);
  assert.ok((await host.locator('#resultView .result-player-cell .avatar--image img').count()) >= 1);
  await p1.reload({ waitUntil: 'networkidle' });
  await p1.waitForSelector('#resultView:not([hidden])', { timeout: 10_000 });
  assert.equal((await p1.locator('#playerResultScore').textContent()).replace(/,/g, ''), '2000');
});

/* -------------------------------------------------------------------------- */
/* 3. Automatic mode + speed scoring                                          */
/* -------------------------------------------------------------------------- */

await run('automatic mode advances itself and speed scoring rewards fast answers', async (context, errors) => {
  await useFixture(context);
  // Shorten the first fixture question so the automatic flow finishes quickly.
  const setup = await open(context, '/index.html', errors, 'setup');
  await setup.evaluate(() => {
    const key = 'qb_quizzes_v1';
    const quizzes = JSON.parse(localStorage.getItem(key) || '[]');
    const quiz = quizzes.find((item) => item.id === 'quiz_fixture');
    if (quiz) quiz.questions[0].timeLimit = 5;
    localStorage.setItem(key, JSON.stringify(quizzes));
  });
  await setup.close();

  const host = await open(context, '/host.html', errors, 'host');
  const pin = await createRoom(host, { auto: true, speed: true });
  const p1 = await open(context, '/player.html', errors, 'fast-player');
  const p2 = await open(context, '/player.html', errors, 'slow-player');
  await joinRoom(p1, pin, 'ผู้เล่นเร็ว');
  await joinRoom(p2, pin, 'ผู้เล่นช้า');

  await host.bringToFront();
  await host.click('#startGameButton');
  await p1.waitForSelector('.player-question-card', { timeout: 15_000 });
  await p2.waitForSelector('.player-question-card', { timeout: 15_000 });

  await p1.bringToFront();
  await answer(p1, 0);
  await p2.waitForTimeout(1_400);
  await p2.bringToFront();
  await answer(p2, 0);
  await p1.waitForSelector('.answer-sent-note--success', { timeout: 8_000 });
  await p2.waitForSelector('.answer-sent-note--success', { timeout: 8_000 });

  // No host click: the engine reveals and advances on its own.
  await p1.waitForSelector('.player-reveal-banner', { timeout: 15_000 });
  await host.waitForSelector('.reveal-banner', { timeout: 15_000 });
  const fast = Number((await p1.locator('#playerScore').textContent()).replace(/,/g, ''));
  const slow = Number((await p2.locator('#playerScore').textContent()).replace(/,/g, ''));
  assert.ok(fast > slow && slow > 0, `speed scores wrong: fast=${fast}, slow=${slow}`);

  await p1.waitForSelector('.player-leaderboard', { timeout: 15_000 });
  await p1.waitForSelector('.player-question-card', { timeout: 15_000 });

  await host.bringToFront();
  await host.click('#endGameButton');
  await host.waitForSelector('.confirm-backdrop');
  await host.click('[data-confirm-ok]');
  await host.waitForSelector('#resultView:not([hidden])', { timeout: 10_000 });
  await p1.waitForSelector('#resultView:not([hidden])', { timeout: 10_000 });
  assert.equal((await p1.locator('#playerResultScore').textContent()).replace(/,/g, ''), String(fast));
});

/* -------------------------------------------------------------------------- */
/* 4. Admin/editor CRUD, image upload and IndexedDB cleanup                    */
/* -------------------------------------------------------------------------- */

await run('editor creates, edits, reorders, previews and deletes a quiz with an image', async (context, errors) => {
  const admin = await open(context, '/admin.html', errors, 'admin');
  await unlockAdmin(admin);
  const initialCount = await admin.locator('#quizGrid .quiz-card').count();

  await admin.locator('.admin-topbar [data-create-quiz]').click();
  await admin.waitForSelector('#quizModal:not([hidden])');
  await admin.fill('#quizTitleInput', 'ชุดทดสอบระบบ');
  await admin.fill('#quizDescriptionInput', 'สร้างจาก automated test');
  await admin.click('#quizSubmitButton');
  await admin.waitForURL(/editor\.html\?quiz=/, { timeout: 10_000 });
  await admin.waitForSelector('#editorEmpty:not([hidden])', { timeout: 10_000 });

  // First question with image and custom scoring settings.
  await admin.locator('[data-add-question]').click();
  await admin.waitForSelector('#questionEditorPanel:not([hidden])');
  await admin.fill('#questionTextInput', 'คำถามจากระบบทดสอบ?');
  const options = admin.locator('#optionEditorList [data-option-input]');
  await options.nth(0).fill('ตัวเลือก ก');
  await options.nth(1).fill('ตัวเลือก ข');
  await admin.click('#addOptionButton');
  await options.nth(2).fill('ตัวเลือก ค');
  // Give the first option its own image.
  await admin.locator('#optionEditorList [data-option-image-input]').nth(0).setInputFiles({
    name: 'option.png',
    mimeType: 'image/png',
    buffer: PNG_1PX,
  });
  await admin.waitForSelector('#optionEditorList [data-option-image-thumb] img', { timeout: 8_000 });
  const correctBoxes = admin.locator('#optionEditorList input[name="correctOption"]');
  await correctBoxes.nth(0).uncheck({ force: true });
  await correctBoxes.nth(1).check({ force: true });
  await correctBoxes.nth(2).check({ force: true });
  await admin.fill('#questionTimeInput', '10');
  await admin.fill('#questionPointsInput', '500');
  await admin.fill('#questionExplanationInput', 'คำอธิบายทดสอบ');
  await admin.setInputFiles('#questionImageInput', { name: 'pixel.png', mimeType: 'image/png', buffer: PNG_1PX });
  await admin.waitForSelector('#imagePreview img', { timeout: 8_000 });
  assert.match(await admin.locator('#imagePreview img').getAttribute('src'), /^blob:/);
  await admin.click('#saveQuestionButton');
  await admin.waitForFunction(() => document.querySelector('#editorSaveState')?.textContent.includes('บันทึกแล้ว'));

  const stored = await admin.evaluate(() => {
    const quizzes = JSON.parse(localStorage.getItem('qb_quizzes_v1') || '[]');
    const quiz = quizzes.find((item) => item.title === 'ชุดทดสอบระบบ');
    if (!quiz) return null;
    return {
      count: quiz.questions.length,
      correctIndex: quiz.questions[0].correctIndex,
      correctIndices: quiz.questions[0].correctIndices,
      imageId: quiz.questions[0].imageId,
      optionImageId: quiz.questions[0].optionImages?.[0] || '',
      points: quiz.questions[0].points,
    };
  });
  assert.equal(stored?.count, 1);
  assert.equal(stored?.correctIndex, 1);
  assert.deepEqual(stored?.correctIndices, [1, 2]);
  assert.match(stored?.imageId || '', /^img_/);
  assert.match(stored?.optionImageId || '', /^img_/, 'option image should be saved');
  assert.equal(stored?.points, 500);

  // Reload keeps the question and image.
  await admin.reload({ waitUntil: 'networkidle' });
  await admin.waitForSelector('#questionEditorPanel:not([hidden])');
  assert.equal(await admin.locator('#questionTextInput').inputValue(), 'คำถามจากระบบทดสอบ?');
  await admin.waitForSelector('#imagePreview img', { timeout: 8_000 });

  // Preview modal shows the option image too.
  await admin.click('#previewQuestionButton');
  await admin.waitForSelector('#previewModal:not([hidden])');
  assert.match(await admin.locator('#previewQuestionContent').textContent(), /คำถามจากระบบทดสอบ/);
  assert.equal(await admin.locator('#previewQuestionContent .preview-answer.is-correct').count(), 2);
  await admin.waitForSelector('#previewQuestionContent img', { timeout: 8_000 });
  await admin.waitForFunction(
    () => [...document.querySelectorAll('#previewQuestionContent .preview-answer__thumb')]
      .some((thumb) => thumb.classList.contains('is-loaded')),
    null,
    { timeout: 8_000 },
  );
  await admin.click('#previewModal [data-close-modal]');

  // Add a second question and move it above the first.
  await admin.click('#addQuestionButton');
  await admin.waitForFunction(
    () => !document.querySelector('#questionEditorPanel').hidden &&
      document.querySelector('#questionEditorNumber').textContent === '+',
  );
  await admin.fill('#questionTextInput', 'คำถามข้อสองของระบบ');
  await admin.locator('#optionEditorList [data-option-input]').nth(0).fill('ใช่');
  await admin.locator('#optionEditorList [data-option-input]').nth(1).fill('ไม่ใช่');
  await admin.click('#saveQuestionButton');
  await admin.waitForFunction(() => document.querySelector('#editorSaveState')?.textContent.includes('บันทึกแล้ว'));
  await admin.waitForFunction(() => document.querySelectorAll('#editorQuestionList .editor-question-item').length === 2);
  await admin.locator('#editorQuestionList .editor-question-item').nth(1).locator('[data-move="up"]').click();
  await admin.waitForFunction(() => {
    const first = document.querySelector('#editorQuestionList .editor-question-item__body strong');
    return first?.textContent?.includes('คำถามข้อสอง');
  });

  // Rename the quiz.
  await admin.click('#editQuizMetaButton');
  await admin.waitForSelector('#quizMetaModal:not([hidden])');
  await admin.fill('#metaQuizTitle', 'ชุดทดสอบระบบ (แก้ไข)');
  await admin.click('#quizMetaForm button[type="submit"]');
  await admin.waitForFunction(() => document.querySelector('#editorQuizTitle')?.textContent.includes('(แก้ไข)'));

  // Back to admin: duplicate, delete the copy, delete the original.
  await admin.goto(`${BASE}/admin.html`, { waitUntil: 'networkidle' });
  await admin.waitForSelector('#quizGrid .quiz-card');
  assert.equal(await admin.locator('#quizGrid .quiz-card').count(), initialCount + 1);

  await admin.locator('.quiz-card', { hasText: 'ชุดทดสอบระบบ (แก้ไข)' })
    .locator('[data-quiz-action="duplicate"]').click();
  await admin.waitForFunction(() =>
    [...document.querySelectorAll('#quizGrid .quiz-card h3')].some((h) => h.textContent.includes('สำเนา')));
  await admin.locator('.quiz-card', { hasText: '(สำเนา)' }).locator('[data-quiz-action="delete"]').click();
  await admin.waitForSelector('.confirm-backdrop');
  await admin.click('[data-confirm-ok]');
  await admin.waitForFunction(() =>
    ![...document.querySelectorAll('#quizGrid .quiz-card h3')].some((h) => h.textContent.includes('สำเนา')));

  await admin.locator('.quiz-card', { hasText: 'ชุดทดสอบระบบ (แก้ไข)' })
    .locator('[data-quiz-action="delete"]').click();
  await admin.waitForSelector('.confirm-backdrop');
  await admin.click('[data-confirm-ok]');
  await admin.waitForFunction(
    (count) => document.querySelectorAll('#quizGrid .quiz-card').length === count,
    initialCount,
  );

  // The uploaded image should be pruned from IndexedDB once the quiz is gone.
  await admin.waitForFunction(() => document.querySelector('#statImages')?.textContent === '0', null, { timeout: 8_000 });
});

await browser.close();

if (failures.length) {
  console.error(`\n${failures.length} end-to-end check(s) failed.`);
  process.exitCode = 1;
} else {
  console.log('\nAll end-to-end checks passed.');
}
