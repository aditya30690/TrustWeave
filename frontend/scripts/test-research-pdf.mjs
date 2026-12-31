// Research Lab PDF export (src/utils/researchPdf.js). MOCK DATA: the experiment is invented and flagged mock: true.
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExperimentPdf } from '../src/utils/researchPdf.js';

const m = { accuracy: 0.6, precision: 2 / 3, recall: 2 / 3, f1: 2 / 3, specificity: 0.5, false_positive_rate: 0.5,
  coverage: 5 / 6, confusion_matrix: { tp: 2, fp: 1, tn: 1, fn: 1 }, inference_ms: { mean: 12.3 } };
const MOCK = {
  id: '20261220T000000Z-deadbeef', name: 'Mock pilot', mock: true, created_at: '2026-12-20T00:00:00+00:00',
  dataset: { fingerprint_sha256: 'abc123', samples: 6, ai: 3, real: 3 },
  models: { detectra: { model_id: 's-gehring/detectra-openfake', revision: 'r1', threshold: 0.5 } },
  metrics: { detectra: m },
};

// jsPDF writes text with escaped parentheses and backslashes.
const has = (pdf, text) => pdf.includes(text.replace(/[\\()]/g, (c) => `\\${c}`));

test('experiment PDF: title, mock banner, dataset, metrics and the scope note', async () => {
  const pdf = (await buildExperimentPdf(MOCK)).output();
  assert.ok(pdf.startsWith('%PDF-'));
  for (const text of ['TrustWeave Research Lab - Experiment report', 'MOCK DATA', 'Mock pilot (20261220T000000Z-deadbeef)',
    'Dataset fingerprint (SHA-256): abc123', 'Measured results on this dataset only']) {
    assert.ok(has(pdf, text), `missing: ${text}`);
  }
  assert.doesNotMatch(pdf, /NaN|undefined/);
});

test('experiment PDF: an incomplete experiment says which methods were not run', async () => {
  const doc = await buildExperimentPdf({ ...MOCK, incomplete: { not_run: ['smaug', 'univfd'], reason: 'Not enough memory.' } });
  assert.ok(has(doc.output(), 'INCOMPLETE: not run - Smaug, UnivFD. Not enough memory.'));
  assert.equal(doc.getNumberOfPages(), 1);
});
