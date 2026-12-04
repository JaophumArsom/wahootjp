/**
 * Communication adapters.
 * -----------------------------------------------------------------------------
 * Local multiplayer uses BroadcastChannel with a localStorage-event fallback.
 * When Firebase is configured (js/firebase-config.js) a Realtime Database
 * adapter is used instead, so the same message envelopes travel between
 * devices. All adapters expose the same tiny interface so the UI and game
 * engine never change.
 */

import { isFirebaseEnabled } from './firebase-config.js';
import { FirebaseSyncAdapter } from './firebase-sync.js';

export const PROTOCOL_VERSION = 1;
export const CHANNEL_NAME = 'quizbattle_local_v1';
export const FALLBACK_BUS_KEY = 'qb_broadcast_bus_v1';

export const EVENTS = Object.freeze({
  JOIN_REQUEST: 'JOIN_REQUEST',
  REJOIN: 'REJOIN',
  JOIN_ACCEPTED: 'JOIN_ACCEPTED',
  JOIN_REJECTED: 'JOIN_REJECTED',
  PLAYER_ANSWER: 'PLAYER_ANSWER',
  ANSWER_ACCEPTED: 'ANSWER_ACCEPTED',
  ANSWER_REJECTED: 'ANSWER_REJECTED',
  HEARTBEAT: 'HEARTBEAT',
  PLAYER_LEAVE: 'PLAYER_LEAVE',
  REQUEST_STATE: 'REQUEST_STATE',
  STATE: 'STATE',
  ROOM_CLOSED: 'ROOM_CLOSED',
  NOTICE: 'NOTICE',
});

function randomId() {
  if (crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

export class BroadcastChannelAdapter {
  constructor(channelName = CHANNEL_NAME) {
    this.channelName = channelName;
    this.instanceId = randomId();
    this.channel = null;
    this.handlers = new Set();
    this.onMessage = this.onMessage.bind(this);
  }

  async connect() {
    if (!('BroadcastChannel' in window)) {
      throw new Error('BroadcastChannel ไม่พร้อมใช้งาน');
    }
    this.channel = new BroadcastChannel(this.channelName);
    this.channel.addEventListener('message', this.onMessage);
  }

  onMessage(event) {
    const message = event.data;
    if (!message || message.from === this.instanceId) return;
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
    if (!this.channel) throw new Error('ยังไม่ได้เชื่อมต่อช่องทางสื่อสาร');
    this.channel.postMessage({ ...message, from: this.instanceId });
  }

  subscribe(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close() {
    if (this.channel) {
      this.channel.removeEventListener('message', this.onMessage);
      this.channel.close();
      this.channel = null;
    }
    this.handlers.clear();
  }
}

/**
 * Fallback for browsers without BroadcastChannel. `storage` events are only
 * delivered to *other* tabs, which is exactly what local multiplayer needs.
 */
export class LocalStorageBusAdapter {
  constructor(busKey = FALLBACK_BUS_KEY) {
    this.busKey = busKey;
    this.instanceId = randomId();
    this.handlers = new Set();
    this.onStorage = this.onStorage.bind(this);
    this.connected = false;
  }

  async connect() {
    if (!window.localStorage) throw new Error('LocalStorage ไม่พร้อมใช้งาน');
    window.addEventListener('storage', this.onStorage);
    this.connected = true;
  }

  onStorage(event) {
    if (event.key !== this.busKey || !event.newValue) return;
    let message;
    try {
      message = JSON.parse(event.newValue);
    } catch {
      return;
    }
    if (!message || message.from === this.instanceId) return;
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
    if (!this.connected) throw new Error('ยังไม่ได้เชื่อมต่อช่องทางสื่อสาร');
    localStorage.setItem(
      this.busKey,
      JSON.stringify({ ...message, from: this.instanceId, fallbackAt: Date.now() }),
    );
  }

  subscribe(handler) {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  close() {
    window.removeEventListener('storage', this.onStorage);
    this.handlers.clear();
    this.connected = false;
  }
}

/** Create the best available communication adapter. */
export async function createCommunicationAdapter(options = {}) {
  if (isFirebaseEnabled()) {
    const firebaseAdapter = new FirebaseSyncAdapter();
    await firebaseAdapter.connect();
    return firebaseAdapter;
  }
  let adapter;
  if ('BroadcastChannel' in window) {
    adapter = new BroadcastChannelAdapter(options.channelName);
    try {
      await adapter.connect();
      return adapter;
    } catch (error) {
      console.warn('[sync] BroadcastChannel failed, using storage events', error);
      adapter.close();
    }
  }
  adapter = new LocalStorageBusAdapter(options.fallbackKey);
  await adapter.connect();
  return adapter;
}

/**
 * Thin envelope builder shared by pages. Kept separate from the adapter so a
 * remote transport can serialize messages differently in the future.
 */
export function makeMessage({ type, pin, payload = null, target = null }) {
  return {
    protocol: PROTOCOL_VERSION,
    id: randomId(),
    type,
    pin: pin ? String(pin) : null,
    target,
    payload,
    sentAt: Date.now(),
  };
}

export async function sendEvent(adapter, type, { pin, payload, target } = {}) {
  await adapter.send(makeMessage({ type, pin, payload, target }));
}

/** Allow either a token target or a broadcast to everyone in the room. */
export function isForMe(message, token) {
  return !message.target || message.target === token;
}
