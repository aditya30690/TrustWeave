// API client for voice analysis (VoiceGuard / AASIST).
//
// Voice analysis is part of the main TrustWeave backend (address from ./config.js):
//   GET  /api/voice/health    GET  is the model ready?
//   POST /api/voice/analyze   multipart/form-data, field name "file"
// Nothing here invents data: every value shown comes from the server's JSON response, and a response that is
// missing the expected fields is rejected as an error instead of being patched up.

import { API_BASE_URL } from './config.js';

export const VOICE_API_URL = API_BASE_URL;

// These values must match the backend.
export const VOICE_EXTENSIONS = [
  '.wav', '.flac', '.mp3', '.ogg', '.oga', '.opus',
  '.m4a', '.aac', '.wma', '.amr', '.aiff', '.aif',
  '.mp4', '.webm', '.mkv', '.3gp'
];
export const MAX_VOICE_BYTES = 25 * 1024 * 1024;

const REQUEST_TIMEOUT_MS = 120_000; // the first request after the server starts can be slower

export class VoiceApiError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // offline | timeout | aborted | server | bad_response
  }
}

export const UNSUPPORTED_AUDIO_MESSAGE =
  'Unsupported audio format. Please choose WAV, MP3, OGG, OPUS, M4A, AAC, FLAC or another supported audio file.';

function extensionOf(name) {
  const dot = typeof name === 'string' ? name.lastIndexOf('.') : -1;
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

export function checkVoiceFile(file) {
  if (!file) return '';

  const extension = extensionOf(file.name);

  if (!VOICE_EXTENSIONS.includes(extension)) {
    return UNSUPPORTED_AUDIO_MESSAGE;
  }

  if (file.size === 0) return 'This file is empty.';

  if (file.size > MAX_VOICE_BYTES) {
    return 'This audio file is larger than 25 MB.';
  }

  return '';
}

const OFFLINE_MESSAGE =
  'The TrustWeave backend could not be reached, so voice analysis is not available. Make sure it is running and try again.';

// Runs fetch with a timeout and the caller's abort signal; turns network failures into VoiceApiError.
async function request(path, init, signal, timeoutMs) {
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
  try {
    // The session cookie goes along so a logged-in user's result can be saved to their history (W.5).
    return await fetch(`${VOICE_API_URL}${path}`, { ...init, credentials: 'include', signal: controller.signal });
  } catch {
    if (timedOut) throw new VoiceApiError('timeout', 'The analysis took too long and was stopped. Try a shorter file.');
    if (signal && signal.aborted) throw new VoiceApiError('aborted', 'Cancelled.');
    throw new VoiceApiError('offline', OFFLINE_MESSAGE);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

// GET /api/voice/health. Resolves with the server's report; rejects with VoiceApiError('offline') when the backend
// cannot be reached.
export async function fetchVoiceHealth(signal) {
  const response = await request('/api/voice/health', { method: 'GET' }, signal, 8000);
  const body = await readJson(response);
  if (!response.ok || !body || typeof body !== 'object') {
    throw new VoiceApiError('bad_response', 'The voice analysis service gave an unexpected answer.');
  }
  return body;
}

// True when the health report says the model can take requests. A status such as "starting" or "unavailable"
// (or a model that failed to load) means it cannot yet.
export function isVoiceReady(info) {
  if (!info || typeof info !== 'object') return false;
  if (info.status === undefined) return true;
  return ['ok', 'ready', 'available'].includes(String(info.status).toLowerCase());
}

const isScore = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

// POST /api/voice/analyze (multipart/form-data, field "file"). Resolves with the server's result exactly as returned.
// Required: prediction, bonafide_score, spoof_score. Everything else (model, device, message, ...) is optional.
export async function analyzeVoice(file, signal) {
  const form = new FormData();
  form.append('file', file);
  const response = await request('/api/voice/analyze', { method: 'POST', body: form }, signal, REQUEST_TIMEOUT_MS);
  const body = await readJson(response);

  if (!response.ok) {
    // FastAPI sends detail as text, or (for request validation errors) as a list of {field, message}.
    let detail = '';
    if (body && typeof body.detail === 'string') detail = body.detail;
    else if (body && Array.isArray(body.detail)) {
      detail = body.detail.map((item) => (item && item.message) || '').filter(Boolean).join(' ');
    }
    throw new VoiceApiError('server', detail || `The VoiceGuard server refused the request (code ${response.status}).`);
  }
  if (
    !body ||
    (body.prediction !== 'BONAFIDE' && body.prediction !== 'SPOOF') ||
    !isScore(body.bonafide_score) ||
    !isScore(body.spoof_score)
  ) {
    throw new VoiceApiError('bad_response', 'The server response was missing expected fields.');
  }
  return body;
}