// API client for AI image analysis (POST /api/ai-image/analyze, GET /api/ai-image/health on the TrustWeave backend).
// Nothing here invents data: every value shown comes from the server's JSON response, and a response that is
// missing the expected fields is rejected as an error instead of being patched up.

import { API_BASE_URL } from './verification';

const BASE_URL = String(API_BASE_URL).replace(/\/+$/, '');

// These values must match the backend (app/api/ai_image_analysis.py).
export const AI_IMAGE_EXTENSIONS = [
  '.jpg', '.jpeg', '.png', '.webp',
  '.heic', '.heif', '.avif',
  '.gif', '.bmp', '.tif', '.tiff'
];
export const MAX_AI_IMAGE_BYTES = 20 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120_000; // the first request after the backend starts loads the model, which is slower

export const AI_IMAGE_PREDICTIONS = ['LIKELY_AI_GENERATED', 'LIKELY_AUTHENTIC', 'INCONCLUSIVE'];

export class AiImageApiError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // offline | timeout | aborted | server | bad_response
  }
}

const UNSUPPORTED_MESSAGE =
  'Unsupported image format. Supported formats: JPG, JPEG, PNG, WebP, HEIC, HEIF, AVIF, GIF, BMP and TIFF.';
const OFFLINE_MESSAGE =
  'The TrustWeave backend could not be reached, so image analysis is not available. Make sure it is running and try again.';

function extensionOf(name) {
  const dot = typeof name === 'string' ? name.lastIndexOf('.') : -1;
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

// Returns a message for a file the server would refuse, or '' when it looks fine. The server checks again.
export function checkAiImageFile(file) {
  if (!file) return '';
  if (!AI_IMAGE_EXTENSIONS.includes(extensionOf(file.name))) return UNSUPPORTED_MESSAGE;
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_AI_IMAGE_BYTES) return `This image is larger than ${MAX_AI_IMAGE_BYTES / (1024 * 1024)} MB.`;
  return '';
}

// Runs fetch with a timeout and the caller's abort signal; turns network failures into AiImageApiError.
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
    return await fetch(`${BASE_URL}${path}`, {
  ...init,
  credentials: 'include',
  signal: controller.signal,
});
  } catch {
    if (timedOut) throw new AiImageApiError('timeout', 'The analysis took too long and was stopped. Try a smaller image.');
    if (signal && signal.aborted) throw new AiImageApiError('aborted', 'Cancelled.');
    throw new AiImageApiError('offline', OFFLINE_MESSAGE);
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

// GET /api/ai-image/health. Resolves with the server's report; rejects with AiImageApiError('offline') when the
// backend cannot be reached.
export async function fetchAiImageHealth(signal) {
  const response = await request('/api/ai-image/health', { method: 'GET' }, signal, 8000);
  const body = await readJson(response);
  if (!response.ok || !body || typeof body !== 'object') {
    throw new AiImageApiError('bad_response', 'The image analysis service gave an unexpected answer.');
  }
  return body;
}

// True when the backend says the model files are in place. Anything else (for example "model_not_installed") is not.
export function isAiImageReady(info) {
  return Boolean(info) && typeof info === 'object' && info.status === 'available';
}

const isScore = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;

// POST /api/ai-image/analyze (multipart/form-data, field "file"). Resolves with the server's result as returned.
// Required: prediction, label, ai_score, authentic_score. Everything else is optional for the page.
export async function analyzeAiImage(file, signal) {
  const form = new FormData();
  form.append('file', file);
  const response = await request('/api/ai-image/analyze', { method: 'POST', body: form }, signal, REQUEST_TIMEOUT_MS);
  const body = await readJson(response);

  if (!response.ok) {
    // FastAPI sends detail as text, or (for request validation errors) as a list of {field, message}.
    let detail = '';
    if (body && typeof body.detail === 'string') detail = body.detail;
    else if (body && Array.isArray(body.detail)) {
      detail = body.detail.map((item) => (item && item.message) || '').filter(Boolean).join(' ');
    }
    throw new AiImageApiError('server', detail || `The server refused the request (code ${response.status}).`);
  }
  if (
    !body ||
    !AI_IMAGE_PREDICTIONS.includes(body.prediction) ||
    typeof body.label !== 'string' ||
    !isScore(body.ai_score) ||
    !isScore(body.authentic_score)
  ) {
    throw new AiImageApiError('bad_response', 'The server response was missing expected fields.');
  }
  return body;
}

// The three independent detectors in the response (detectra, smaug, univfd). Each is read on its own: nothing is
// averaged, voted on or combined here, and the agreement value is never calculated. It is passed through exactly as
// the backend sent it, and the availability of a detector does not change it.
const DETECTORS = [
  { key: 'detectra', name: 'Detectra-OpenFake', hasAvailableFlag: false },
  { key: 'smaug', name: 'Smaug', hasAvailableFlag: true },
  { key: 'univfd', name: 'UnivFD', hasAvailableFlag: true },
];

const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);

// Returns { returned, detectors, agreement }.
//   returned   - false when the response has none of the three detector objects (an older backend).
//   detectors  - always three entries: { key, name, available, prediction, aiScore, reason }. When a detector is not
//                available, prediction and aiScore are null, so no score can be shown for it.
//   agreement  - the backend's detector_agreement string as received, or null when it is missing.
// Smaug and UnivFD are available only when the backend says available: true and gives a valid prediction and score.
// Detectra has no available flag, so it is available when it gives a valid prediction and score.
export function readDetectorResults(body) {
  const source = asObject(body) || {};
  const detectors = DETECTORS.map(({ key, name, hasAvailableFlag }) => {
    const raw = asObject(source[key]);
    const available =
      Boolean(raw) &&
      (!hasAvailableFlag || raw.available === true) &&
      AI_IMAGE_PREDICTIONS.includes(raw.prediction) &&
      isScore(raw.ai_score);
    let reason = null;
    if (!available && raw) {
      if (typeof raw.message === 'string' && raw.message) reason = raw.message;
      else if (typeof raw.status === 'string' && raw.status && raw.status !== 'success') reason = raw.status;
    }
    return {
      key,
      name,
      available,
      prediction: available ? raw.prediction : null,
      aiScore: available ? raw.ai_score : null,
      reason,
    };
  });
  return {
    returned: DETECTORS.some(({ key }) => asObject(source[key])),
    detectors,
    agreement: typeof source.detector_agreement === 'string' ? source.detector_agreement : null,
  };
}
