import { useEffect, useSyncExternalStore } from 'react';
import { getAvatar, AVATAR_UPDATED_EVENT } from '../utils/avatarStorage.js';

// One shared copy of the logged-in user's saved profile picture for every component that shows it.
//
// Several ProfileMenu instances can be on screen at once (the global one and one inside a page header). They all read
// this store, so the picture is fetched once, not once per instance. The rules:
//   - nothing is requested unless the user is signed in (`userKey` is set)
//   - a picture is fetched again only when it changed (the 'trustweave-avatar-updated' event), when another user signs
//     in, or when the tab becomes visible again and the last check is older than REFRESH_AFTER_MS
//   - after a failure (server down, database unavailable) no new attempt is made for FAILURE_COOLDOWN_MS, the default
//     avatar is shown, and the failure is logged once until a request succeeds again
//   - object URLs are revoked when they are replaced, so no memory is leaked

const REFRESH_AFTER_MS = 5 * 60 * 1000;
const FAILURE_COOLDOWN_MS = 60 * 1000;

const store = {
  key: null, // whose picture is loaded
  url: null, // object URL of the picture, or null for the default avatar
  inFlight: null,
  loadedAt: 0,
  failedAt: 0,
  failureLogged: false,
  listeners: new Set(),
};

function emit() {
  store.listeners.forEach((listener) => listener());
}

function setUrl(url) {
  if (store.url && store.url !== url) URL.revokeObjectURL(store.url);
  store.url = url;
  emit();
}

function reset() {
  store.key = null;
  store.loadedAt = 0;
  store.failedAt = 0;
  store.inFlight = null;
  setUrl(null);
}

function load(key, { force = false } = {}) {
  if (!key) return;
  const now = Date.now();
  if (store.key !== key) {
    reset();
    store.key = key;
  } else {
    if (store.inFlight && !force) return; // a forced load supersedes the older request, whose answer is then ignored
    if (!force && store.failedAt && now - store.failedAt < FAILURE_COOLDOWN_MS) return;
    if (!force && store.loadedAt && now - store.loadedAt < REFRESH_AFTER_MS) return;
  }

  const request = getAvatar()
    .then((blob) => {
      if (store.key !== key || store.inFlight !== request) return;
      store.loadedAt = Date.now();
      store.failedAt = 0;
      store.failureLogged = false;
      setUrl(blob ? URL.createObjectURL(blob) : null);
    })
    .catch((error) => {
      if (store.key !== key || store.inFlight !== request) return;
      store.failedAt = Date.now();
      if (!store.failureLogged) {
        store.failureLogged = true;
        console.warn('Profile photo could not be loaded; showing the default avatar.', error?.message || error);
      }
      // Keep a picture that was already loaded; otherwise the default avatar stays.
    })
    .finally(() => {
      if (store.inFlight === request) store.inFlight = null;
    });
  store.inFlight = request;
}

function subscribe(listener) {
  store.listeners.add(listener);
  return () => store.listeners.delete(listener);
}

const getSnapshot = () => store.url;

/**
 * Returns the object URL of the signed-in user's saved picture, or null (show the default avatar).
 * `userKey` identifies the signed-in user (for example the user id or email); pass null when nobody is signed in.
 */
export function useSavedAvatar(userKey) {
  const url = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!userKey) {
      if (store.key) reset();
      return undefined;
    }
    load(userKey);

    const onUpdated = () => load(userKey, { force: true });
    const onVisible = () => {
      if (document.visibilityState === 'visible') load(userKey);
    };
    window.addEventListener(AVATAR_UPDATED_EVENT, onUpdated);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener(AVATAR_UPDATED_EVENT, onUpdated);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [userKey]);

  return userKey && store.key === userKey ? url : null;
}
