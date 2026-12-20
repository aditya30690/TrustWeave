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

// Phase 5 (XAI): explanations run only when asked for, as a short background job on the server.
export async function startExplanation({ file, detector, method, grid }) {
  const body = new FormData();
  body.append('file', file);
  body.append('detector', detector);
  body.append('method', method);
  body.append('grid', String(grid));
  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api/research/explain`, { method: 'POST', credentials: 'include', body, headers: { Accept: 'application/json' } });
  } catch {
    throw new Error('Could not reach the TrustWeave server. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `The request failed (HTTP ${response.status}).`);
  return data;
}

export const getExplanation = (job) => get(`/api/research/explain/${encodeURIComponent(job)}`);

export * from './researchFormat.js';
