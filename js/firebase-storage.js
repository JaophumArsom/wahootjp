/**
 * Firebase storage adapters
 * -----------------------------------------------------------------------------
 * Remote replacements for LocalStorageAdapter-backed repositories and the
 * IndexedDB ImageStore. They expose the exact same public methods, so the game
 * engine and UI do not change. Quizzes/games live in Realtime Database; image
 * blobs live in Firebase Storage and are served via download URLs.
 */

import { firebaseConfig, isFirebaseEnabled } from './firebase-config.js';

const SDK_VERSION = '10.12.2';
const SDK_BASE = `https://www.gstatic.com/firebasejs/${SDK_VERSION}`;
const QUIZZES_PATH = 'quizzes';
const GAMES_PATH = 'games';
const IMAGES_PATH = 'images';

let appPromise = null;
let dbPromise = null;
let storagePromise = null;

function uid(prefix = 'id') {
  const random =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return `${prefix}_${random}`;
}

async function loadApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const { initializeApp, getApps } = await import(`${SDK_BASE}/firebase-app.js`);
      if (getApps().length) return getApps()[0];
      return initializeApp(firebaseConfig);
    })();
  }
  return appPromise;
}

async function loadDb() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const app = await loadApp();
      const { getDatabase } = await import(`${SDK_BASE}/firebase-database.js`);
      return getDatabase(app);
    })();
  }
  return dbPromise;
}

async function loadStorage() {
  if (!storagePromise) {
    storagePromise = (async () => {
      const app = await loadApp();
      const { getStorage } = await import(`${SDK_BASE}/firebase-storage.js`);
      return getStorage(app);
    })();
  }
  return storagePromise;
}

function toArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return Object.values(value);
}

/** Recursively drop `undefined` values (Realtime Database rejects them). */
function stripUndefined(value) {
  if (Array.isArray(value)) {
    return value.map((item) => {
      const clean = stripUndefined(item);
      return clean === undefined ? null : clean;
    });
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) continue;
      out[key] = stripUndefined(item);
    }
    return out;
  }
  return value;
}

/* -------------------------------------------------------------------------- */
/* Quiz repository                                                             */
/* -------------------------------------------------------------------------- */

export class FirebaseQuizRepository {
  constructor() {
    this.ready = (async () => {
      const [db, { ref, get, set, remove }] = await Promise.all([
        loadDb(),
        import(`${SDK_BASE}/firebase-database.js`),
      ]);
      this._db = db;
      this._ref = ref;
      this._get = get;
      this._set = set;
      this._remove = remove;
    })();
  }

  async listQuizzes() {
    await this.ready;
    const snapshot = await this._get(this._ref(this._db, QUIZZES_PATH));
    return toArray(snapshot.val()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async getQuiz(id) {
    await this.ready;
    const snapshot = await this._get(this._ref(this._db, `${QUIZZES_PATH}/${id}`));
    return snapshot.val() || null;
  }

  async saveQuiz(quiz) {
    if (!quiz?.id) throw new Error('ไม่พบรหัสชุดคำถาม');
    await this.ready;
    const record = {
      ...quiz,
      updatedAt: Date.now(),
      createdAt: quiz.createdAt || Date.now(),
    };
    await this._set(
      this._ref(this._db, `${QUIZZES_PATH}/${record.id}`),
      stripUndefined(record),
    );
    return record;
  }

  async createQuiz({ title, description = '', emoji = '✨', color = 'violet' } = {}) {
    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) throw new Error('กรุณาระบุชื่อชุดคำถาม');
    const quiz = {
      id: uid('quiz'),
      title: cleanTitle,
      description: String(description || '').trim(),
      emoji,
      color,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      questions: [],
    };
    await this.saveQuiz(quiz);
    return quiz;
  }

  async deleteQuiz(id) {
    await this.ready;
    const quiz = await this.getQuiz(id);
    if (!quiz) return false;
    await this._remove(this._ref(this._db, `${QUIZZES_PATH}/${id}`));
    return true;
  }

  async duplicateQuiz(id) {
    const quiz = await this.getQuiz(id);
    if (!quiz) throw new Error('ไม่พบชุดคำถามที่ต้องการทำสำเนา');
    const copy = {
      ...structuredClone(quiz),
      id: uid('quiz'),
      title: `${quiz.title} (สำเนา)`,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      questions: (quiz.questions || []).map((question) => ({
        ...structuredClone(question),
        id: uid('q'),
      })),
    };
    await this.saveQuiz(copy);
    return copy;
  }

  async countQuestions() {
    const quizzes = await this.listQuizzes();
    return quizzes.reduce((total, quiz) => total + (quiz.questions?.length || 0), 0);
  }
}

/* -------------------------------------------------------------------------- */
/* Game repository                                                             */
/* -------------------------------------------------------------------------- */

export class FirebaseGameRepository {
  constructor() {
    this.ready = (async () => {
      const [db, { ref, get, set, remove }] = await Promise.all([
        loadDb(),
        import(`${SDK_BASE}/firebase-database.js`),
      ]);
      this._db = db;
      this._ref = ref;
      this._get = get;
      this._set = set;
      this._remove = remove;
    })();
  }

  async listGames() {
    await this.ready;
    const snapshot = await this._get(this._ref(this._db, GAMES_PATH));
    const value = snapshot.val();
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  async getGame(pin) {
    await this.ready;
    const snapshot = await this._get(this._ref(this._db, `${GAMES_PATH}/${pin}`));
    return snapshot.val() || null;
  }

  async saveGame(game) {
    if (!game?.pin) throw new Error('ไม่พบ PIN ของห้อง');
    await this.ready;
    await this._set(
      this._ref(this._db, `${GAMES_PATH}/${game.pin}`),
      stripUndefined(game),
    );
    return game;
  }

  async deleteGame(pin) {
    await this.ready;
    const game = await this.getGame(pin);
    if (!game) return false;
    await this._remove(this._ref(this._db, `${GAMES_PATH}/${pin}`));
    return true;
  }

  async listActiveGames() {
    const games = await this.listGames();
    const cutoff = Date.now() - 1000 * 60 * 60 * 12;
    return Object.values(games)
      .filter((game) => game?.updatedAt >= cutoff && game.status !== 'ended')
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async generateUniquePin() {
    const games = await this.listGames();
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const values = new Uint32Array(1);
      crypto.getRandomValues(values);
      const pin = String(100000 + (values[0] % 900000));
      if (!games[pin]) return pin;
    }
    throw new Error('ไม่สามารถสร้าง PIN ห้องใหม่ได้ กรุณาลองอีกครั้ง');
  }

  async pruneOldGames() {
    await this.ready;
    const games = await this.listGames();
    const cutoff = Date.now() - 1000 * 60 * 60 * 24;
    await Promise.all(
      Object.entries(games)
        .filter(([, game]) => !game?.updatedAt || game.updatedAt < cutoff)
        .map(([pin]) => this._remove(this._ref(this._db, `${GAMES_PATH}/${pin}`))),
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Firebase Storage image store                                                */
/* -------------------------------------------------------------------------- */

export class FirebaseImageStore {
  constructor() {
    this.urlCache = new Map();
    this.ready = (async () => {
      const [storage, { ref, uploadBytes, getDownloadURL, deleteObject, listAll }] =
        await Promise.all([
          loadStorage(),
          import(`${SDK_BASE}/firebase-storage.js`),
        ]);
      this._storage = storage;
      this._ref = ref;
      this._uploadBytes = uploadBytes;
      this._getDownloadURL = getDownloadURL;
      this._deleteObject = deleteObject;
      this._listAll = listAll;
    })();
  }

  async saveFile(file) {
    if (!(file instanceof File) && !(file instanceof Blob)) {
      throw new Error('ไฟล์รูปภาพไม่ถูกต้อง');
    }
    if (!file.type.startsWith('image/')) {
      throw new Error('กรุณาเลือกไฟล์รูปภาพเท่านั้น');
    }
    if (file.size > 5 * 1024 * 1024) {
      throw new Error('รูปภาพต้องมีขนาดไม่เกิน 5 MB');
    }
    await this.ready;
    const id = uid('img');
    const storageRef = this._ref(this._storage, `${IMAGES_PATH}/${id}`);
    await this._uploadBytes(storageRef, file, { contentType: file.type });
    return { id, name: file.name || 'image', type: file.type, size: file.size };
  }

  async get(id) {
    if (!id) return null;
    return { id };
  }

  async getURL(id) {
    if (!id) return '';
    if (this.urlCache.has(id)) return this.urlCache.get(id);
    try {
      await this.ready;
      const url = await this._getDownloadURL(this._ref(this._storage, `${IMAGES_PATH}/${id}`));
      this.urlCache.set(id, url);
      return url;
    } catch (error) {
      console.error('[images] Unable to load image', id, error);
      return '';
    }
  }

  async delete(id) {
    if (!id) return;
    await this.ready;
    await this._deleteObject(this._ref(this._storage, `${IMAGES_PATH}/${id}`));
    this.urlCache.delete(id);
  }

  async listIds() {
    await this.ready;
    const result = await this._listAll(this._ref(this._storage, IMAGES_PATH));
    return result.items.map((item) => item.name);
  }

  async count() {
    await this.ready;
    const result = await this._listAll(this._ref(this._storage, IMAGES_PATH));
    return result.items.length;
  }
}