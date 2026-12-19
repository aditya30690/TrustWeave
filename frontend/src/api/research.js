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

export * from './researchFormat.js';
