// Research Lab formatting. MOCK DATA: the experiment below is invented for the test and flagged mock: true;
// it is never shown as a real result.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CHART_METRICS, METHOD_COLORS, experimentCsv, metricRows } from '../src/api/researchFormat.js';

const cm = { tp: 2, fp: 1, tn: 1, fn: 1 };
const m = { accuracy: 0.6, precision: 2 / 3, recall: 2 / 3, f1: 2 / 3, specificity: 0.5, false_positive_rate: 0.5,
  coverage: 5 / 6, confusion_matrix: cm, inference_ms: { mean: 12.345 } };
const MOCK = {
  id: '20261220T000000Z-deadbeef', name: 'Mock', mock: true,
  dataset: { fingerprint_sha256: 'abc123', samples: 6, ai: 3, real: 3 },
  models: { detectra: { model_id: 's-gehring/detectra-openfake', revision: 'r1', threshold: 0.5, rule: 'AI probability >= threshold' } },
  metrics: { detectra: m, smaug: { ...m, specificity: null, false_positive_rate: null }, univfd: m, majority_vote: m },
};

test('rows carry every benchmark metric, blank when not computable', () => {
  const rows = metricRows(MOCK);
  assert.deepEqual(rows.map((r) => r.key), ['detectra', 'smaug', 'univfd', 'majority_vote']);
  assert.equal(rows[0].specificity, '50.0');
  assert.equal(rows[0].fpr, '50.0');
  assert.equal(rows[0].meanMs, '12.3');
  assert.equal(rows[0].modelId, 's-gehring/detectra-openfake');
  assert.equal(rows[1].specificity, '');
});

test('CSV records metrics, model version, threshold, dataset fingerprint and the mock flag', () => {
  const [header, first] = experimentCsv(MOCK).trim().split('\n');
  const cols = header.split(',');
  const values = first.split(',');
  const get = (name) => values[cols.indexOf(name)];
  assert.equal(get('specificity_pct'), '50.0');
  assert.equal(get('false_positive_rate_pct'), '50.0');
  assert.equal(get('model_version'), 'r1');
  assert.equal(get('threshold'), '0.5');
  assert.equal(get('dataset_fingerprint_sha256'), 'abc123');
  assert.equal(get('mock_data'), 'yes');
});

test('every method has a fixed chart colour and the chart covers the higher-is-better rates', () => {
  assert.equal(new Set(Object.values(METHOD_COLORS)).size, 4);
  assert.deepEqual(CHART_METRICS.map(([k]) => k), ['accuracy', 'precision', 'recall', 'f1', 'specificity']);
});
