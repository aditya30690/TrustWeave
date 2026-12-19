// Pure formatting helpers for Research Lab results (no network, no Vite-only imports: unit-testable in Node).

export const METHOD_LABELS = {
  detectra: 'Detectra-OpenFake',
  smaug: 'Smaug',
  univfd: 'UnivFD',
  majority_vote: 'Majority vote (production)',
};

// Fixed series colours (Okabe-Ito, colour-blind safe); the production vote gets the strongest one.
export const METHOD_COLORS = {
  detectra: '#E69F00',
  smaug: '#009E73',
  univfd: '#CC79A7',
  majority_vote: '#0072B2',
};

const pct = (value) => (value === null || value === undefined ? '' : (value * 100).toFixed(1));
const ms = (value) => (value === null || value === undefined ? '' : value.toFixed(1));

/** One row per method, with the measured values only (blank where a value could not be computed). */
export function metricRows(experiment) {
  return Object.entries(METHOD_LABELS)
    .filter(([key]) => experiment.metrics?.[key])
    .map(([key, label]) => {
      const m = experiment.metrics[key];
      const model = experiment.models?.[key] || {};
      return {
        key, label,
        accuracy: pct(m.accuracy), precision: pct(m.precision), recall: pct(m.recall), f1: pct(m.f1),
        specificity: pct(m.specificity), fpr: pct(m.false_positive_rate), coverage: pct(m.coverage),
        meanMs: ms(m.inference_ms?.mean), cm: m.confusion_matrix,
        raw: m,
        modelId: model.model_id || '', revision: model.revision || model.weights_sha256 || '',
        threshold: model.threshold ?? '', rule: model.rule || '',
      };
    });
}

export const CHART_METHODS_NOTE =
  'Inconclusive answers are abstentions and are not counted; see coverage in the table. Measured on this dataset only.';

/** Higher-is-better rates for the comparison chart (fractions 0..1 or null). */
export const CHART_METRICS = [
  ['accuracy', 'Accuracy'],
  ['precision', 'Precision'],
  ['recall', 'Recall'],
  ['f1', 'F1'],
  ['specificity', 'Specificity'],
];

const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);

export function experimentCsv(experiment) {
  const header = [
    'method', 'accuracy_pct', 'precision_pct', 'recall_pct', 'f1_pct', 'specificity_pct', 'false_positive_rate_pct',
    'coverage_pct', 'mean_inference_ms', 'tp', 'fp', 'tn', 'fn', 'model_id', 'model_version', 'threshold',
    'experiment_id', 'dataset_fingerprint_sha256', 'mock_data',
  ];
  const lines = metricRows(experiment).map((r) => [
    r.label, r.accuracy, r.precision, r.recall, r.f1, r.specificity, r.fpr, r.coverage, r.meanMs,
    r.cm.tp, r.cm.fp, r.cm.tn, r.cm.fn, r.modelId, r.revision, r.threshold,
    experiment.id, experiment.dataset?.fingerprint_sha256 || '', experiment.mock ? 'yes' : 'no',
  ].map(csvCell).join(','));
  return [header.join(','), ...lines].join('\n') + '\n';
}
