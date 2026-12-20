// API client for the verification endpoints.
//
// XMLHttpRequest is used instead of fetch because it is the only browser API
// that reports real upload progress (bytes sent so far).
//
// Nothing here invents data: every value returned comes from the server's
// JSON response, and a response that is missing the expected fields is
// rejected as an error instead of being patched up.

import { API_BASE_URL, apiDisplayUrl } from './config.js';
import { UNREACHABLE_MESSAGE, fetchWithRetry, isGatewayStatus } from './http.js';

export { API_BASE_URL }; // re-exported for older imports; defined once in ./config.js

// These two values must match the backend (app/api/verification.py).
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const ALLOWED_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'video/mp4',
  'video/webm',
  'audio/mpeg',
  'audio/wav',
  'audio/ogg',
  'application/pdf',
];

// Same rule the backend applies to a record ID.
const RECORD_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

const REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const HISTORY_TIMEOUT_MS = 20000;

export function isValidRecordId(value) {
  return RECORD_ID_PATTERN.test(String(value).trim());
}

// kind: 'network' | 'timeout' | 'aborted' | 'http' | 'bad_response'
export class ApiError extends Error {
  constructor(kind, message, status = null) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
}

function httpMessage(status, payload) {
  const detail = payload && payload.detail;

  // Validation errors from the backend: [{ field, message }, ...]
  if (Array.isArray(detail) && detail.length > 0) {
    return detail
      .map((item) => (item && item.field ? `${item.field}: ${item.message}` : item && item.message))
      .filter(Boolean)
      .join(' ');
  }

  if (status === 404) return 'No saved record was found with that ID.';
  // The server explains these itself (for example the exact size limit or why an image was refused).
  if ([400, 413, 415, 422].includes(status) && typeof detail === 'string' && detail) return detail;
  if (status === 413) return 'The server rejected the file because it is too large.';
  if (status === 415) return 'The server does not accept this file type.';
  if (status >= 500) {
    return typeof detail === 'string' && detail
      ? detail
      : 'The server had a problem handling this request. Please try again.';
  }
  return typeof detail === 'string' && detail ? detail : `The server returned an error (HTTP ${status}).`;
}

// Sends a multipart form and resolves with the parsed JSON body.
//   onProgress({ phase: 'uploading', percent })   while bytes are being sent
//   onProgress({ phase: 'processing', percent: 100 }) once the whole body has been sent
function postForm(path, form, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new ApiError('aborted', 'The request was cancelled.'));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE_URL}${path}`);
    xhr.responseType = 'text';
    // Send the login session cookie so the server can link saved records to the account.
    xhr.withCredentials = true;
    xhr.timeout = REQUEST_TIMEOUT_MS;

    const onAbortSignal = () => xhr.abort();
    if (signal) signal.addEventListener('abort', onAbortSignal, { once: true });
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbortSignal);
    };

    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable || event.total === 0) return;
        const percent = Math.min(100, Math.floor((event.loaded / event.total) * 100));
        onProgress({ phase: 'uploading', percent });
      };
      xhr.upload.onload = () => onProgress({ phase: 'processing', percent: 100 });
    }

    xhr.onload = () => {
      cleanup();
      let payload;
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        payload = null;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        if (payload && typeof payload === 'object') resolve(payload);
        else reject(new ApiError('bad_response', 'The server sent a response this page could not read.', xhr.status));
        return;
      }
      reject(new ApiError('http', httpMessage(xhr.status, payload), xhr.status));
    };

    xhr.onerror = () => {
      cleanup();
      reject(
        new ApiError(
          'network',
          `Could not reach the TrustWeave server at ${apiDisplayUrl()}. Check that the backend is running and that this page's address is allowed by its CORS settings.`,
        ),
      );
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(new ApiError('timeout', 'The server took too long to respond. Please try again.'));
    };
    xhr.onabort = () => {
      cleanup();
      reject(new ApiError('aborted', 'The request was cancelled.'));
    };

    xhr.send(form);
  });
}

function requireStrings(payload, keys) {
  for (const key of keys) {
    if (typeof payload[key] !== 'string' || payload[key] === '') {
      throw new ApiError('bad_response', 'The server response was missing expected fields.');
    }
  }
}

// POST /api/verification/analyze
// Resolves with the saved record exactly as the server returned it.
export async function analyzeFile(file, options) {
  const form = new FormData();
  form.append('file', file);
  const payload = await postForm('/api/verification/analyze', form, options);
  requireStrings(payload, ['id', 'filename', 'sha256', 'analysis_status', 'created_at']);
  return payload;
}

// POST /api/verification/compare
// Resolves with the server's comparison, exactly as returned.
export async function compareFile(recordId, file, options) {
  const form = new FormData();
  form.append('record_id', String(recordId).trim());
  form.append('file', file);
  const payload = await postForm('/api/verification/compare', form, options);
  requireStrings(payload, ['record_id', 'original_sha256', 'uploaded_sha256']);
  if (payload.status !== 'MATCH' && payload.status !== 'MISMATCH') {
    throw new ApiError('bad_response', 'The server response was missing expected fields.');
  }
  return payload;
}

// ---------- image analysis ----------

// These two values must match the backend (app/services/image_analyzer.py).
export const IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

// POST /api/image/analyze
// Resolves with the server's metadata inspection, exactly as returned.
export async function analyzeImage(file, options) {
  const form = new FormData();
  form.append('file', file);
  const payload = await postForm('/api/image/analyze', form, options);
  requireStrings(payload, ['sha256', 'format']);
  if (!payload.metadata || !Array.isArray(payload.observations) || !payload.ai_detection) {
    throw new ApiError('bad_response', 'The server response was missing expected fields.');
  }
  return payload;
}

// POST /api/image/compare
// Resolves with exact equality (SHA-256) and, when the files differ, an estimate of visual similarity.
// options.saveToHistory: false asks the server not to save a history record (the user did not consent).
export async function compareImageFiles(fileA, fileB, options = {}) {
  const form = new FormData();
  form.append('file_a', fileA);
  form.append('file_b', fileB);
  if (typeof options.saveToHistory === 'boolean') form.append('save_to_history', options.saveToHistory ? 'true' : 'false');
  const payload = await postForm('/api/image/compare', form, options);
  if (
    typeof payload.exact_match !== 'boolean' ||
    typeof payload.verdict !== 'string' ||
    !Array.isArray(payload.images) ||
    payload.images.length !== 2
  ) {
    throw new ApiError('bad_response', 'The server response was missing expected fields.');
  }
  return payload;
}

// Saved verification history (fingerprints and comparison reports) for the logged-in user.
//
// The session cookie is sent with credentials: 'include'. A 401 means "not
// logged in" and is reported as an ApiError with status 401 so the page can
// show a logged-out state instead of an error.
export async function fetchHistory(signal) {
  // Bounded: a request that never answers (half-open tunnel, stalled server) ends after HISTORY_TIMEOUT_MS instead
  // of leaving the dashboard on "Loading" forever; gateway errors (server unreachable) are retried twice.
  let response;
  try {
    response = await fetchWithRetry(
      `${API_BASE_URL}/api/verification/history`,
      { credentials: 'include', headers: { Accept: 'application/json' }, signal },
      { timeoutMs: HISTORY_TIMEOUT_MS, retry: true },
    );
  } catch (error) {
    if (error?.name === 'AbortError') throw new ApiError('aborted', 'The request was cancelled.');
    if (error?.message === 'TIMEOUT') throw new ApiError('timeout', 'The server took too long to respond. Please try again.');
    throw new ApiError('network', 'Could not reach the TrustWeave server. Is the backend running?');
  }
  if (isGatewayStatus(response.status)) throw new ApiError('http', UNREACHABLE_MESSAGE, response.status);

  if (response.status === 401) {
    throw new ApiError('http', 'Log in to view your saved history.', 401);
  }
  if (response.status === 503) {
    let detail = '';
    try {
      detail = (await response.json())?.detail;
    } catch {
      /* no JSON body */
    }
    throw new ApiError(
      'http',
      typeof detail === 'string' && detail ? detail : 'The TrustWeave database is temporarily unavailable. Please try again in a few minutes.',
      503,
    );
  }
  if (!response.ok) {
    throw new ApiError('http', 'Could not load your saved history.', response.status);
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    /* handled below */
  }

  const valid =
    body &&
    Array.isArray(body.items) &&
    body.items.every(
      (item) =>
        item &&
        typeof item.id === 'string' &&
        typeof item.filename === 'string' &&
        (item.kind === 'fingerprint' || item.kind === 'comparison' || item.kind === 'image_report'),
    );
  if (!valid) {
    throw new ApiError('bad_response', 'The server sent a history response this page does not understand.');
  }
  // The *_available flags are false when the server could not read that kind of saved report.
  return {
    items: body.items,
    comparisonsAvailable: body.comparisons_available !== false,
    imageReportsAvailable: body.image_reports_available !== false,
  };
}

// Payment screenshot analysis. These values must match the backend (app/services/payment_screenshot.py).
export const PAYMENT_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// POST /api/payment/analyze
// Resolves with the server's risk analysis exactly as returned. Nothing is saved server-side.
export async function analyzePaymentScreenshot(file, options) {
  const form = new FormData();
  form.append('file', file);
  const payload = await postForm('/api/payment/analyze', form, options);
  if (
    !payload.risk ||
    typeof payload.risk.level !== 'string' ||
    !payload.assessment ||
    typeof payload.assessment.status !== 'string' ||
    !Array.isArray(payload.unreadable) ||
    !Number.isFinite(payload.risk.score) ||
    !Array.isArray(payload.indicators) ||
    !Array.isArray(payload.evidence) ||
    !Array.isArray(payload.checks) ||
    !Array.isArray(payload.limitations) ||
    !payload.ocr
  ) {
    throw new ApiError('bad_response', 'The server response was missing expected fields.');
  }
  return payload;
}


// ---------- AI image authenticity detection ----------

// POST /api/ai-image/analyze
export async function analyzeAIImage(file, options) {
  const form = new FormData();
  form.append('file', file);

  const payload = await postForm('/api/ai-image/analyze', form, options);

  requireStrings(payload, ['status', 'prediction', 'label', 'model']);

  if (
    !Number.isFinite(payload.ai_score) ||
    !Number.isFinite(payload.authentic_score) ||
    !Array.isArray(payload.views) ||
    !Array.isArray(payload.limitations)
  ) {
    throw new ApiError(
      'bad_response',
      'The AI detection response was missing expected fields.'
    );
  }

  return payload;
}
