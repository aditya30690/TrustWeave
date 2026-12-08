// API client for the digital-signature endpoints (POST /api/signatures/records/{id}/sign and /verify on the
// TrustWeave backend). Nothing here decides anything: the signature, the key details and the verification result all
// come from the server's response, and a response that is missing the expected fields is rejected as an error instead
// of being patched up.

import { API_BASE_URL, ApiError } from './verification';

const BASE_URL = String(API_BASE_URL).replace(/\/+$/, '');
const SIGN_TIMEOUT_MS = 30 * 1000;
const VERIFY_TIMEOUT_MS = 5 * 60 * 1000; // a file of up to 50 MB is uploaded and hashed

// The four results the server can return for a verification.
export const SIGNATURE_STATUSES = ['VALID', 'FILE_MODIFIED', 'INVALID_SIGNATURE', 'SIGNATURE_UNAVAILABLE'];

// Record IDs are UUIDs; the signature endpoints reject anything else.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRecordUuid = (value) => UUID_PATTERN.test(String(value).trim());

const OFFLINE_MESSAGE =
  'Could not reach the TrustWeave server. Check that the backend is running and try again.';

function detailText(body) {
  if (!body) return '';
  if (typeof body.detail === 'string') return body.detail;
  if (Array.isArray(body.detail)) {
    return body.detail
      .map((item) => (item && typeof item === 'object' ? item.message || item.msg || '' : ''))
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

function errorFor(status, body) {
  const detail = detailText(body);
  if (status === 401) return new ApiError('http', 'Log in to sign or verify your records.', 401);
  if (status === 404) {
    return new ApiError(
      'http',
      'This record was not found in your account. Only records saved while you were logged in can be signed or verified.',
      404,
    );
  }
  // The server explains these itself (signing not set up, file too large, unsupported type, and so on).
  if (detail) return new ApiError('http', detail, status);
  return new ApiError('http', `The server returned an error (HTTP ${status}).`, status);
}

// Sends the request with the login cookie and a timeout. Resolves with the parsed JSON body.
async function send(path, init, { signal, timeoutMs }) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  let response;
  try {
    response = await fetch(`${BASE_URL}${path}`, {
      ...init,
      credentials: 'include', // the login session cookie, as for the other verification endpoints
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
  } catch {
    if (timedOut) throw new ApiError('timeout', 'The server took too long to respond. Please try again.');
    if (signal && signal.aborted) throw new ApiError('aborted', 'The request was cancelled.');
    throw new ApiError('network', OFFLINE_MESSAGE);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }

  let body;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) throw errorFor(response.status, body);
  if (!body || typeof body !== 'object') {
    throw new ApiError('bad_response', 'The server sent a response this page could not read.', response.status);
  }
  return body;
}

const badResponse = () => new ApiError('bad_response', 'The server response was missing expected fields.');

function requireStrings(body, keys) {
  for (const key of keys) {
    if (typeof body[key] !== 'string' || body[key] === '') throw badResponse();
  }
}

// POST /api/signatures/records/{recordId}/sign
// Signing is done once per record: a record that was already signed returns its original signature
// (already_signed: true) and nothing new is signed.
export async function signRecord(recordId, signal) {
  const id = String(recordId).trim();
  const body = await send(`/api/signatures/records/${encodeURIComponent(id)}/sign`, { method: 'POST' }, { signal, timeoutMs: SIGN_TIMEOUT_MS });
  requireStrings(body, ['record_id', 'algorithm', 'key_id', 'public_key', 'signed_at', 'payload_version', 'payload', 'signature']);
  if (typeof body.already_signed !== 'boolean' || body.record_id.toLowerCase() !== id.toLowerCase()) throw badResponse();
  return body;
}

// POST /api/signatures/records/{recordId}/verify with the file to check.
// Resolves with { status, reason, ... } where status is one of SIGNATURE_STATUSES.
export async function verifySignature(recordId, file, signal) {
  const id = String(recordId).trim();
  const form = new FormData();
  form.append('file', file);
  const body = await send(`/api/signatures/records/${encodeURIComponent(id)}/verify`, { method: 'POST', body: form }, { signal, timeoutMs: VERIFY_TIMEOUT_MS });
  requireStrings(body, ['record_id', 'reason', 'filename', 'uploaded_sha256', 'message']);
  if (!SIGNATURE_STATUSES.includes(body.status) || body.record_id.toLowerCase() !== id.toLowerCase()) throw badResponse();
  return body;
}
