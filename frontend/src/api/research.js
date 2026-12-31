import { API_BASE_URL } from './config.js';

// Research Lab: read-only access to saved offline experiments (the server never runs a model for these calls).
async function get(path) {
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { credentials: 'include', headers: { Accept: 'application/json' } });
  } catch {
    throw new Error('Could not reach the TrustWeave server. Check your connection and try again.');
  }
  if (response.status === 401) throw Object.assign(new Error('Please log in to open the Research Lab.'), { status: 401 });
  if (!response.ok) throw new Error(`The request failed (HTTP ${response.status}).`);
  return response.json();
}

export const listExperiments = () => get('/api/research/experiments');
export const getExperiment = (id) => get(`/api/research/experiments/${encodeURIComponent(id)}`);
export const listValidations = () => get('/api/research/validations');
export const getModelCards = () => get('/api/research/model-cards');
export const listDatasetAudits = () => get('/api/research/dataset-audits');
export const getDatasetAudit = (id) => get(`/api/research/dataset-audits/${encodeURIComponent(id)}`);
export const listErrorAnalyses = () => get('/api/research/error-analyses');
export const getErrorAnalysis = (id) => get(`/api/research/error-analyses/${encodeURIComponent(id)}`);

// Phases 5-6: explanations and region scans run only when asked for, as a short background job on the server.
async function startJob(path, fields) {
  const body = new FormData();
  Object.entries(fields).forEach(([key, value]) => body.append(key, value instanceof Blob ? value : String(value)));
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, { method: 'POST', credentials: 'include', body, headers: { Accept: 'application/json' } });
  } catch {
    throw new Error('Could not reach the TrustWeave server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `The request failed (HTTP ${response.status}).`);
  return data;
}

export const startExplanation = ({ file, detector, method, grid }) => startJob('/api/research/explain', { file, detector, method, grid });
export const startRegionScan = ({ file, detectors, density }) => startJob('/api/research/regions', { file, detectors: detectors.join(','), density });
export const startAvSync = ({ file, detectors }) => startJob('/api/research/avsync', { file, detectors: detectors ? 'true' : 'false' });
export const getJob = (job) => get(`/api/research/jobs/${encodeURIComponent(job)}`);

export * from './researchFormat.js';
