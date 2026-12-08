// API client for the rule-based email analyzer.
//
// Uses plain fetch (no upload progress is needed for pasted text). Every
// value comes from the server's JSON response; a response that does not have
// the expected shape is rejected instead of being patched up.

import { ApiError } from './verification';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000';

// These two limits must match the backend (app/schemas/email_analysis.py).
export const MAX_EMAIL_CHARS = 50000;
export const MAX_HEADER_CHARS = 20000;

const REQUEST_TIMEOUT_MS = 30 * 1000;
const RISK_LEVELS = ['low', 'medium', 'high'];

function validateResponse(data) {
  const ok =
    data &&
    RISK_LEVELS.includes(data.risk_level) &&
    Number.isFinite(data.risk_score) &&
    typeof data.summary === 'string' &&
    Array.isArray(data.evidence) &&
    Array.isArray(data.links) &&
    Array.isArray(data.limitations) &&
    data.header_analysis &&
    data.analyzer;
  if (!ok) {
    throw new ApiError('bad_response', 'The server sent a response this page does not understand.');
  }
  return data;
}

// FastAPI validation errors arrive as { detail: [{ field, message }] }.
function httpErrorMessage(status, body) {
  if (status === 422 && Array.isArray(body?.detail) && body.detail[0]?.message) {
    return String(body.detail[0].message);
  }
  if (status === 413) return 'The email is too large to analyze.';
  return 'The analysis service returned an error. Please try again.';
}

export async function analyzeEmail({ text, headers }, signal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort('timeout'), REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort('aborted');
  signal?.addEventListener('abort', onAbort);

  try {
    const response = await fetch(`${API_BASE_URL}/api/email/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, headers: headers?.trim() ? headers : null }),
      signal: controller.signal,
    });

    let body = null;
    try {
      body = await response.json();
    } catch {
      /* non-JSON body */
    }

    if (!response.ok) {
      throw new ApiError('http', httpErrorMessage(response.status, body), response.status);
    }
    return validateResponse(body);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) {
      if (controller.signal.reason === 'timeout') {
        throw new ApiError('timeout', 'The analysis took too long. Please try again.');
      }
      throw new ApiError('aborted', 'The analysis was cancelled.');
    }
    throw new ApiError('network', 'Could not reach the TrustWeave server. Is the backend running?');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
