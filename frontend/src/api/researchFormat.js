// Pure formatting helpers for Research Lab results (no network, no Vite-only imports: unit-testable in Node).

export const METHOD_LABELS = {
  detectra: 'Detectra-OpenFake',
  smaug: 'Smaug',
  univfd: 'UnivFD',
  majority_vote: 'Majority vote (production)',
  mean_probability: 'Mean probability (experimental)',
  confidence_weighted: 'Confidence-weighted vote (experimental)',
  adaptive_logistic: 'Adaptive logistic fusion (experimental)',
};

export const FUSION_METHODS = ['mean_probability', 'confidence_weighted', 'adaptive_logistic'];
export const DETECTORS = ['detectra', 'smaug', 'univfd'];

// Fixed series colours (Okabe-Ito, colour-blind safe); the production vote gets the strongest one. Colour follows
// the method everywhere, so an experiment without fusion results keeps the same colours for the rest.
export const METHOD_COLORS = {
  detectra: '#E69F00',
  smaug: '#009E73',
  univfd: '#CC79A7',
  majority_vote: '#0072B2',
  mean_probability: '#56B4E9',
  confidence_weighted: '#D55E00',
  adaptive_logistic: '#8C8C8C',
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

// ---------- Phase 4: robustness ----------

const pts = (value) => (value === null || value === undefined ? '' : (value * 100).toFixed(1));

export const ROBUSTNESS_VIEWS = [
  ['accuracy', 'Accuracy'],
  ['f1', 'F1'],
  ['change', 'Prediction change'],
];

/** Methods present in the experiment's robustness results, in the fixed label order. */
export function robustnessMethods(experiment) {
  const first = Object.values(experiment.robustness?.results || {})[0];
  return Object.keys(METHOD_LABELS).filter((key) => first?.metrics?.[key]);
}

/**
 * One row per transform (the original images first). Each cell: value (fraction or null), delta versus the
 * original (fraction points, accuracy/F1 only) and the share of images whose answer changed.
 */
export function robustnessRows(experiment) {
  const rob = experiment.robustness;
  if (!rob) return [];
  const methods = robustnessMethods(experiment);
  const original = {
    key: 'original', label: 'Original images', family: 'baseline', params: {},
    cells: Object.fromEntries(methods.map((m) => [m, {
      accuracy: experiment.metrics?.[m]?.accuracy ?? null, f1: experiment.metrics?.[m]?.f1 ?? null,
      coverage: experiment.metrics?.[m]?.coverage ?? null,
      deltaAccuracy: 0, deltaF1: 0, change: 0, shift: DETECTORS.includes(m) ? 0 : null,
    }])),
  };
  const rows = (rob.transforms || []).filter((t) => rob.results?.[t.key]).map((t) => {
    const r = rob.results[t.key];
    return {
      ...t,
      cells: Object.fromEntries(methods.map((m) => [m, {
        accuracy: r.metrics?.[m]?.accuracy ?? null, f1: r.metrics?.[m]?.f1 ?? null, coverage: r.metrics?.[m]?.coverage ?? null,
        deltaAccuracy: r.degradation?.[m]?.accuracy ?? null, deltaF1: r.degradation?.[m]?.f1 ?? null,
        change: r.prediction_change_rate?.[m] ?? null, shift: r.mean_abs_score_shift?.[m] ?? null,
      }])),
    };
  });
  return [original, ...rows];
}

/** Per method: mean prediction-change rate over all transforms and the transform with the largest accuracy drop. */
export function stabilitySummary(experiment) {
  const rows = robustnessRows(experiment).slice(1);
  return robustnessMethods(experiment).map((m) => {
    const changes = rows.map((r) => r.cells[m].change).filter((v) => v !== null);
    let worst = null;
    rows.forEach((r) => {
      const d = r.cells[m].deltaAccuracy;
      if (d !== null && (worst === null || d < worst.delta)) worst = { delta: d, label: r.label };
    });
    return {
      key: m, label: METHOD_LABELS[m],
      meanChange: changes.length ? changes.reduce((a, b) => a + b, 0) / changes.length : null,
      worst,
    };
  });
}

export function robustnessCsv(experiment) {
  const rob = experiment.robustness;
  const header = [
    'transform', 'transform_params', 'method', 'accuracy_pct', 'f1_pct', 'coverage_pct', 'accuracy_change_pts',
    'f1_change_pts', 'prediction_change_pct', 'mean_abs_score_shift_pts', 'seed', 'experiment_id',
    'dataset_fingerprint_sha256', 'mock_data',
  ];
  const lines = [];
  robustnessRows(experiment).forEach((row) => {
    Object.entries(row.cells).forEach(([m, c]) => {
      lines.push([
        row.label, JSON.stringify(row.params), METHOD_LABELS[m], pts(c.accuracy), pts(c.f1), pts(c.coverage),
        pts(c.deltaAccuracy), pts(c.deltaF1), pts(c.change), pts(c.shift), rob?.seed ?? '', experiment.id,
        experiment.dataset?.fingerprint_sha256 || '', experiment.mock ? 'yes' : 'no',
      ].map(csvCell).join(','));
    });
  });
  return [header.join(','), ...lines].join('\n') + '\n';
}
