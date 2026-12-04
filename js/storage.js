/**
 * Storage layer
 * -----------------------------------------------------------------------------
 * Every persistence concern lives here behind small adapters so the local
 * version can later be replaced by Firebase/Supabase without touching the game
 * engine or the UI. Nothing else in the app reads localStorage directly except
 * the deliberately tiny per-tab session helpers at the bottom of this file.
 *
 * When Firebase is configured (js/firebase-config.js) the create* factories
 * below return the remote adapters; otherwise the local ones are used.
 */

import { isFirebaseEnabled } from './firebase-config.js';
import {
  FirebaseGameRepository,
  FirebaseImageStore,
  FirebaseQuizRepository,
} from './firebase-storage.js';

export const KEYS = Object.freeze({
  quizzes: 'quizzes_v1',
  games: 'games_v1',
});

export function uid(prefix = 'id') {
  const random =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return `${prefix}_${random}`;
}

/** A replaceable key/value driver. Swap this class for a remote adapter later. */
export class LocalStorageAdapter {
  constructor(storage = window.localStorage, prefix = 'qb_') {
    this.storage = storage;
    this.prefix = prefix;
  }

  _key(key) {
    return `${this.prefix}${key}`;
  }

  async get(key, fallback = null) {
    try {
      const raw = this.storage.getItem(this._key(key));
      if (raw === null) return fallback;
      return JSON.parse(raw);
    } catch (error) {
      console.error('[storage] Unable to read', key, error);
      return fallback;
    }
  }

  async set(key, value) {
    try {
      this.storage.setItem(this._key(key), JSON.stringify(value));
      return true;
    } catch (error) {
      if (error?.name === 'QuotaExceededError') {
        throw new Error('พื้นที่จัดเก็บเต็ม กรุณาลบชุดคำถามหรือรูปภาพบางส่วน');
      }
      throw error;
    }
  }

  async remove(key) {
    this.storage.removeItem(this._key(key));
  }

  async keys() {
    const keys = [];
    for (let i = 0; i < this.storage.length; i += 1) {
      const key = this.storage.key(i);
      if (key?.startsWith(this.prefix)) keys.push(key.slice(this.prefix.length));
    }
    return keys;
  }
}

/* -------------------------------------------------------------------------- */
/* Quiz repository                                                             */
/* -------------------------------------------------------------------------- */

export class QuizRepository {
  constructor(adapter = new LocalStorageAdapter()) {
    this.adapter = adapter;
  }

  async listQuizzes() {
    const quizzes = await this.adapter.get(KEYS.quizzes, []);
    return Array.isArray(quizzes) ? quizzes : [];
  }

  async getQuiz(id) {
    const quizzes = await this.listQuizzes();
    return quizzes.find((quiz) => quiz.id === id) || null;
  }

  async saveQuiz(quiz) {
    if (!quiz?.id) throw new Error('ไม่พบรหัสชุดคำถาม');
    const quizzes = await this.listQuizzes();
    const index = quizzes.findIndex((item) => item.id === quiz.id);
    const record = {
      ...quiz,
      updatedAt: Date.now(),
      createdAt: quiz.createdAt || Date.now(),
    };
    if (index >= 0) quizzes[index] = record;
    else quizzes.unshift(record);
    await this.adapter.set(KEYS.quizzes, quizzes);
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
    const quizzes = await this.listQuizzes();
    const next = quizzes.filter((quiz) => quiz.id !== id);
    if (next.length === quizzes.length) return false;
    await this.adapter.set(KEYS.quizzes, next);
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

export class GameRepository {
  constructor(adapter = new LocalStorageAdapter()) {
    this.adapter = adapter;
  }

  async listGames() {
    const games = await this.adapter.get(KEYS.games, {});
    return games && typeof games === 'object' && !Array.isArray(games) ? games : {};
  }

  async getGame(pin) {
    const games = await this.listGames();
    return games[String(pin)] || null;
  }

  async saveGame(game) {
    if (!game?.pin) throw new Error('ไม่พบ PIN ของห้อง');
    const games = await this.listGames();
    games[String(game.pin)] = game;
    await this.adapter.set(KEYS.games, games);
    return game;
  }

  async deleteGame(pin) {
    const games = await this.listGames();
    if (!games[String(pin)]) return false;
    delete games[String(pin)];
    await this.adapter.set(KEYS.games, games);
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
    const games = await this.listGames();
    const cutoff = Date.now() - 1000 * 60 * 60 * 24;
    let changed = false;
    for (const [pin, game] of Object.entries(games)) {
      if (!game?.updatedAt || game.updatedAt < cutoff) {
        delete games[pin];
        changed = true;
      }
    }
    if (changed) await this.adapter.set(KEYS.games, games);
  }
}

/* -------------------------------------------------------------------------- */
/* IndexedDB image store                                                       */
/* -------------------------------------------------------------------------- */

const IMAGE_DB_NAME = 'quizbattle_images';
const IMAGE_STORE_NAME = 'images';
const IMAGE_DB_VERSION = 1;

export class ImageStore {
  constructor() {
    this.dbPromise = null;
    this.urlCache = new Map();
  }

  async _open() {
    if (!('indexedDB' in window)) {
      throw new Error('เบราว์เซอร์นี้ไม่รองรับ IndexedDB จึงไม่สามารถเก็บรูปภาพได้');
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(IMAGE_DB_NAME, IMAGE_DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(IMAGE_STORE_NAME)) {
            db.createObjectStore(IMAGE_STORE_NAME, { keyPath: 'id' });
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error('เปิดคลังรูปภาพไม่สำเร็จ'));
      });
    }
    return this.dbPromise;
  }

  async _transaction(mode, executor) {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IMAGE_STORE_NAME, mode);
      const store = tx.objectStore(IMAGE_STORE_NAME);
      let result;
      try {
        result = executor(store);
      } catch (error) {
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('ดำเนินการกับคลังรูปภาพไม่สำเร็จ'));
      tx.onabort = () => reject(tx.error || new Error('ยกเลิกการจัดเก็บรูปภาพ'));
    });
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
    const record = {
      id: uid('img'),
      name: file.name || 'image',
      type: file.type,
      size: file.size,
      blob: file,
      createdAt: Date.now(),
    };
    const db = await this._open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IMAGE_STORE_NAME, 'readwrite');
      tx.objectStore(IMAGE_STORE_NAME).put(record);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('บันทึกรูปภาพไม่สำเร็จ'));
    });
    return { id: record.id, name: record.name, type: record.type, size: record.size };
  }

  async get(id) {
    if (!id) return null;
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IMAGE_STORE_NAME, 'readonly');
      const request = tx.objectStore(IMAGE_STORE_NAME).get(id);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('โหลดรูปภาพไม่สำเร็จ'));
    });
  }

  async getURL(id) {
    if (!id) return '';
    if (this.urlCache.has(id)) return this.urlCache.get(id);
    try {
      const record = await this.get(id);
      if (!record?.blob) return '';
      const url = URL.createObjectURL(record.blob);
      this.urlCache.set(id, url);
      return url;
    } catch (error) {
      console.error('[images] Unable to load image', id, error);
      return '';
    }
  }

  async delete(id) {
    if (!id) return;
    const db = await this._open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IMAGE_STORE_NAME, 'readwrite');
      tx.objectStore(IMAGE_STORE_NAME).delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('ลบรูปภาพไม่สำเร็จ'));
    });
    const cached = this.urlCache.get(id);
    if (cached) URL.revokeObjectURL(cached);
    this.urlCache.delete(id);
  }

  async listIds() {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IMAGE_STORE_NAME, 'readonly');
      const request = tx.objectStore(IMAGE_STORE_NAME).getAllKeys();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('อ่านรายการรูปภาพไม่สำเร็จ'));
    });
  }

  async count() {
    const db = await this._open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IMAGE_STORE_NAME, 'readonly');
      const request = tx.objectStore(IMAGE_STORE_NAME).count();
      request.onsuccess = () => resolve(request.result || 0);
      request.onerror = () => reject(request.error || new Error('นับจำนวนรูปภาพไม่สำเร็จ'));
    });
  }

  async prune(usedIds = new Set()) {
    const ids = await this.listIds();
    await Promise.all(ids.filter((id) => !usedIds.has(id)).map((id) => this.delete(id)));
  }
}

/* -------------------------------------------------------------------------- */
/* Adapter factories (local by default, Firebase when configured)              */
/* -------------------------------------------------------------------------- */

export function createQuizRepository() {
  return isFirebaseEnabled() ? new FirebaseQuizRepository() : new QuizRepository();
}

export function createGameRepository() {
  return isFirebaseEnabled() ? new FirebaseGameRepository() : new GameRepository();
}

export function createImageStore() {
  return isFirebaseEnabled() ? new FirebaseImageStore() : new ImageStore();
}

/** Resolve either a bundled asset path or an IndexedDB image reference. */
export async function resolveQuestionImage(question, imageStore) {
  if (!question) return '';
  if (question.imageId) return imageStore.getURL(question.imageId);
  return question.image || '';
}

/** Collect custom image IDs referenced by quizzes or game snapshots. */
export async function collectUsedImageIds(quizRepository, gameRepository) {
  const used = new Set();
  const addQuestion = (question) => {
    if (!question) return;
    if (question.imageId) used.add(question.imageId);
    for (const id of question.optionImages || []) {
      if (id) used.add(id);
    }
  };
  const quizzes = await quizRepository.listQuizzes();
  for (const quiz of quizzes) {
    for (const question of quiz.questions || []) addQuestion(question);
  }
  const games = await gameRepository.listGames();
  for (const game of Object.values(games)) {
    for (const question of game.quiz?.questions || []) addQuestion(question);
  }
  return used;
}

/* -------------------------------------------------------------------------- */
/* Per-tab session helpers (sessionStorage survives refresh, not new tabs)     */
/* -------------------------------------------------------------------------- */

const SESSION_KEYS = {
  player: 'qb_player_session_v1',
  host: 'qb_host_session_v1',
};

function readSession(storage, key) {
  try {
    const raw = storage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeSession(storage, key, value) {
  if (value) storage.setItem(key, JSON.stringify(value));
  else storage.removeItem(key);
}

export const playerSession = {
  read() {
    return readSession(sessionStorage, SESSION_KEYS.player);
  },
  write(value) {
    writeSession(sessionStorage, SESSION_KEYS.player, value);
  },
  clear() {
    writeSession(sessionStorage, SESSION_KEYS.player, null);
  },
};

export const hostSession = {
  read() {
    return readSession(sessionStorage, SESSION_KEYS.host);
  },
  write(value) {
    writeSession(sessionStorage, SESSION_KEYS.host, value);
  },
  clear() {
    writeSession(sessionStorage, SESSION_KEYS.host, null);
  },
};

export const preferences = {
  getLastName() {
    try {
      return localStorage.getItem('qb_last_name_v1') || '';
    } catch {
      return '';
    }
  },
  setLastName(name) {
    try {
      localStorage.setItem('qb_last_name_v1', String(name || '').slice(0, 20));
    } catch {
      /* Non-critical preference. */
    }
  },
};
