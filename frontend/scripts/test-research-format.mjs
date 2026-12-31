// Research Lab formatting. MOCK DATA: the experiment below is invented for the test and flagged mock: true;
// it is never shown as a real result.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHART_METRICS, METHOD_COLORS, METHOD_LABELS, boxPosition, disagreementText, rankedPatches, regionFindings, scoreText, experimentCsv, explanationText, heatmapPeaks, metricRows, robustnessCsv, robustnessRows, stabilitySummary,
  avInsufficient, avMeasured, avRangeText, avSeries, clock, datasetText, validationCsv, validationSummary,
  ciText, mcnemarRows, pText, reliabilityBins, rocSeries, statisticsCsv, statisticsRows,
  auditAttributeRows, breakdownText, duplicateMembersText,
  OPERATING_POINTS, operatingPoint, operatingPointRows, thresholdRuleText,
  errorBreakdownRows, errorCaseFacts, errorTestRows,
} from '../src/api/researchFormat.js';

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
  assert.equal(new Set(Object.values(METHOD_COLORS)).size, Object.keys(METHOD_LABELS).length);
  assert.deepEqual(Object.keys(METHOD_COLORS), Object.keys(METHOD_LABELS));
  assert.deepEqual(CHART_METRICS.map(([k]) => k), ['accuracy', 'precision', 'recall', 'f1', 'specificity']);
});

// MOCK robustness block (invented numbers, flagged mock: true).
const ROBUST = {
  ...MOCK,
  metrics: { ...MOCK.metrics, mean_probability: m },
  robustness: {
    seed: 7,
    transforms: [{ key: 'jpeg_30', label: 'JPEG quality 30', family: 'compression', params: { quality: 30 } },
      { key: 'blur_2', label: 'Gaussian blur r=2', family: 'blur', params: { radius: 2 } }],
    results: {
      jpeg_30: {
        metrics: { detectra: { ...m, accuracy: 0.4 }, mean_probability: { ...m, accuracy: 0.6 } },
        degradation: { detectra: { accuracy: -0.2, f1: -0.1 }, mean_probability: { accuracy: 0, f1: 0 } },
        prediction_change_rate: { detectra: 0.5, mean_probability: 0.1 },
        mean_abs_score_shift: { detectra: 0.12 },
      },
      blur_2: {
        metrics: { detectra: { ...m, accuracy: 0.5 }, mean_probability: { ...m, accuracy: 0.7 } },
        degradation: { detectra: { accuracy: -0.1, f1: null }, mean_probability: { accuracy: 0.1, f1: 0 } },
        prediction_change_rate: { detectra: 0.3, mean_probability: 0.3 },
        mean_abs_score_shift: { detectra: 0.05 },
      },
    },
  },
};

test('robustness rows start with the original images and carry changes per method', () => {
  const rows = robustnessRows(ROBUST);
  assert.deepEqual(rows.map((r) => r.key), ['original', 'jpeg_30', 'blur_2']);
  assert.deepEqual(Object.keys(rows[0].cells), ['detectra', 'mean_probability']);
  assert.equal(rows[1].cells.detectra.deltaAccuracy, -0.2);
  assert.equal(rows[2].cells.detectra.deltaF1, null);
  assert.equal(rows[1].cells.mean_probability.shift, null);
  assert.deepEqual(robustnessRows(MOCK), []);
});

test('stability summary averages the change rate and finds the worst accuracy drop', () => {
  const [detectra, fused] = stabilitySummary(ROBUST);
  assert.equal(detectra.meanChange, 0.4);
  assert.deepEqual(detectra.worst, { delta: -0.2, label: 'JPEG quality 30' });
  assert.equal(fused.worst.label, 'JPEG quality 30');
});

test('robustness CSV is long-format with settings, seed and the mock flag', () => {
  const lines = robustnessCsv(ROBUST).trim().split('\n');
  assert.equal(lines.length, 1 + 3 * 2);
  const cols = lines[0].split(',');
  assert.ok(cols.includes('accuracy_change_pts') && cols.includes('prediction_change_pct') && cols.includes('seed'));
  const jpeg = lines.find((l) => l.startsWith('JPEG quality 30') && l.includes('Detectra'));
  assert.ok(jpeg.includes('"{""quality"":30}"'));
  assert.ok(jpeg.includes(',-20.0,') && jpeg.includes(',50.0,') && jpeg.endsWith(',yes'));
});

// MOCK explanation results (invented numbers) for the plain-language helpers.
const occl = (name, key, score, values) => ({ detector: key, detector_name: name, method: 'occlusion', ai_score: score,
  prediction: score >= 0.5 ? 'ai' : 'real', heatmap: { rows: 3, cols: 3, values, box: [0, 0, 1, 1] } });
const flat = [[0, 0, 0], [0, 0.01, 0], [0, 0, 0]];

test('score wording is relative to the threshold and never claims calibrated confidence', () => {
  assert.match(scoreText(0.55), /55\.0%, 5\.0 points above the 50% threshold.*AI-generated \(near the threshold/);
  assert.match(scoreText(0.25), /25\.0%, 25\.0 points below.*authentic$/);
  for (const v of [0.02, 0.5, 0.97]) assert.doesNotMatch(scoreText(v), /confiden|probab|reliab|certain/i);
});

test('explanations name the strongest region and never claim manipulation', () => {
  const r = occl('Smaug', 'smaug', 0.8, [[0, 0, 0.3], [0, 0, 0], [-0.05, 0, 0]]);
  assert.deepEqual(heatmapPeaks(r.heatmap).up, { v: 0.3, r: 0, c: 2 });
  const lines = explanationText(r);
  assert.ok(lines.some((l) => l.includes('top right') && l.includes('30.0 points')));
  assert.ok(lines.some((l) => l.includes('bottom left') && l.includes('raised')));
  assert.ok(lines.some((l) => l.includes('not confirmed')));
  assert.ok(explanationText(occl('Smaug', 'smaug', 0.8, flat)).some((l) => l.includes('does not depend on one area')));
});

test('disagreement text reports the split and the production vote only with all three', () => {
  const a = occl('Detectra-OpenFake', 'detectra', 0.9, flat);
  const b = occl('Smaug', 'smaug', 0.2, flat);
  const c = occl('UnivFD', 'univfd', 0.7, flat);
  assert.equal(disagreementText({ a }), '');
  assert.doesNotMatch(disagreementText({ a, b }), /majority/);
  assert.match(disagreementText({ a, b, c }), /disagree.*majority vote \(2 of 3\) would report AI-generated/);
  assert.match(disagreementText({ a, c }), /agree: AI-generated/);
});

// MOCK region scan (invented numbers).
const SCAN = {
  threshold: 0.5,
  whole: { detectra: 0.3, smaug: 0.2 },
  patches: [
    { box: [0, 0, 0.5, 0.5], scores: { detectra: 0.2, smaug: 0.1 }, flagged_by: [] },
    { box: [0.5, 0, 1, 0.5], scores: { detectra: 0.8, smaug: 0.3 }, flagged_by: ['detectra'] },
    { box: [0.25, 0.5, 0.75, 1], scores: { detectra: 0.25, smaug: 0.22 }, flagged_by: [] },
  ],
  findings: {
    patches: 3, patches_all_detectors_above: 0, patches_detectors_disagree: 1, any_regional_signal: true,
    detectors: {
      detectra: { whole: 0.3, max: 0.8, max_patch: 1, min: 0.2, spread: 0.6, patches_above: 1, regional_signal: true },
      smaug: { whole: 0.2, max: 0.3, max_patch: 1, min: 0.1, spread: 0.2, patches_above: 0, regional_signal: false },
    },
  },
};

test('region findings report the regional signal and disagreement without claiming manipulation', () => {
  assert.equal(boxPosition([0.5, 0, 1, 0.5]), 'top right');
  assert.equal(boxPosition([0.3, 0.3, 0.7, 0.7]), 'centre');
  const lines = regionFindings(SCAN, { detectra: 'D', smaug: 'S' });
  assert.match(lines[0], /^D: whole image 30\.0%.*highest in the top right.*1 of 3 patches.*Regional AI signal/);
  assert.doesNotMatch(lines[1], /Regional AI signal/);
  assert.match(lines[2], /disagree on 1 of 3 patches/);
  assert.match(lines.at(-1), /not a confirmed manipulated region/);
  assert.deepEqual(rankedPatches(SCAN).map((p) => p.index), [1, 2, 0]); // by each patch's highest score
});

const AV = {
  video: { has_audio: true, truncated: true, duration_seconds: 75 },
  measurements: {
    seconds: 60, speech_share: 0.42, face_share: 0.9, multiple_faces_share: 0.25, comparable_speech_seconds: 20.5,
    r_at_zero_shift: 0.12, best_shift_seconds: 0.5, r_at_best_shift: 0.61, mouth_motion_speech: 0.3, mouth_motion_silence: 0.1,
  },
  reading: { code: 'POSSIBLE_OFFSET' },
};

test('lip-sync helpers: clock, relative series, measured lines and insufficient evidence', () => {
  assert.equal(clock(65.34), '1:05.3');
  assert.equal(clock(3), '0:03.0');
  const s = avSeries({ rate: 10, audio_db: [-70, -70, null, -30], mouth: [0, 0.2, null, 0.4], speech: [0, 0, 0, 1], faces: [1, 1, 0, 2] });
  assert.deepEqual(s.t, [0, 0.1, 0.2, 0.3]);
  assert.deepEqual(s.level, [0, 0, null, 1]); // noise floor -> 0, loudest -> 1, no audio stays empty
  assert.equal(s.mouth[2], null);
  assert.ok(s.mouth[0] === 0 && s.mouth[3] === 1); // capped at the 95th percentile
  const silent = avSeries({ rate: 10, audio_db: [null, null], mouth: [null, null], speech: [0, 0], faces: [0, 0] });
  assert.deepEqual(silent.level, [null, null]);
  const lines = avMeasured(AV).join(' ');
  assert.match(lines, /first 60 s of a 75 s video/);
  assert.match(lines, /more than one face in 25%/);
  assert.match(lines, /best 0\.61 at \+0\.5 s \(positive = audio later\)/);
  assert.match(lines, /3\.00× that during silence/);
  assert.doesNotMatch(lines, /fake|manipulated|confiden/i); // measured signals only
  assert.equal(avInsufficient(AV), false);
  assert.equal(avInsufficient({ reading: { code: 'NO_AUDIO' } }), true);
  assert.equal(avRangeText({ start: 2, end: 7, explanation: 'speech while no face was detected' }, 0), '1. 0:02.0–0:07.0: speech while no face was detected.');
});

test('validation summaries use only the recorded counts; dataset text names voice clips correctly', () => {
  const av = { study: 'avsync', summary: { aligned_videos: 6, aligned_flagged: 3, aligned_no_mismatch: 2, shifted_videos: 24, shifted_flagged: 21, shifted_offset_with_correct_direction: 18, shift_abs_error_s: [0, 0.4], swapped_videos: 6, swapped_flagged_or_inconclusive: 6 } };
  const lines = validationSummary(av).join(' ');
  assert.match(lines, /3 of 6 wrongly flagged/);
  assert.match(lines, /21 of 24 flagged; 18 reported as an offset in the correct direction \(shift error 0–0\.4 s\)/);
  assert.match(validationSummary({ study: 'regions', summary: { top_patch_covers_splice: 7, spliced_images: 15, chance_expected: 3.2, regional_signal_spliced: 4, regional_signal_authentic: 1, authentic_images: 15 } })[0], /7 of 15 spliced images \(chance would give about 3\.2\)/);
  assert.match(validationSummary({ study: 'xai', summary: { top_drop_larger: 8, images: 10, mean_drop_top: 0.21, mean_drop_random: 0.05 } })[1], /−21\.0 points .* vs −5\.0/);
  const blur = validationSummary({ study: 'xai', summary: { top_drop_larger: 7, images: 10, mean_drop_top: -0.09, mean_drop_random: -0.22 } });
  assert.match(blur[1], /\+9\.0 points .* vs \+22\.0/);
  assert.match(blur[2], /confounded/);
  assert.deepEqual(validationSummary({ study: 'unknown' }), []);
  assert.equal(validationCsv({ rows: [{ a: 'x,y', b: null, c: [1, 2] }] }), 'a,b,c\n"x,y",,1 2');
  assert.equal(datasetText({ samples: 40, ai: 20, real: 20 }, 'voice'), '40 clips (20 spoofed, 20 bona fide)');
  assert.equal(datasetText({ samples: 60, ai: 30, real: 30 }), '60 images (30 AI-generated, 30 real)');
});


// ---------- P8.3 statistics (MOCK values, flagged mock: true) ----------
const STATS = {
  id: '20261228T000000Z-deadbeef', mock: true,
  statistics: {
    seed: 1, resamples: 2000,
    methods: {
      detectra: {
        threshold_metrics: { accuracy: { value: 0.75, ci: { low: 0.5, high: 1 } }, f1: { value: 2 / 3, ci: null },
          recall: { value: 0.5, ci: { low: 0, high: 1 } }, specificity: { value: 1, ci: { low: 1, high: 1 } } },
        score_metrics: {
          scored: 4, unscored: 0,
          roc_auc: { value: 0.75, ci: { low: 0.4, high: 1 } }, pr_auc: { value: 5 / 6, ci: null },
          brier: { value: 0.1234, ci: { low: 0.05, high: 0.2 } }, ece: { value: null, ci: null },
          reliability: { mce: 0.45, bins: [{ lower: 0, upper: 0.1, count: 1, mean_predicted: 0.05, observed_ai_rate: 0 }] },
          roc_curve: [{ threshold: null, fpr: 0, tpr: 0 }, { threshold: 0.8, fpr: 0, tpr: 0.5 }],
        },
      },
      majority_vote: { threshold_metrics: { accuracy: { value: 0.5, ci: null } }, score_metrics: null },
    },
    mcnemar: { 'detectra|majority_vote': { a: 'detectra', b: 'majority_vote', paired_samples: 4, a_only_correct: 1, b_only_correct: 0, p_value: 1, p_value_holm: 1 } },
  },
};

test('statistics rows show measured values with intervals and mark label-only methods', () => {
  const rows = statisticsRows(STATS);
  assert.deepEqual(rows.map((r) => r.key), ['detectra', 'majority_vote']);
  assert.equal(rows[0].auc, '0.750');
  assert.equal(rows[0].aucCi, '[0.400–1.000]');
  assert.equal(rows[0].accuracyCi, '[50.0–100.0]');
  assert.equal(rows[0].ece, '');  // not computable stays blank, never filled in
  assert.equal(rows[0].prAuc, '0.833');
  assert.equal(rows[0].prAucCi, '');
  assert.equal(rows[1].labelOnly, true);
  assert.equal(rows[1].auc, '');
});

test('chart data comes only from recorded curves and bins', () => {
  assert.deepEqual(rocSeries(STATS).map((s) => [s.key, s.auc, s.points.length]), [['detectra', 0.75, 2]]);
  assert.equal(reliabilityBins(STATS, 'detectra').length, 1);
  assert.equal(reliabilityBins(STATS, 'majority_vote'), null);
  assert.deepEqual(rocSeries({}), []);
  assert.deepEqual(statisticsRows({}), []);
});

test('McNemar rows, p-value text and interval text', () => {
  assert.deepEqual(mcnemarRows(STATS)[0], { key: 'detectra|majority_vote', a: 'Detectra-OpenFake', b: 'Majority vote (production)', paired: 4, aOnly: 1, bOnly: 0, p: '1.000', pHolm: '1.000' });
  assert.equal(pText(0.0004), '< 0.001');
  assert.equal(pText(null), '');
  assert.equal(ciText(null), '');
  assert.equal(ciText({ low: 0.1234, high: 0.5 }, true), '[12.3–50.0]');
});

test('statistics CSV has one row per method, the McNemar table and the mock flag', () => {
  const lines = statisticsCsv(STATS).trim().split('\n');
  assert.ok(lines[0].startsWith('method,scored,roc_auc'));
  assert.ok(lines[1].startsWith('Detectra-OpenFake,4,0.750,[0.400–1.000]'));
  assert.ok(lines[1].endsWith('2000,1,20261228T000000Z-deadbeef,yes'));
  assert.ok(lines.some((l) => l.startsWith('method_a,method_b')));
  assert.ok(lines.at(-1).startsWith('Detectra-OpenFake,Majority vote (production),4,1,0,1.000,1.000'));
});

test('model cards: version text, measured line from the result values only, honest version status', async () => {
  const { VERSION_STATUS, measuredText, versionText } = await import('../src/api/researchFormat.js');
  assert.equal(versionText({ revision: 'c84565e5bf8969d9' }), 'revision c84565e5bf89');
  assert.equal(versionText({ weights_sha256: '477100745713bcc9' }), 'weights sha256 477100745713');
  assert.equal(versionText({}), 'not found on this server');
  const m = { samples: 60, metrics: { accuracy: 0.7833, false_positive_rate: 0.2, false_negative_rate: null },
    accuracy_ci: { low: 0.6667, high: 0.8833 }, roc_auc: { value: 0.899, ci: { low: 0.806, high: 0.963 } }, ece: { value: 0.128 }, mean_ms: 244.3 };
  assert.equal(measuredText(m), '60 samples: accuracy 78.3 % [66.7–88.3], ROC-AUC 0.899 [0.806–0.963], ECE 0.128, false-positive rate 20.0 %, mean time 244 ms');
  assert.equal(measuredText({ samples: 4, metrics: {} }), '4 samples');
  assert.match(VERSION_STATUS.not_recorded, /cannot be confirmed as current/);
  assert.match(VERSION_STATUS.other_version, /not current/);
});

test('PR curve is derived exactly from ROC points and bin counts, and reproduces the step-wise AP', async () => {
  const { prSeries, averagePrecisionFromPoints, notEvaluated } = await import('../src/api/researchFormat.js');
  // 2 AI (scores 0.9, 0.4) and 2 real (0.6, 0.2): thresholds 0.9, 0.6, 0.4, 0.2
  const roc = [{ threshold: null, fpr: 0, tpr: 0 }, { threshold: 0.9, fpr: 0, tpr: 0.5 }, { threshold: 0.6, fpr: 0.5, tpr: 0.5 },
    { threshold: 0.4, fpr: 0.5, tpr: 1 }, { threshold: 0.2, fpr: 1, tpr: 1 }];
  const bins = [{ count: 1, observed_ai_rate: 0 }, { count: 1, observed_ai_rate: 1 }, { count: 1, observed_ai_rate: 0 }, { count: 1, observed_ai_rate: 1 }, { count: 0 }];
  const e = { statistics: { methods: { detectra: { score_metrics: { roc_curve: roc, reliability: { bins }, pr_auc: { value: 0.8333333 } } } } } };
  const [s] = prSeries(e);
  assert.equal(s.positives, 2); assert.equal(s.negatives, 2); assert.equal(s.prevalence, 0.5);
  assert.deepEqual(s.points.map((p) => [p.recall, Number(p.precision.toFixed(4))]), [[0.5, 1], [0.5, 0.5], [1, 0.6667], [1, 0.5]]);
  assert.ok(Math.abs(averagePrecisionFromPoints(s.points) - 0.8333333) < 1e-6); // 0.5*1 + 0.5*(2/3)
  const oneClass = { statistics: { methods: { detectra: { score_metrics: { roc_curve: roc, reliability: { bins: [{ count: 3, observed_ai_rate: 1 }] } } } } } };
  assert.deepEqual(prSeries(oneClass), []);
  assert.deepEqual(notEvaluated({ incomplete: { not_run: ['smaug', 'univfd'] } }).length, 2);
  assert.deepEqual(notEvaluated({}), []);
});

test('dataset audit rows: strongest association first, flagged by their shortcut warning', () => {
  const audit = {
    attributes: {
      mode: { title: 'Colour mode', accuracy: 0.5, majority_class_rate: 0.5, lift: 0, cramers_v: 0, per_class: { ai: { RGB: 30 }, real: { RGB: 30 } } },
      format: { title: 'File format', accuracy: 0.9, majority_class_rate: 0.5, lift: 0.4, cramers_v: 0.82, per_class: { ai: { PNG: 25, JPEG: 5 }, real: { JPEG: 19, TIFF: 10, PNG: 1 } } },
    },
    warnings: [{ severity: 'high', code: 'shortcut_format', message: '…' }, { severity: 'info', code: 'no_splits', message: '…' }],
  };
  const rows = auditAttributeRows(audit);
  assert.deepEqual(rows.map((r) => [r.key, r.flag]), [['format', 'high'], ['mode', null]]);
  assert.equal(rows[0].breakdown, 'ai: PNG 25, JPEG 5 · real: JPEG 19, TIFF 10, PNG 1');
  assert.deepEqual(auditAttributeRows(undefined), []);
  assert.equal(breakdownText({}), '');
  assert.equal(duplicateMembersText([{ path: 'ai/1.png', label: 'ai', split: 'train' }, { path: 'real/2.jpg', label: 'real', split: null }]),
    'ai/1.png (ai, train) ↔ real/2.jpg (real)');
});

// ROC points exactly as backend statistical.roc_curve builds them ("AI if score >= threshold", distinct scores).
function rocFromScores(ai, real) {
  const all = [...ai.map((s) => [1, s]), ...real.map((s) => [0, s])].sort((a, b) => b[1] - a[1]);
  const points = [{ threshold: null, fpr: 0, tpr: 0 }];
  let tp = 0; let fp = 0;
  all.forEach(([y, s], i) => {
    if (y) tp += 1; else fp += 1;
    if (i + 1 === all.length || all[i + 1][1] !== s) points.push({ threshold: s, fpr: fp / real.length, tpr: tp / ai.length });
  });
  return points;
}

function experimentFromScores(ai, real, extra = {}) {
  const bins = [{ count: ai.length + real.length, observed_ai_rate: ai.length / (ai.length + real.length) }];
  return { statistics: { methods: { detectra: { score_metrics: { roc_curve: rocFromScores(ai, real), reliability: { bins }, unscored: 0 } }, ...extra } } };
}

test('operating points: fixed thresholds use "score >= t", FPR budgets take the most sensitive rule within budget', () => {
  // AI 0.99 0.96 0.70 0.40 / real 0.97 0.60 0.30 0.10
  const [row] = operatingPointRows(experimentFromScores([0.99, 0.96, 0.7, 0.4], [0.97, 0.6, 0.3, 0.1]));
  const byKey = Object.fromEntries(row.points.map((p) => [p.key, p]));
  assert.deepEqual(row.points.map((p) => p.key), OPERATING_POINTS.map((p) => p.key));
  // 0.50: flags 0.99 0.96 0.70 (AI) and 0.97 0.60 (real) -> TP 3, FP 2, accuracy (3 + 2) / 8
  assert.deepEqual([byKey.threshold_050.threshold, byKey.threshold_050.tp, byKey.threshold_050.fp, byKey.threshold_050.accuracy], [0.6, 3, 2, 0.625]);
  // 0.95: flags 0.99 0.96 (AI) and 0.97 (real)
  assert.deepEqual([byKey.threshold_095.threshold, byKey.threshold_095.tp, byKey.threshold_095.fp], [0.96, 2, 1]);
  // FPR <= 1 % and <= 5 %: only "no false positive" fits (1/N = 25 %), best is AI if score >= 0.99
  for (const key of ['fpr_01', 'fpr_05']) {
    assert.deepEqual([byKey[key].threshold, byKey[key].tp, byKey[key].fp, byKey[key].accuracy, byKey[key].belowResolution], [0.99, 1, 0, 0.625, true]);
  }
});

test('operating points: a budget the data can resolve, a threshold above every score, and an exact tie', () => {
  const real = Array.from({ length: 20 }, (_, i) => i / 40);            // 0 .. 0.475
  real[19] = 0.9;                                                       // one confident false positive
  const ai = Array.from({ length: 20 }, (_, i) => 0.5 + i / 50);        // 0.50 .. 0.88
  const points = rocFromScores(ai, real);
  const fpr5 = operatingPoint(points, 20, 20, { kind: 'fpr', value: 0.05 });
  assert.deepEqual([fpr5.fp, fpr5.tp, fpr5.belowResolution], [1, 20, false]); // 1 of 20 real = 5 % exactly is allowed
  const high = operatingPoint(points, 20, 20, { kind: 'threshold', value: 0.95 });
  assert.deepEqual([high.threshold, high.tp, high.fp, high.accuracy], [null, 0, 0, 0.5]); // flags nothing
  const tie = operatingPoint(rocFromScores([0.5], [0.5]), 1, 1, { kind: 'threshold', value: 0.5 });
  assert.deepEqual([tie.tp, tie.fp], [1, 1]); // a score of exactly 0.50 is flagged, as in production (>=)
});

test('operating points: the 0.95 row is Detectra-only, one-class or score-less methods are skipped, rule text', () => {
  const e = experimentFromScores([0.9, 0.8], [0.2, 0.1], {
    univfd: { score_metrics: { roc_curve: rocFromScores([0.9, 0.8], [0.2, 0.1]), reliability: { bins: [{ count: 4, observed_ai_rate: 0.5 }] } } },
    majority_vote: { score_metrics: null },
  });
  const rows = operatingPointRows(e);
  assert.deepEqual(rows.map((r) => [r.key, r.points.length]), [['detectra', 4], ['univfd', 3]]);
  const oneClass = { statistics: { methods: { detectra: { score_metrics: { roc_curve: [{ threshold: null, fpr: 0, tpr: 0 }], reliability: { bins: [{ count: 3, observed_ai_rate: 1 }] } } } } } };
  assert.deepEqual(operatingPointRows(oneClass), []);
  assert.equal(thresholdRuleText(0.61538), 'AI if score ≥ 0.615');
  assert.equal(thresholdRuleText(0.99959, 'spoof'), 'spoof if score ≥ 1 − 4.1e-4');
  assert.equal(thresholdRuleText(null), 'flags nothing (above every score)');
});

// R.E error analysis, shaped like app/research/error_analysis.py output (invented values).
test('error analysis: case facts, within-class breakdowns and Fisher/Holm rows', () => {
  assert.equal(errorCaseFacts({ file: 'a.png', format: 'PNG', resolution: '<512 px', jpeg_quality: 'not JPEG', exif: 'no', architecture: 'GAN', generator: 'GALIP', score: 0.08 }),
    'PNG · <512 px · camera metadata: no · GAN · GALIP');
  assert.equal(errorCaseFacts({ format: 'JPEG', jpeg_quality: '70-84', real_source: 'LAION' }), 'JPEG · JPEG quality 70-84 · LAION');
  assert.equal(errorCaseFacts(), '');
  const method = {
    breakdown: { format: { title: 'File format', classes: {
      real: [{ value: 'JPEG', images: 19, errors: 1, error_rate: 0.053 }, { value: 'TIFF', images: 10, errors: 5, error_rate: 0.5 }],
    } } },
    within_class_tests: [
      { property: 'format_resolution', class: 'real', a: 'JPEG <512 px', b: 'TIFF >=512 px', a_errors: '1/18', b_errors: '5/10', p_value: 0.0126, p_value_holm: 0.1134 },
      { property: 'format', class: 'real', a: 'JPEG', b: 'TIFF', a_errors: '1/19', b_errors: '5/10', p_value: 0.0004, p_value_holm: 0.004 },
    ],
  };
  assert.deepEqual(errorBreakdownRows(method), [{ key: 'format:real', property: 'File format', cls: 'Real images (false-positive rate)', text: 'TIFF 5/10 (50%) · JPEG 1/19 (5%)' }]);
  const tests = errorTestRows(method);
  assert.deepEqual(tests.map((t) => [t.property, t.comparison, t.p, t.pHolm, t.holdsAfterHolm]), [
    ['format', 'JPEG 1/19 vs TIFF 5/10', '< 0.001', '0.004', true],
    ['format + resolution', 'JPEG <512 px 1/18 vs TIFF >=512 px 5/10', '0.013', '0.113', false],
  ]);
  assert.deepEqual(errorBreakdownRows(undefined), []);
  assert.deepEqual(errorTestRows({}), []);
});
