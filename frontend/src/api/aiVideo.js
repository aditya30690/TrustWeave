// API client for AI video detection (POST /api/ai-video/analyze and GET /api/ai-video/health on the TrustWeave
// backend).
//
// The backend takes a few evenly spaced frames from the video and checks each one with the same three image
// detectors as AI image detection (Detectra, Smaug and UnivFD). Nothing here invents data: every value shown comes
// from the server's JSON response, and a response that is missing the expected fields is rejected as an error
// instead of being patched up.
//
// The upload uses XMLHttpRequest, like verification.js, because it is the only browser API that reports real upload
// progress. Once the upload is finished the server works for a minute or two and reports nothing until it is done,
// so there is no honest percentage for that part: callers should show elapsed time, not a progress bar.

import { API_BASE_URL } from './verification';

const BASE_URL = String(API_BASE_URL).replace(/\/+$/, '');

// These values must match the backend (app/api/ai_video_analysis.py and app/services/video_frame_extractor.py).
export const AI_VIDEO_EXTENSIONS = ['.mp4', '.webm'];
export const MAX_AI_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_AI_VIDEO_SECONDS = 120;
const DURATION_TOLERANCE_SECONDS = 0.5; // the server accepts a "60 second" clip that is 60.03 s long

// Frames checked per video. Each frame takes about half a minute with the three models, so this keeps a request
// near two minutes. The server also stops after 150 seconds and reports a partial result.
export const AI_VIDEO_FRAMES = 4;

// Longer than the server's 150 second limit plus the frame in progress, the upload and the video check.
export const AI_VIDEO_TIMEOUT_SECONDS = 240;
const REQUEST_TIMEOUT_MS = AI_VIDEO_TIMEOUT_SECONDS * 1000;
const HEALTH_TIMEOUT_MS = 8000;

export const AI_VIDEO_PREDICTIONS = ['LIKELY_AI_GENERATED', 'LIKELY_AUTHENTIC', 'INCONCLUSIVE'];
const FRAME_PREDICTIONS = [...AI_VIDEO_PREDICTIONS, 'UNAVAILABLE'];
export const AI_VIDEO_ASSESSMENT_CODES = [
  'INSUFFICIENT_FRAMES',
  'MOSTLY_FLAGGED_AI',
  'SOME_FLAGGED_AI',
  'NONE_FLAGGED',
  'INCONCLUSIVE',
];

export class AiVideoApiError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // offline | timeout | aborted | server | bad_response
  }
}

const UNSUPPORTED_MESSAGE = 'Unsupported video type. Please choose an MP4 or WebM video.';
const OFFLINE_MESSAGE =
  'The TrustWeave backend could not be reached, so video analysis is not available. Make sure it is running and try again.';
const BAD_RESPONSE_MESSAGE = 'The server response was missing expected fields.';

function extensionOf(name) {
  const dot = typeof name === 'string' ? name.lastIndexOf('.') : -1;
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

// Returns a message for a file the server would refuse, or '' when it looks fine. The server checks again.
export function checkAiVideoFile(file) {
  if (!file) return '';
  if (!AI_VIDEO_EXTENSIONS.includes(extensionOf(file.name))) return UNSUPPORTED_MESSAGE;
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_AI_VIDEO_BYTES) return `This video is larger than ${MAX_AI_VIDEO_BYTES / (1024 * 1024)} MB.`;
  return '';
}

// Returns a message when a known duration is over the limit, or '' otherwise (including when it is unknown).
export function checkAiVideoDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return '';
  if (seconds > MAX_AI_VIDEO_SECONDS + DURATION_TOLERANCE_SECONDS) {
    return `This video is about ${Math.round(seconds)} seconds long. The limit is ${MAX_AI_VIDEO_SECONDS} seconds.`;
  }
  return '';
}

// Asks the browser for the video's length, so a too-long video can be refused before it is uploaded. Resolves with
// seconds, or null when the browser cannot tell (an unsupported codec, a recording that has no length, or a timeout).
// The server checks the length itself, so null only means "not checked here".
export function readVideoDurationSeconds(file, timeoutMs = 5000) {
  return new Promise((resolve) => {
    let video;
    let url;
    try {
      video = document.createElement('video');
      url = URL.createObjectURL(file);
    } catch {
      resolve(null);
      return;
    }
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        /* nothing to release */
      }
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () =>
      finish(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    video.onerror = () => finish(null);
    video.src = url;
  });
}

// Runs fetch with a timeout and the caller's abort signal; turns network failures into AiVideoApiError.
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
    return await fetch(`${BASE_URL}${path}`, { ...init, credentials: 'include', signal: controller.signal });
  } catch {
    if (timedOut) throw new AiVideoApiError('timeout', 'The service took too long to answer.');
    if (signal && signal.aborted) throw new AiVideoApiError('aborted', 'Cancelled.');
    throw new AiVideoApiError('offline', OFFLINE_MESSAGE);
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

// FastAPI sends detail as text, or (for request validation errors) as a list of {field, message}.
function detailText(body) {
  if (body && typeof body.detail === 'string') return body.detail;
  if (body && Array.isArray(body.detail)) {
    return body.detail
      .map((item) => (item && item.message) || '')
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

// GET /api/ai-video/health. Resolves with the server's report; rejects with AiVideoApiError('offline') when the
// backend cannot be reached.
export async function fetchAiVideoHealth(signal) {
  const response = await request('/api/ai-video/health', { method: 'GET' }, signal, HEALTH_TIMEOUT_MS);
  const body = await readJson(response);
  if (!response.ok || !body || typeof body !== 'object') {
    throw new AiVideoApiError('bad_response', 'The video analysis service gave an unexpected answer.');
  }
  return body;
}

// True when the backend says the detector model files are in place. Anything else is not.
export function isAiVideoReady(info) {
  return Boolean(info) && typeof info === 'object' && info.status === 'available';
}

// ---- response checking ---------------------------------------------------------------------------------------------

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isScore = (value) => isNumber(value) && value >= 0 && value <= 1;
const isCount = (value) => Number.isInteger(value) && value >= 0;

const DETECTORS = [
  { key: 'detectra', name: 'Detectra-OpenFake' },
  { key: 'smaug', name: 'Smaug' },
  { key: 'univfd', name: 'UnivFD' },
];

function validDetector(item) {
  if (!isObject(item) || typeof item.available !== 'boolean') return false;
  if (!item.available) return item.prediction === null || item.prediction === undefined;
  return AI_VIDEO_PREDICTIONS.slice(0, 2).includes(item.prediction) && isScore(item.ai_score);
}

function validFrame(frame) {
  return (
    isObject(frame) &&
    isCount(frame.position) &&
    isCount(frame.frame_index) &&
    (frame.timestamp_seconds === null || isNumber(frame.timestamp_seconds)) &&
    FRAME_PREDICTIONS.includes(frame.prediction) &&
    typeof frame.label === 'string' &&
    DETECTORS.every(({ key }) => validDetector(frame[key]))
  );
}


function validDetectorSignals(signals, frameCount) {
  if (!isObject(signals) || typeof signals.mixed_signals !== 'boolean') return false;
  if (!isCount(signals.frames_with_disagreement) || !isCount(signals.frames_with_any_ai_flag)) return false;
  if (signals.frames_with_disagreement > frameCount || signals.frames_with_any_ai_flag > frameCount) return false;
  if (signals.mixed_signals !== (signals.frames_with_disagreement > 0)) return false;

  if (!isObject(signals.per_detector_flagged) ||
      !DETECTORS.every(({ key }) =>
        isCount(signals.per_detector_flagged[key]) &&
        signals.per_detector_flagged[key] <= frameCount
      )) return false;

  return signals.title === null || typeof signals.title === 'string';
}


function validResult(body) {
  if (!isObject(body) || typeof body.filename !== 'string') return false;

  const video = body.video;
  if (
    !isObject(video) ||
    typeof video.container !== 'string' ||
    !isNumber(video.width) ||
    !isNumber(video.height) ||
    !isNumber(video.duration_seconds) ||
    !isCount(video.frame_count) ||
    !isCount(video.file_size_bytes)
  ) {
    return false;
  }

  const sampling = body.sampling;
  if (
    !isObject(sampling) ||
    !isCount(sampling.frames_requested) ||
    !isCount(sampling.frames_decoded) ||
    !isCount(sampling.frames_analysed) ||
    typeof sampling.partial !== 'boolean' ||
    !Array.isArray(sampling.notes) ||
    !sampling.notes.every((note) => typeof note === 'string')
  ) {
    return false;
  }

  if (!Array.isArray(body.frames) || body.frames.length === 0 || !body.frames.every(validFrame)) return false;

  const assessment = body.assessment;
  if (
    !isObject(assessment) ||
    !AI_VIDEO_ASSESSMENT_CODES.includes(assessment.code) ||
    typeof assessment.label !== 'string' ||
    typeof assessment.message !== 'string' ||
    typeof assessment.method !== 'string' ||
    !isObject(assessment.counts) ||
    !['flagged_ai', 'not_flagged', 'inconclusive', 'no_result', 'analysed'].every((key) =>
      isCount(assessment.counts[key]),
    )
  ) {
    return false;
  }



if (
  assessment.detector_signals !== undefined &&
  !validDetectorSignals(assessment.detector_signals, body.frames.length)
) return false;

  return Array.isArray(body.limitations) && body.limitations.every((item) => typeof item === 'string');
}

// POST /api/ai-video/analyze?frames=4 (multipart/form-data, field "file").
// Resolves with the server's result exactly as returned.
//   options.signal      an AbortSignal that cancels the request
//   options.onProgress  onProgress({ phase: 'uploading', percent }) while the file is being sent (real bytes sent),
//                       then onProgress({ phase: 'processing', percent: 100 }) once the whole file has been sent.
//                       There is no percentage for 'processing': the server reports nothing until it is finished.
export function analyzeAiVideo(file, { signal, onProgress, deepguard = false } = {}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new AiVideoApiError('aborted', 'Cancelled.'));
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open(
  'POST',
  `${BASE_URL}/api/ai-video/analyze?frames=${AI_VIDEO_FRAMES}&deepguard=${deepguard}`
);
    xhr.responseType = 'text';
    xhr.withCredentials = true; // same as the other API clients: sends the login cookie, if there is one
    xhr.timeout = REQUEST_TIMEOUT_MS;

    const onAbortSignal = () => xhr.abort();
    if (signal) signal.addEventListener('abort', onAbortSignal, { once: true });
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbortSignal);
    };

    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable || event.total === 0) return;
        onProgress({ phase: 'uploading', percent: Math.min(100, Math.floor((event.loaded / event.total) * 100)) });
      };
      xhr.upload.onload = () => onProgress({ phase: 'processing', percent: 100 });
    }

    xhr.onload = () => {
      cleanup();
      let body;
      try {
        body = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        body = null;
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        reject(
          new AiVideoApiError(
            'server',
            detailText(body) || `The server refused the request (code ${xhr.status}).`,
          ),
        );
        return;
      }
      if (!validResult(body)) {
        reject(new AiVideoApiError('bad_response', BAD_RESPONSE_MESSAGE));
        return;
      }
      resolve(body);
    };
    xhr.onerror = () => {
      cleanup();
      reject(new AiVideoApiError('offline', OFFLINE_MESSAGE));
    };
    xhr.ontimeout = () => {
      cleanup();
      reject(
        new AiVideoApiError(
          'timeout',
          `The analysis took longer than ${Math.round(AI_VIDEO_TIMEOUT_SECONDS / 60)} minutes and was stopped. Try a shorter video.`,
        ),
      );
    };
    xhr.onabort = () => {
      cleanup();
      reject(new AiVideoApiError('aborted', 'Cancelled.'));
    };

    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

// The three detectors for one frame, each read on its own. Nothing is averaged, voted on or combined here: the
// frame's own label and the video's assessment are passed through exactly as the backend sent them.
// Returns three entries: { key, name, available, prediction, aiScore, reason }. When a detector had no result,
// prediction and aiScore are null, so no score can be shown for it.
export function readFrameDetectors(frame) {
  return DETECTORS.map(({ key, name }) => {
    const raw = isObject(frame) && isObject(frame[key]) ? frame[key] : null;
    const available = Boolean(raw) && raw.available === true && validDetector(raw);
    return {
      key,
      name,
      available,
      prediction: available ? raw.prediction : null,
      aiScore: available ? raw.ai_score : null,
      reason: !available && raw && typeof raw.error === 'string' && raw.error ? raw.error : null,
    };
  });
}
