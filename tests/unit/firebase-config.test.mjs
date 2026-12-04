import test from 'node:test';
import assert from 'node:assert/strict';

import { isFirebaseEnabled } from '../../js/firebase-config.js';
import { FirebaseSyncAdapter } from '../../js/firebase-sync.js';
import {
  FirebaseGameRepository,
  FirebaseImageStore,
  FirebaseQuizRepository,
} from '../../js/firebase-storage.js';
import {
  createGameRepository,
  createImageStore,
  createQuizRepository,
} from '../../js/storage.js';

test('isFirebaseEnabled returns a boolean (config-driven)', () => {
  assert.equal(typeof isFirebaseEnabled(), 'boolean');
});

test('Firebase adapters are importable constructors', () => {
  assert.equal(typeof FirebaseSyncAdapter, 'function');
  assert.equal(typeof FirebaseQuizRepository, 'function');
  assert.equal(typeof FirebaseGameRepository, 'function');
  assert.equal(typeof FirebaseImageStore, 'function');
});

test('storage factories are exported and callable', () => {
  assert.equal(typeof createQuizRepository, 'function');
  assert.equal(typeof createGameRepository, 'function');
  assert.equal(typeof createImageStore, 'function');
});