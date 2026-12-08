// API client for the content-trust risk assessment (POST /api/risk/assess, GET /api/risk/method on the TrustWeave
// backend). Nothing here scores anything: the score, risks and explanations all come from the server's response, and
// a response that is missing the expected fields is rejected as an error instead of being patched up.

import { API_BASE_URL } from './verification';

const BASE_URL = String(API_BASE_URL).replace(/\/+$/, '');
const REQUEST_TIMEOUT_MS = 15_000;

export const RISK_LEVELS = ['low', 'medium', 'high', 'critical'];
const SEVERITIES = RISK_LEVELS;

export class RiskApiError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // offline | timeout | aborted | server | bad_response
  }
}

const OFFLINE_MESSAGE =
  'The TrustWeave backend could not be reached, so the risk assessment is not available. Make sure it is running and try again.';

async function request(path, init, signal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, REQUEST_TIMEOUT_MS);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await fetch(`${BASE_URL}${path}`, { ...init, signal: controller.signal });
  } catch {
    if (timedOut) throw new RiskApiError('timeout', 'The request took too long and was stopped. Please try again.');
    if (signal && signal.aborted) throw new RiskApiError('aborted', 'Cancelled.');
    throw new RiskApiError('offline', OFFLINE_MESSAGE);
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

// FastAPI sends detail as text, or as a list: [{field, message}] from TrustWeave's handler, or [{loc, msg}] by default.
function detailText(body) {
  if (!body) return '';
  if (typeof body.detail === 'string') return body.detail;
  if (Array.isArray(body.detail)) {
    return body.detail
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const text = item.message || item.msg || '';
        return item.field ? `${item.field}: ${text}` : text;
      })
      .filter(Boolean)
      .join(' ');
  }
  return '';
}

const isList = (value) => Array.isArray(value);

// True only when the server's result has everything the page needs to show.
export function isValidAssessment(body, { allowLegacyScoring = true } = {}) {
  const hasScoringBreakdown =
    Number.isInteger(body?.gross_risk_points) &&
    body.gross_risk_points >= 0 &&
    Number.isInteger(body?.deduction_points) &&
    body.deduction_points >= 0 &&
    Number.isInteger(body?.raw_points) &&
    body.raw_points >= 0 &&
    Number.isInteger(body?.protected_points) &&
    body.protected_points >= 0 &&
    Number.isInteger(body?.offsettable_points) &&
    body.offsettable_points >= 0 &&
    Number.isInteger(body?.deduction_cap) &&
    body.deduction_cap >= 0 &&
    typeof body?.deduction_note === 'string';

  const hasNoScoringBreakdown =
    body &&
    !('gross_risk_points' in body) &&
    !('deduction_points' in body) &&
    !('raw_points' in body) &&
    !('protected_points' in body) &&
    !('offsettable_points' in body) &&
    !('deduction_cap' in body) &&
    !('deduction_note' in body);

  return Boolean(
    body &&
      typeof body === 'object' &&
      Number.isInteger(body.score) &&
      body.score >= 0 &&
      body.score <= 100 &&
      RISK_LEVELS.includes(body.level) &&
      typeof body.level_label === 'string' &&
      typeof body.summary === 'string' &&
      isList(body.risks) &&
      body.risks.every((risk) =>
        risk &&
        typeof risk.id === 'string' &&
        typeof risk.title === 'string' &&
        SEVERITIES.includes(risk.severity) &&
        Number.isFinite(risk.points) &&
        isList(risk.mitigations)
      ) &&
      isList(body.unknowns) &&
      isList(body.positives) &&
      isList(body.recommendations) &&
      isList(body.limitations) &&
      body.coverage &&
      Number.isFinite(body.coverage.percent) &&
      body.category_points &&
      typeof body.category_points === 'object' &&
      (hasScoringBreakdown || (allowLegacyScoring && hasNoScoringBreakdown))
  );
}

// POST /api/risk/assess with a JSON body of fixed-choice answers. Resolves with the server's assessment.
export async function assessRisk(payload, signal) {
  const response = await request(
    '/api/risk/assess',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    signal,
  );
  const body = await readJson(response);
  if (!response.ok) {
    throw new RiskApiError('server', detailText(body) || `The server refused the request (code ${response.status}).`);
  }
  if (!isValidAssessment(body, { allowLegacyScoring: false })) {
    throw new RiskApiError('bad_response', 'The server response was missing expected fields.');
  }
  return body;
}

// GET /api/risk/method: the complete scoring table the server uses.
export async function fetchRiskMethod(signal) {
  const response = await request('/api/risk/method', { method: 'GET' }, signal);
  const body = await readJson(response);
  if (!response.ok || !body || !isList(body.rules) || !isList(body.levels) || !isList(body.principles)) {
    throw new RiskApiError('bad_response', 'The scoring method could not be loaded.');
  }
  return body;
}