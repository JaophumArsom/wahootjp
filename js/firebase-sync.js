/**
 * Firebase communication adapter
 * -----------------------------------------------------------------------------
 * Drop-in replacement for BroadcastChannelAdapter/LocalStorageBusAdapter that
 * routes the very same message envelopes through Firebase Realtime Database.
 *
 * Every client publishes to a shared `bus/messages` node; each client filters
 * by `pin` and `target` exactly like the local adapters (the page handlers
 * already do this). Messages older than the connect time are ignored so a
 * reconnect does not replay stale events. Old messages are pruned periodically
 * to keep the node small.
 */

import { firebaseConfig, isFirebaseEnabled } from './firebase-config.js';

const SDK_VERSION = '10.12.2';
const SDK_BASE = `https://www.gstatic.com/firebasejs/${SDK_VERSION}`;
const BUS_PATH = 'bus/messages';
const MESSAGE_TTL_MS = 1000 * 60 * 60 * 2; // keep 2 hours of messages
const CLEANUP_INTERVAL_MS = 1000 * 60 * 10;

let appPromise = null;
let dbPromise = null;

function randomId() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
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

async function loadDatabase() {
  if (!dbPromise) {
    dbPromise = (async () => {
      const app = await loadApp();
      const { getDatabase } = await import(`${SDK_BASE}/firebase-database.js`);
      return getDatabase(app);
    })();
  }
  return dbPromise;
}

export class FirebaseSyncAdapter {
  constructor() {
    this.instanceId = randomId();
    this.handlers = new Set();
    this.db = null;
    this.startedAt = Date.now();
    this._unsubscribe = null;
    this._cleanupTimer = null;
    this._onMessage = this._onMessage.bind(this);
  }

  async connect() {
    if (!isFirebaseEnabled()) {
      throw new Error('Firebase ยังไม่ถูกตั้งค่า (กรุณากรอก js/firebase-config.js)');
    }
    this.db = await loadDatabase();
    const { ref, onChildAdded, query, orderByChild, startAt } = await import(
      `${SDK_BASE}/firebase-database.js`
    );
    // Only receive messages created after we connected (with a small clock-skew
    // tolerance) so a subscribe never replays the whole history.
    const busRef = query(
      ref(this.db, BUS_PATH),
      orderByChild('fbAt'),
      startAt(this.startedAt - 5000),
    );
    this._unsubscribe = onChildAdded(busRef, (snapshot) => {
      const message = snapshot.val();
      if (message) this._onMessage(message);
    });
    this._cleanupTimer = setInterval(() => this._prune(), CLEANUP_INTERVAL_MS);
    void this._prune();
  }

  _onMessage(message) {
    if (!message || message.from === this.instanceId) return;
    // Ignore anything that existed before we connected (replay on subscribe).
    if (typeof message.sentAt === 'number' && message.sentAt < this.startedAt - 5000) return;
    this.handlers.forEach((handler) => {
      try {
        Promise.resolve(handler(message)).catch((error) => {
          console.error('[sync] Message handler failed', error);
        });
      } catch (error) {
        console.error('[sync] Message handler failed', error);
      }
    });
  }

  async send(message) {
    if (!this.db) throw new Error('ยังไม่ได้เชื่อมต่อช่องทางสื่อสาร');
    const { ref, push } = await import(`${SDK_BASE}/firebase-database.js`);
    await push(
      ref(this.db, BUS_PATH),
      stripUndefined({
        ...message,
        from: this.instanceId,
        fbAt: Date.now(),
      }),
    );
  }

  subscribe(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  async _prune() {
    try {
      const { ref, get, remove } = await import(`${SDK_BASE}/firebase-database.js`);
      const snapshot = await get(ref(this.db, BUS_PATH));
      const value = snapshot.val();
      if (!value) return;
      const cutoff = Date.now() - MESSAGE_TTL_MS;
      const stale = Object.entries(value)
        .filter(([, message]) => (message?.fbAt || message?.sentAt || 0) < cutoff)
        .map(([key]) => key);
      await Promise.all(stale.map((key) => remove(ref(this.db, `${BUS_PATH}/${key}`))));
    } catch (error) {
      console.warn('[sync] Firebase prune skipped', error);
    }
  }

  close() {
    if (this._unsubscribe) {
      this._unsubscribe();
      this._unsubscribe = null;
    }
    if (this._cleanupTimer) {
      clearInterval(this._cleanupTimer);
      this._cleanupTimer = null;
    }
    this.handlers.clear();
    this.db = null;
  }
}