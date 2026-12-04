/**
 * Firebase configuration
 * -----------------------------------------------------------------------------
 * When these values are present the app automatically switches from local
 * (BroadcastChannel/LocalStorage/IndexedDB) to Firebase (Realtime Database +
 * Storage) so people can play together from different devices.
 *
 * Clear the values (or set apiKey/databaseURL to '') to go back to local mode.
 *
 * The Firebase web config is NOT a secret — security is enforced by your
 * database/storage rules (see FIREBASE.md).
 */

export const firebaseConfig = {
  apiKey: 'AIzaSyA_kOZiXXmGS8utotAFeEPalEvOF9NaAo0',
  authDomain: 'wahootjp.firebaseapp.com',
  databaseURL: 'https://wahootjp-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'wahootjp',
  storageBucket: 'wahootjp.firebasestorage.app',
  messagingSenderId: '955074071810',
  appId: '1:955074071810:web:0c31799406b8c04690461b',
  measurementId: 'G-Z49NL0VWNG',
};

/** True only when enough config is present to use Firebase. */
export function isFirebaseEnabled() {
  if (forceLocalMode()) return false;
  return Boolean(firebaseConfig.apiKey && firebaseConfig.databaseURL);
}

/**
 * Escape hatch that forces local mode even when Firebase is configured.
 * Set ?mode=local (or ?local=1) in the URL, or localStorage key
 * `qb_force_local_v1` = '1'. The E2E suite uses this to run offline.
 */
function forceLocalMode() {
  try {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'local' || params.get('local') === '1') return true;
    if (window.localStorage?.getItem('qb_force_local_v1') === '1') return true;
  } catch {
    /* ignore (private mode / SSR) */
  }
  return false;
}