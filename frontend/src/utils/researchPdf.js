// Research Lab experiment report as a PDF (jsPDF, loaded only when a report is requested).
import { METHOD_LABELS, datasetText, mcnemarRows, metricRows, robustnessRows, statisticsRows } from '../api/researchFormat.js';

/** Builds the experiment report; returns the jsPDF document (the caller saves or inspects it). */
export async function buildExperimentPdf(experiment) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  let y = 56;
  const line = (text, size = 10, gap = 16) => {
    doc.setFontSize(size);
    doc.splitTextToSize(String(text), 500).forEach((part) => { // long text wraps instead of running off the page
      if (y > 790) { doc.addPage(); y = 56; }
      doc.text(part, 48, y);
      y += gap;
    });
  };
  line('TrustWeave Research Lab - Experiment report', 15, 24);
  if (experiment.mock) line('MOCK DATA - produced with stand-in detectors for testing; not a real measurement.', 11, 20);
  line(`Experiment: ${experiment.name} (${experiment.id})`);
  line(`Created: ${experiment.created_at}`);
  line(`Dataset: ${datasetText(experiment.dataset, experiment.modality)}`);
  if (experiment.incomplete) line(`INCOMPLETE: not run - ${experiment.incomplete.not_run.map((k) => METHOD_LABELS[k] || k).join(', ')}. ${experiment.incomplete.reason}`, 8, 12);
  if (experiment.dataset?.source) line(`Source: ${experiment.dataset.source} (${experiment.dataset.format || 'manifest'})`, 9);
  if (experiment.dataset?.fingerprint_sha256) line(`Dataset fingerprint (SHA-256): ${experiment.dataset.fingerprint_sha256}`, 8);
  line('Positive class: AI-generated. Values are percentages of decided samples; inconclusive results are abstentions.', 9, 26);
  line('Method | Acc | Prec | Recall | F1 | Spec | FPR | Coverage | Mean ms | TP FP TN FN', 9);
  metricRows(experiment).forEach((r) => {
    line(`${r.label} | ${r.accuracy} | ${r.precision} | ${r.recall} | ${r.f1} | ${r.specificity} | ${r.fpr} | ${r.coverage} | `
      + `${r.meanMs} | ${r.cm.tp} ${r.cm.fp} ${r.cm.tn} ${r.cm.fn}`, 9);
  });
  y += 6;
  line('Models and thresholds', 10);
  metricRows(experiment).forEach((r) => {
    if (r.modelId || r.rule) line(`${r.label}: ${r.modelId}${r.revision ? ` @ ${String(r.revision).slice(0, 12)}` : ''}${r.threshold !== '' ? ` · threshold ${r.threshold}` : ''} · ${r.rule}`, 8, 13);
  });
  const env = experiment.environment;
  if (env?.python) line(`Environment: Python ${env.python}, ${Object.entries(env.packages || {}).map(([k, v]) => `${k} ${v ?? 'n/a'}`).join(', ')}`, 8);
  const adaptive = experiment.fusion?.adaptive_logistic;
  if (experiment.fusion) {
    y += 6;
    line('Experimental fusion (research only; production still uses the majority vote)', 10);
    Object.entries(experiment.fusion.methods || {}).forEach(([k, d]) => line(`${METHOD_LABELS[k] || k}: ${d}`, 7, 11));
    if (adaptive?.available) {
      line(`Adaptive fusion: ${adaptive.folds}-fold cross-validation, seed ${adaptive.seed}; weights (all data, for interpretation): `
        + Object.entries(adaptive.weights_all_data).map(([k, v]) => `${k} ${v}`).join(', '), 7, 11);
    } else if (adaptive) line(`Adaptive fusion not available: ${adaptive.reason}`, 7, 11);
  }
  if (experiment.robustness) {
    y += 8;
    line(`Robustness testing (seed ${experiment.robustness.seed}; transforms applied in memory, dataset files unchanged)`, 10);
    line('Per method: accuracy % (change in points) · F1 % (change) · answers changed %', 7, 12);
    robustnessRows(experiment).forEach((row) => {
      line(`${row.label}${Object.keys(row.params || {}).length ? ` ${JSON.stringify(row.params)}` : ''}`, 8, 12);
      Object.entries(row.cells).forEach(([m, c]) => {
        const f = (v) => (v === null || v === undefined ? 'n/a' : (v * 100).toFixed(1));
        line(`   ${METHOD_LABELS[m]}: ${f(c.accuracy)} (${f(c.deltaAccuracy)}) · ${f(c.f1)} (${f(c.deltaF1)}) · ${f(c.change)}`, 7, 10);
      });
    });
  }
  if (experiment.statistics) {
    const st = experiment.statistics;
    y += 8;
    line(`Statistical evaluation (95% percentile bootstrap, ${st.resamples} resamples, seed ${st.seed}; see docs/research/STATISTICS.md)`, 10);
    line('Method | ROC-AUC [CI] | PR-AUC [CI] | Brier [CI] | ECE [CI] | MCE | Accuracy % [CI] | F1 % [CI]', 7, 12);
    statisticsRows(experiment).forEach((r) => {
      const v = (value, ci) => (value ? `${value} ${ci}` : 'n/a');
      line(r.labelOnly
        ? `${r.label} | label only (no probability) | Accuracy ${v(r.accuracy, r.accuracyCi)} | F1 ${v(r.f1, r.f1Ci)}`
        : `${r.label} | ${v(r.auc, r.aucCi)} | ${v(r.prAuc, r.prAucCi)} | ${v(r.brier, r.brierCi)} | ${v(r.ece, r.eceCi)} | ${r.mce || 'n/a'} | `
          + `${v(r.accuracy, r.accuracyCi)} | ${v(r.f1, r.f1Ci)}`, 7, 11);
    });
    const pairs = mcnemarRows(experiment);
    if (pairs.length) {
      line('McNemar (exact, two-sided; Holm-adjusted): A vs B | paired | only A right | only B right | p | p Holm', 7, 12);
      pairs.forEach((p) => line(`${p.a} vs ${p.b} | ${p.paired} | ${p.aOnly} | ${p.bOnly} | ${p.p} | ${p.pHolm}`, 7, 11));
    } else line('McNemar: needs at least two methods on the same samples.', 7, 11);
  }
  y += 10;
  line('Measured results on this dataset only; they are not a general accuracy claim.', 9);
  return doc;
}
