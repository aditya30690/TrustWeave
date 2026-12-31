// Pure formatting helpers for Research Lab results (no network, no Vite-only imports: unit-testable in Node).

export const METHOD_LABELS = {
  detectra: 'Detectra-OpenFake',
  smaug: 'Smaug',
  univfd: 'UnivFD',
  majority_vote: 'Majority vote (production)',
  mean_probability: 'Mean probability (experimental)',
  confidence_weighted: 'Confidence-weighted vote (experimental)',
  adaptive_logistic: 'Adaptive logistic fusion (experimental)',
  voiceguard: 'VoiceGuard (AASIST, voice)',
};

/** "40 clips (20 spoofed, 20 bona fide)" or "60 images (30 AI-generated, 30 real)". */
export function datasetText(d = {}, modality = 'image') {
  const voice = modality === 'voice';
  return `${d.samples} ${voice ? 'clips' : 'images'} (${d.ai} ${voice ? 'spoofed' : 'AI-generated'}, ${d.real} ${voice ? 'bona fide' : 'real'})`;
}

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
  voiceguard: '#5D3A9B',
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

// ---------- Phase 5: explainability (plain-language text; pure, unit-tested) ----------

/**
 * Honest wording for a detector score: the raw 0-1 output against the 0.5 decision threshold. These scores are not
 * calibrated probabilities, so the text never calls the distance from 0.5 "confidence" or reliability.
 */
export function scoreText(score) {
  if (score === null || score === undefined) return 'returned no score';
  const pct = (score * 100).toFixed(1);
  const gap = Math.abs(score - 0.5) * 100;
  const side = score >= 0.5 ? 'above' : 'below';
  const verdict = score >= 0.5 ? 'AI-generated' : 'authentic';
  const near = gap < 10 ? ' (near the threshold, so small changes to the image could flip it)' : '';
  return `scored ${pct}%, ${gap.toFixed(1)} points ${side} the 50% threshold, so it answers ${verdict}${near}`;
}

const position = (r, c, rows, cols) => {
  const v = rows === 1 ? 'middle' : r < rows / 3 ? 'top' : r >= (2 * rows) / 3 ? 'bottom' : 'middle';
  const h = cols === 1 ? 'centre' : c < cols / 3 ? 'left' : c >= (2 * cols) / 3 ? 'right' : 'centre';
  return v === 'middle' && h === 'centre' ? 'centre' : `${v} ${h}`.replace('middle ', '');
};

/** The cells that pushed the score most towards AI and towards authentic. */
export function heatmapPeaks(heatmap) {
  let up = null;
  let down = null;
  heatmap.values.forEach((row, r) => row.forEach((v, c) => {
    if (up === null || v > up.v) up = { v, r, c };
    if (down === null || v < down.v) down = { v, r, c };
  }));
  return { up, down, maxAbs: Math.max(Math.abs(up?.v ?? 0), Math.abs(down?.v ?? 0)) };
}

/** Plain-language summary of one explanation result. */
export function explanationText(result) {
  const h = result.heatmap;
  const lines = [`${result.detector_name} ${scoreText(result.ai_score)}.`];
  const { up, down, maxAbs } = heatmapPeaks(h);
  if (result.method === 'occlusion') {
    if (maxAbs < 0.02) {
      lines.push('Blurring any single region changed the AI probability by less than 2 points, so this answer does not depend on one area of the image.');
    } else {
      if (up && up.v >= 0.02) lines.push(`Blurring the ${position(up.r, up.c, h.rows, h.cols)} region lowered the AI probability the most (by ${(up.v * 100).toFixed(1)} points): the model relied on it when leaning towards AI-generated.`);
      if (down && down.v <= -0.02) lines.push(`Blurring the ${position(down.r, down.c, h.rows, h.cols)} region raised the AI probability (by ${(-down.v * 100).toFixed(1)} points): that region made the image look more authentic to the model.`);
    }
  } else {
    if (up && up.v > 0) lines.push(`Inside the analysed centre crop, the ${position(up.r, up.c, h.rows, h.cols)} area pushed the model's AI score up most strongly.`);
    if (down && down.v < 0) lines.push(`The ${position(down.r, down.c, h.rows, h.cols)} area pushed it towards authentic most strongly.`);
    lines.push('UnivFD only analyses the 224×224-pixel centre of the image; the outlined box shows that area.');
  }
  lines.push('Highlighted regions are where the model looked, not confirmed edited or generated areas.');
  return lines;
}

/** Agreement between the detectors explained so far (one result per detector). */
export function disagreementText(results) {
  const byDetector = Object.values(results);
  if (byDetector.length < 2) return '';
  const ai = byDetector.filter((r) => r.prediction === 'ai').map((r) => r.detector_name);
  const real = byDetector.filter((r) => r.prediction !== 'ai').map((r) => r.detector_name);
  if (!ai.length || !real.length) {
    return `The ${byDetector.length} explained detectors agree: ${ai.length ? 'AI-generated' : 'authentic'}. Their heatmaps can still differ because each model uses different cues.`;
  }
  let text = `The detectors disagree: ${ai.join(' and ')} lean${ai.length === 1 ? 's' : ''} AI-generated, ${real.join(' and ')} lean${real.length === 1 ? 's' : ''} authentic.`;
  if (byDetector.length === 3) text += ` The production majority vote (2 of 3) would report ${ai.length >= 2 ? 'AI-generated' : 'authentic'}.`;
  return `${text} Comparing their heatmaps shows which parts of the image each model relied on.`;
}

// ---------- Phase 6: region scan findings (plain language; pure, unit-tested) ----------

export function boxPosition([l, t, r, b]) {
  const cx = (l + r) / 2;
  const cy = (t + b) / 2;
  const v = cy < 0.4 ? 'top' : cy > 0.6 ? 'bottom' : '';
  const h = cx < 0.4 ? 'left' : cx > 0.6 ? 'right' : '';
  return `${v} ${h}`.trim() || 'centre';
}

/** Overall findings of a region scan, as sentences. Never states that a region was manipulated. */
export function regionFindings(scan, names = METHOD_LABELS) {
  const f = scan.findings;
  const lines = [];
  Object.entries(f.detectors).forEach(([det, d]) => {
    const name = names[det] || det;
    const where = boxPosition(scan.patches[d.max_patch].box);
    let line = `${name}: whole image ${(d.whole * 100).toFixed(1)}%; patches from ${(d.min * 100).toFixed(1)}% to ${(d.max * 100).toFixed(1)}% `
      + `(highest in the ${where}); ${d.patches_above} of ${f.patches} patches at or above the 50% threshold.`;
    if (d.regional_signal) line += ' Regional AI signal: some patches score above the threshold although the whole image does not.';
    else if (d.spread < 0.15) line += ' Scores are similar across the image (no region stands out).';
    lines.push(line);
  });
  if (f.patches_detectors_disagree !== null && f.patches_detectors_disagree !== undefined) {
    lines.push(f.patches_detectors_disagree === 0
      ? `The detectors agree on every patch (${f.patches_all_detectors_above} flagged by all).`
      : `The detectors disagree on ${f.patches_detectors_disagree} of ${f.patches} patches; ${f.patches_all_detectors_above} are flagged by all of them.`);
  }
  lines.push(f.any_regional_signal
    ? 'Overall: a regional AI signal worth inspecting. This is not a confirmed manipulated region; localisation accuracy has not been validated.'
    : 'Overall: no regional AI signal beyond the whole-image result. This does not prove the image is unedited.');
  return lines;
}

/** Patches ordered by their highest detector score (for the regional score table). */
export function rankedPatches(scan, limit = 8) {
  return scan.patches
    .map((p, index) => ({ index, ...p, top: Math.max(...Object.values(p.scores)) }))
    .sort((a, b) => b.top - a.top)
    .slice(0, limit);
}

// ---------- Phase 7: audio-video consistency (lip-sync) screening ----------

/** "1:05.3" style clock for timeline positions. */
export function clock(seconds) {
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  const rest = (s - m * 60).toFixed(1).padStart(4, '0');
  return `${m}:${rest}`;
}

function scale01(values, low, high) {
  const span = high - low;
  return values.map((v) => (v === null || v === undefined || !(span > 0) ? null : Math.max(0, Math.min(1, (v - low) / span))));
}

function percentile(values, p) {
  const known = values.filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
  if (!known.length) return null;
  return known[Math.min(known.length - 1, Math.floor(p * (known.length - 1)))];
}

/**
 * Timeline series on a shared relative 0-1 scale (display only; the measurements use the raw values):
 * speech-band level from the clip's 10th percentile (noise floor) to its maximum, mouth movement from 0 to its
 * 95th percentile. `null` marks samples with no audio or no measured mouth.
 */
export function avSeries(timeline) {
  const level = timeline.audio_db;
  const floor = percentile(level, 0.1);
  const top = percentile(level, 1);
  const mouthTop = percentile(timeline.mouth, 0.95);
  return {
    t: level.map((_, i) => i / timeline.rate),
    level: floor === null ? level.map(() => null) : scale01(level, floor, top),
    mouth: mouthTop ? scale01(timeline.mouth, 0, mouthTop) : timeline.mouth.map(() => null),
    speech: timeline.speech,
    faces: timeline.faces,
  };
}

const fmtR = (r) => (r === null || r === undefined ? 'not measurable' : r.toFixed(2));
const share = (x) => `${Math.round(x * 100)}%`;

/** Measured signals only (numbers the server computed), in plain language. */
export function avMeasured(result) {
  const m = result.measurements;
  const v = result.video;
  const lines = [
    `Analysed ${m.seconds} s${v.truncated ? ` (the first ${m.seconds} s of a ${Math.round(v.duration_seconds)} s video)` : ''}; audio track: ${v.has_audio ? 'present' : 'none'}.`,
  ];
  if (v.has_audio) lines.push(`Speech-band activity in ${share(m.speech_share)} of the time.`);
  lines.push(`A face was detected in ${share(m.face_share)} of samples${m.multiple_faces_share > 0 ? `; more than one face in ${share(m.multiple_faces_share)}` : ''}.`);
  if (v.has_audio && m.comparable_speech_seconds > 0) {
    lines.push(`${m.comparable_speech_seconds} s had both speech and a measurable mouth.`);
    lines.push(`Correlation of mouth movement with speech: ${fmtR(m.r_at_zero_shift)} with no shift; best ${fmtR(m.r_at_best_shift)}`
      + `${m.best_shift_seconds === null ? '' : ` at ${m.best_shift_seconds > 0 ? '+' : ''}${m.best_shift_seconds.toFixed(1)} s (positive = audio later)`}.`);
    if (m.mouth_motion_speech !== null && m.mouth_motion_silence !== null && m.mouth_motion_silence > 0) {
      lines.push(`Mouth movement during speech was ${(m.mouth_motion_speech / m.mouth_motion_silence).toFixed(2)}× that during silence.`);
    }
  }
  return lines;
}

const INSUFFICIENT = new Set(['NO_AUDIO', 'SILENT', 'NO_FACE', 'INSUFFICIENT']);
export const avInsufficient = (result) => INSUFFICIENT.has(result.reading.code);

/** Plain text for one suspicious range. */
export const avRangeText = (r, i) => `${i + 1}. ${clock(r.start)}–${clock(r.end)}: ${r.explanation}.`;

// ---------- Phase 8: controlled validation studies (app/research/validate.py) ----------

/** Plain-language lines built only from a study's recorded counts. */
export function validationSummary(study) {
  const s = study.summary || {};
  if (study.study === 'avsync') {
    return [
      `Aligned (genuine) videos: ${s.aligned_flagged} of ${s.aligned_videos} wrongly flagged; ${s.aligned_no_mismatch} read as "no mismatch" (the rest inconclusive).`,
      `Audio shifted by 0.5–1.0 s: ${s.shifted_flagged} of ${s.shifted_videos} flagged; ${s.shifted_offset_with_correct_direction} reported as an offset in the correct direction`
        + `${s.shift_abs_error_s?.length ? ` (shift error ${Math.min(...s.shift_abs_error_s)}–${Math.max(...s.shift_abs_error_s)} s)` : ''}.`,
      `Another speaker's audio: ${s.swapped_flagged_or_inconclusive} of ${s.swapped_videos} flagged or inconclusive (not read as consistent).`,
    ];
  }
  if (study.study === 'regions') {
    return [
      `The highest-scoring patch covered the pasted region in ${s.top_patch_covers_splice} of ${s.spliced_images} spliced images (chance would give about ${s.chance_expected}).`,
      `A regional AI signal was reported for ${s.regional_signal_spliced} of ${s.spliced_images} spliced and ${s.regional_signal_authentic} of ${s.authentic_images} unedited images.`,
    ];
  }
  if (study.study === 'xai') {
    const signed = (v) => `${v > 0 ? '−' : '+'}${Math.abs(v * 100).toFixed(1)}`;
    const lines = [
      `Blurring the 3 most important cells lowered the score more (or raised it less) than blurring 3 random cells in ${s.top_drop_larger} of ${s.images} images.`,
      `Mean score change: ${signed(s.mean_drop_top)} points for the most important cells vs ${signed(s.mean_drop_random)} for random cells.`,
    ];
    if (s.mean_drop_random < 0) lines.push('Blurring raised this detector’s score on average, so the test is confounded by the blur itself; read it with care.');
    return lines;
  }
  return [];
}

/** Per-item rows of a study as CSV (values exactly as recorded). */
export function validationCsv(study) {
  const rows = study.rows || [];
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  const cell = (v) => {
    const t = v === null || v === undefined ? '' : Array.isArray(v) ? v.join(' ') : String(v);
    return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return [keys.join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\n');
}

// ---------- P8.3: statistics (ranking, calibration, uncertainty, paired tests) ----------
// Values come from the experiment's "statistics" block (computed from the recorded answers only; see
// docs/research/STATISTICS.md). Nothing is filled in: a value that could not be computed stays blank.

const dec = (value, digits = 3) => (value === null || value === undefined ? '' : value.toFixed(digits));

/** "[0.806–0.963]" (or "[66.7–88.3]" for percentages); blank without an interval. */
export function ciText(ci, percent = false) {
  if (!ci || ci.low === null || ci.low === undefined) return '';
  const f = (v) => (percent ? (v * 100).toFixed(1) : v.toFixed(3));
  return `[${f(ci.low)}–${f(ci.high)}]`;
}

/** P-values: three decimals, or "< 0.001". */
export function pText(p) {
  if (p === null || p === undefined) return '';
  return p < 0.001 ? '< 0.001' : p.toFixed(3);
}

/** One row per method that has statistics, in the usual method order. */
export function statisticsRows(experiment) {
  const methods = experiment.statistics?.methods || {};
  return Object.entries(METHOD_LABELS)
    .filter(([key]) => methods[key])
    .map(([key, label]) => {
      const s = methods[key];
      const score = s.score_metrics;
      const t = s.threshold_metrics || {};
      const v = (name) => score?.[name] || {};
      return {
        key, label,
        labelOnly: !score,
        scored: score?.scored ?? null,
        unscored: score?.unscored ?? null,
        auc: dec(v('roc_auc').value), aucCi: ciText(v('roc_auc').ci),
        prAuc: dec(v('pr_auc').value), prAucCi: ciText(v('pr_auc').ci),
        brier: dec(v('brier').value), brierCi: ciText(v('brier').ci),
        ece: dec(v('ece').value), eceCi: ciText(v('ece').ci),
        mce: dec(score?.reliability?.mce),
        accuracy: pct(t.accuracy?.value), accuracyCi: ciText(t.accuracy?.ci, true),
        f1: pct(t.f1?.value), f1Ci: ciText(t.f1?.ci, true),
        recall: pct(t.recall?.value), recallCi: ciText(t.recall?.ci, true),
        specificity: pct(t.specificity?.value), specificityCi: ciText(t.specificity?.ci, true),
      };
    });
}

/** ROC curves for the methods that recorded probabilities: [{key, label, auc, points: [{fpr, tpr, threshold}]}]. */
export function rocSeries(experiment) {
  const methods = experiment.statistics?.methods || {};
  return Object.entries(METHOD_LABELS)
    .filter(([key]) => methods[key]?.score_metrics?.roc_curve)
    .map(([key, label]) => ({
      key, label,
      auc: methods[key].score_metrics.roc_auc?.value ?? null,
      points: methods[key].score_metrics.roc_curve,
    }));
}

/** Reliability-diagram bins of one method (all bins, empty ones with count 0), or null without probabilities. */
export function reliabilityBins(experiment, method) {
  const r = experiment.statistics?.methods?.[method]?.score_metrics?.reliability;
  return r?.bins ? r.bins : null;
}

/** McNemar comparisons, one row per pair of methods. */
export function mcnemarRows(experiment) {
  return Object.values(experiment.statistics?.mcnemar || {}).map((m) => ({
    key: `${m.a}|${m.b}`,
    a: METHOD_LABELS[m.a] || m.a,
    b: METHOD_LABELS[m.b] || m.b,
    paired: m.paired_samples, aOnly: m.a_only_correct, bOnly: m.b_only_correct,
    p: pText(m.p_value), pHolm: pText(m.p_value_holm),
  }));
}

export function statisticsCsv(experiment) {
  const s = experiment.statistics || {};
  const header = [
    'method', 'scored', 'roc_auc', 'roc_auc_ci', 'pr_auc', 'pr_auc_ci', 'brier', 'brier_ci', 'ece', 'ece_ci', 'mce',
    'accuracy_pct', 'accuracy_ci_pct', 'f1_pct', 'f1_ci_pct', 'recall_pct', 'recall_ci_pct', 'specificity_pct',
    'specificity_ci_pct', 'bootstrap_resamples', 'seed', 'experiment_id', 'mock_data',
  ];
  const lines = statisticsRows(experiment).map((r) => [
    r.label, r.scored ?? '', r.auc, r.aucCi, r.prAuc, r.prAucCi, r.brier, r.brierCi, r.ece, r.eceCi, r.mce,
    r.accuracy, r.accuracyCi, r.f1, r.f1Ci, r.recall, r.recallCi, r.specificity, r.specificityCi,
    s.resamples ?? '', s.seed ?? '', experiment.id, experiment.mock ? 'yes' : 'no',
  ].map(csvCell).join(','));
  const pairs = mcnemarRows(experiment);
  const tail = pairs.length
    ? ['', 'method_a,method_b,paired_samples,a_only_correct,b_only_correct,p_value_exact,p_value_holm',
      ...pairs.map((p) => [p.a, p.b, p.paired, p.aOnly, p.bOnly, p.p, p.pHolm].map(csvCell).join(','))]
    : [];
  return [header.join(','), ...lines, ...tail].join('\n') + '\n';
}

// ---------- W.3 model cards ----------
export const VERSION_STATUS = {
  current: 'Installed version: current',
  other_version: 'Measured with another model version: not current',
  not_recorded: 'Model version not recorded in the result file: cannot be confirmed as current',
};

/** "c84565e5bf…" for a revision or weights hash; "not found" when the file is missing. */
export function versionText(installed = {}) {
  const v = installed.revision || installed.weights_sha256;
  if (!v) return 'not found on this server';
  return `${installed.revision ? 'revision' : 'weights sha256'} ${v.slice(0, 12)}`;
}

/** One line of measured values for a model card, only from the result file (blank parts are dropped). */
export function measuredText(m) {
  const parts = [];
  const add = (label, value) => value && parts.push(`${label} ${value}`);
  add('accuracy', m.metrics?.accuracy == null ? '' : `${pct(m.metrics.accuracy)} % ${ciText(m.accuracy_ci, true)}`.trim());
  add('ROC-AUC', m.roc_auc?.value == null ? '' : `${dec(m.roc_auc.value)} ${ciText(m.roc_auc.ci)}`.trim());
  add('ECE', m.ece?.value == null ? '' : dec(m.ece.value));
  add('false-positive rate', m.metrics?.false_positive_rate == null ? '' : `${pct(m.metrics.false_positive_rate)} %`);
  add('false-negative rate', m.metrics?.false_negative_rate == null ? '' : `${pct(m.metrics.false_negative_rate)} %`);
  add('mean time', m.mean_ms == null ? '' : `${Math.round(m.mean_ms)} ms`);
  return parts.length ? `${m.samples} samples: ${parts.join(', ')}` : `${m.samples} samples`;
}

/** Scored samples per class, from the reliability bins (positives = sum of count x observed AI share). */
export function scoredClassCounts(score) {
  const bins = score?.reliability?.bins || [];
  const total = bins.reduce((sum, b) => sum + (b.count || 0), 0);
  const positives = Math.round(bins.reduce((sum, b) => sum + (b.count ? b.count * b.observed_ai_rate : 0), 0));
  return { total, positives, negatives: total - positives };
}

// ---------- W.1 precision-recall curves ----------
/**
 * Precision-recall curves, derived exactly from data already in the statistics block (no recomputation, works for
 * older result files): the ROC points give TPR and FPR at every distinct threshold, and the reliability bins give
 * the class counts (positives = sum of count x observed AI share). At each threshold recall = TPR and
 * precision = TP / (TP + FP) = TPR*P / (TPR*P + FPR*N). The first ROC point (nothing flagged) has no precision and
 * is left out. `ap` is the backend's average precision (step-wise, not interpolated); `prevalence` is the share of
 * AI samples, i.e. the precision of a random classifier (the chance line). Methods without both classes are omitted.
 */
export function prSeries(experiment) {
  const methods = experiment.statistics?.methods || {};
  return Object.entries(METHOD_LABELS)
    .filter(([key]) => methods[key]?.score_metrics?.roc_curve && methods[key]?.score_metrics?.reliability?.bins)
    .map(([key, label]) => {
      const score = methods[key].score_metrics;
      const { total, positives, negatives } = scoredClassCounts(score);
      if (!positives || !negatives) return null;
      const points = score.roc_curve
        .filter((p) => p.tpr > 0 || p.fpr > 0)
        .map((p) => {
          const tp = p.tpr * positives;
          const fp = p.fpr * negatives;
          return { recall: p.tpr, precision: tp + fp > 0 ? tp / (tp + fp) : null, threshold: p.threshold };
        })
        .filter((p) => p.precision !== null);
      return { key, label, ap: score.pr_auc?.value ?? null, prevalence: positives / total, positives, negatives, points };
    })
    .filter(Boolean);
}

/** Step-wise average precision from PR points (sum of recall gain x precision); used to cross-check the backend. */
export function averagePrecisionFromPoints(points) {
  let previous = 0;
  let ap = 0;
  for (const p of points) {
    ap += (p.recall - previous) * p.precision;
    previous = p.recall;
  }
  return ap;
}

/** Methods an experiment lists but did not evaluate (for example blocked by the memory safeguard), with the reason. */
export function notEvaluated(experiment) {
  const missing = experiment.incomplete?.not_run || [];
  return missing.map((key) => METHOD_LABELS[key] || key);
}

// ---- Dataset Quality & Bias Monitor (app/research/dataset_audit.py) ------------------------------------------------
export const SEVERITY_LABELS = { high: 'High', medium: 'Medium', info: 'Note' };

// "ai: PNG 25, JPEG 5 · real: JPEG 19, TIFF 10"
export function breakdownText(perClass = {}) {
  return Object.entries(perClass)
    .map(([label, values]) => `${label}: ${Object.entries(values).map(([v, n]) => `${v} ${n}`).join(', ')}`)
    .join(' · ');
}

// One row per audited property, strongest shortcut first. `flag` is the severity of its warning, if any.
export function auditAttributeRows(audit) {
  const flagged = Object.fromEntries((audit?.warnings || [])
    .filter((w) => w.code?.startsWith('shortcut_')).map((w) => [w.code.slice('shortcut_'.length), w.severity]));
  return Object.entries(audit?.attributes || {})
    .map(([key, a]) => ({
      key, title: a.title, accuracy: a.accuracy, majority: a.majority_class_rate, lift: a.lift, v: a.cramers_v,
      breakdown: breakdownText(a.per_class), flag: flagged[key] || null,
    }))
    .sort((x, y) => (y.v ?? 0) - (x.v ?? 0));
}

// "ai/1.png (ai, train) ↔ real/near.jpg (real, test)"
export function duplicateMembersText(members = []) {
  return members.map((m) => `${m.path} (${[m.label, m.split].filter(Boolean).join(', ')})`).join(' ↔ ');
}

// ---------- Threshold and operating-point analysis ----------
/**
 * Where a detector would operate under different decision rules, read from the stored ROC points (each point is
 * "AI if score >= threshold"; the first point, threshold null, flags nothing). No recomputation, so it also works
 * for older result files.
 *  - kind 'threshold': the rule "AI if score >= value"; its point is the one with the smallest stored threshold
 *    >= value (no score lies between the two), or the first point if every score is below value.
 *  - kind 'fpr': the most sensitive rule whose false-positive rate on this dataset is at most the target (largest
 *    TPR with FPR <= target). The threshold is chosen on the same images it is evaluated on, so it is optimistic;
 *    and with N real images the FPR moves in steps of 1/N, so a target below 1/N can only be met with 0 false
 *    positives (`belowResolution`).
 * Accuracy = (TPR*P + (1 - FPR)*N) / (P + N) over the scored samples.
 */
export const OPERATING_POINTS = [
  { key: 'threshold_050', kind: 'threshold', value: 0.5, label: 'Threshold 0.50', note: 'TrustWeave production rule' },
  { key: 'fpr_01', kind: 'fpr', value: 0.01, label: '≤ 1 % false positives', note: 'threshold chosen on this dataset' },
  { key: 'fpr_05', kind: 'fpr', value: 0.05, label: '≤ 5 % false positives', note: 'threshold chosen on this dataset' },
  { key: 'threshold_095', kind: 'threshold', value: 0.95, label: 'Threshold 0.95', methods: ['detectra'],
    note: 'Detectra authors’ threshold (fixed in advance), applied to TrustWeave’s single-crop score' },
];

const EPSILON = 1e-9;

export function operatingPoint(points, positives, negatives, rule) {
  if (!points?.length || !positives || !negatives) return null;
  let chosen;
  if (rule.kind === 'threshold') {
    const flagged = points.filter((p) => p.threshold != null && p.threshold >= rule.value - EPSILON);
    chosen = flagged.length ? flagged.reduce((a, b) => (b.threshold < a.threshold ? b : a)) : points[0];
  } else {
    const allowed = points.filter((p) => p.fpr <= rule.value + EPSILON);
    chosen = allowed.reduce((a, b) => (b.tpr > a.tpr || (b.tpr === a.tpr && b.fpr < a.fpr) ? b : a), allowed[0]);
  }
  const tp = Math.round(chosen.tpr * positives);
  const fp = Math.round(chosen.fpr * negatives);
  return {
    ...rule,
    threshold: chosen.threshold,
    tpr: chosen.tpr,
    fpr: chosen.fpr,
    tp, fp, positives, negatives,
    accuracy: (tp + (negatives - fp)) / (positives + negatives),
    belowResolution: rule.kind === 'fpr' && rule.value < 1 / negatives,
  };
}

/** Operating points for every method with a stored ROC curve and both classes. */
export function operatingPointRows(experiment) {
  const methods = experiment.statistics?.methods || {};
  return Object.entries(METHOD_LABELS)
    .filter(([key]) => methods[key]?.score_metrics?.roc_curve)
    .map(([key, label]) => {
      const score = methods[key].score_metrics;
      const { positives, negatives } = scoredClassCounts(score);
      const rules = OPERATING_POINTS.filter((rule) => !rule.methods || rule.methods.includes(key));
      const points = rules.map((rule) => operatingPoint(score.roc_curve, positives, negatives, rule));
      return points.every(Boolean) ? { key, label, positives, negatives, unscored: score.unscored || 0, points } : null;
    })
    .filter(Boolean);
}

/** "AI if score ≥ 0.962", "spoof if score ≥ 1 − 4.1e-4" (very high cuts are not rounded up to 1), or "flags nothing". */
export function thresholdRuleText(threshold, positive = 'AI') {
  if (threshold == null) return 'flags nothing (above every score)';
  const value = threshold > 0.999 && threshold < 1 ? `1 − ${(1 - threshold).toExponential(1)}` : String(Number(threshold.toFixed(3)));
  return `${positive} if score ≥ ${value}`;
}

// ---------- R.E error analysis (app/research/error_analysis.py) ----------
export const ERROR_KIND_LABELS = { false_positive: 'False positive (real called AI)', false_negative: 'Missed AI image' };
const CASE_FACTS = ['format', 'resolution', 'jpeg_quality', 'exif', 'architecture', 'generator', 'real_source'];

// "PNG · >=512 px · camera metadata: no · GAN · GALIP": the facts of one misclassified image, in a fixed order.
export function errorCaseFacts(c = {}) {
  return CASE_FACTS.filter((k) => c[k] != null && c[k] !== '' && !(k === 'jpeg_quality' && c[k] === 'not JPEG'))
    .map((k) => (k === 'exif' ? `camera metadata: ${c[k]}` : k === 'jpeg_quality' ? `JPEG quality ${c[k]}` : c[k]))
    .join(' · ');
}

// One row per (property, class) breakdown: "PNG 6/25 (24%) · JPEG 1/5 (20%)", highest error rate first.
export function errorBreakdownRows(method) {
  const rows = [];
  Object.entries(method?.breakdown || {}).forEach(([key, b]) => {
    Object.entries(b.classes || {}).forEach(([label, groups]) => {
      const sorted = [...groups].sort((x, y) => y.error_rate - x.error_rate || y.images - x.images);
      rows.push({
        key: `${key}:${label}`, property: b.title, cls: label === 'ai' ? 'AI images (miss rate)' : 'Real images (false-positive rate)',
        text: sorted.map((g) => `${g.value} ${g.errors}/${g.images} (${Math.round(g.error_rate * 100)}%)`).join(' · '),
      });
    });
  });
  return rows;
}

// Within-class Fisher tests, smallest raw p-value first; `holdsAfterHolm` is p_holm < alpha.
export function errorTestRows(method, alpha = 0.05) {
  return [...(method?.within_class_tests || [])]
    .sort((x, y) => x.p_value - y.p_value)
    .map((t) => ({
      key: `${t.property}:${t.class}`, property: t.property.replace('_', ' + '), cls: t.class,
      comparison: `${t.a} ${t.a_errors} vs ${t.b} ${t.b_errors}`,
      p: pText(t.p_value), pHolm: pText(t.p_value_holm), holdsAfterHolm: t.p_value_holm < alpha,
    }));
}
