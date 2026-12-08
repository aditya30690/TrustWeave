// Profile picture storage for the logged-in user.
//
// The picture is kept on the TrustWeave backend (GET / PUT / DELETE /api/auth/me/avatar, table public.user_avatars),
// so it survives refreshes, new logins, other browsers and server restarts, and it belongs to one account only. The
// HttpOnly session cookie says whose picture it is; nothing is kept in browser storage.
//
// The exported functions keep their earlier names and behaviour, so the pages that use them did not change:
//   saveAvatar(file)  saves or replaces the picture, then fires 'trustweave-avatar-updated'
//   getAvatar()       resolves with the picture as a Blob, or null when there is none (or nobody is logged in)
//   removeAvatar()    removes the picture, then fires 'trustweave-avatar-updated'

import { API_BASE_URL } from '../api/verification.js';
import { announceSessionExpired } from '../api/auth.js';

export const AVATAR_UPDATED_EVENT = 'trustweave-avatar-updated';

const AVATAR_URL = `${String(API_BASE_URL).replace(/\/+$/, '')}/api/auth/me/avatar`;
const REQUEST_TIMEOUT_MS = 20000;

async function detailOf(response, fallback) {
  try {
    const body = await response.json();
    if (typeof body?.detail === 'string' && body.detail) return body.detail;
  } catch {
    // No JSON body.
  }
  return fallback;
}

function announceChange() {
  window.dispatchEvent(new Event(AVATAR_UPDATED_EVENT));
}

// fetch() rejects with a bare "TypeError: Failed to fetch" when the server cannot be reached. Give it a clear message.
async function send(url, init) {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (error && error.name === 'TimeoutError') {
      throw new Error('The TrustWeave server took too long to respond.', { cause: error });
    }
    throw new Error('Cannot reach the TrustWeave server.', { cause: error });
  }
}

export async function saveAvatar(file) {
  if (!file) {
    throw new Error('No avatar file provided');
  }

  const form = new FormData();
  form.append('file', file, file.name || 'avatar');

  const response = await send(AVATAR_URL, {
    method: 'PUT',
    credentials: 'include',
    body: form,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(await detailOf(response, 'Avatar storage failed'));
  }

  announceChange();
  return true;
}

export async function getAvatar() {
  const response = await send(AVATAR_URL, {
    method: 'GET',
    credentials: 'include',
    cache: 'no-store',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  // 404: no picture saved. 401: nobody is logged in (or the session expired). Both mean "show the default icon".
  if (response.status === 404) {
    return null;
  }
  if (response.status === 401) {
    announceSessionExpired();
    return null;
  }

  if (!response.ok) {
    throw new Error(await detailOf(response, 'Failed to retrieve avatar'));
  }

  const blob = await response.blob();
  return blob.size > 0 ? blob : null;
}

export async function removeAvatar() {
  const response = await send(AVATAR_URL, {
    method: 'DELETE',
    credentials: 'include',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(await detailOf(response, 'Avatar removal failed'));
  }

  announceChange();
  return true;
}
