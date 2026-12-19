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

export const METHOD_LABELS = {
  detectra: 'Detectra-OpenFake',
  smaug: 'Smaug',
  univfd: 'UnivFD',
  majority_vote: 'Majority vote (production)',
};

const pct = (value) => (value === null || value === undefined ? '' : (value * 100).toFixed(1));
const ms = (value) => (value === null || value === undefined ? '' : value.toFixed(1));

/** One row per method, with the measured values only (blank where a value could not be computed). */
export function metricRows(experiment) {
  return Object.entries(METHOD_LABELS)
    .filter(([key]) => experiment.metrics?.[key])
    .map(([key, label]) => {
      const m = experiment.metrics[key];
      return {
        key, label,
        accuracy: pct(m.accuracy), precision: pct(m.precision), recall: pct(m.recall), f1: pct(m.f1),
        coverage: pct(m.coverage), meanMs: ms(m.inference_ms?.mean), cm: m.confusion_matrix,
      };
    });
}

export function experimentCsv(experiment) {
  const header = ['method', 'accuracy_pct', 'precision_pct', 'recall_pct', 'f1_pct', 'coverage_pct', 'mean_inference_ms', 'tp', 'fp', 'tn', 'fn'];
  const lines = metricRows(experiment).map((r) => [
    r.label, r.accuracy, r.precision, r.recall, r.f1, r.coverage, r.meanMs, r.cm.tp, r.cm.fp, r.cm.tn, r.cm.fn,
  ].map((v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(','));
  return [header.join(','), ...lines].join('\n') + '\n';
}
