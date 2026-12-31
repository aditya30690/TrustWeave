import { useState } from 'react';
import {
  METHOD_COLORS, METHOD_LABELS, mcnemarRows, notEvaluated, operatingPointRows, prSeries, reliabilityBins, rocSeries, statisticsRows,
  thresholdRuleText,
} from '../api/research.js';

// P8.3 statistics for one experiment: ranking (ROC-AUC, PR-AUC), calibration (Brier, ECE, reliability diagram),
// 95 % bootstrap intervals and paired McNemar tests. Everything shown comes from the experiment's "statistics"
// block; a value that could not be computed is shown as "–". Plain SVG like the other Research Lab charts.

const SIZE = 260; // plot area (square: both axes are probabilities / rates from 0 to 1)
const PAD = { left: 34, bottom: 28, top: 6, right: 8 };
const TICKS = [0, 0.25, 0.5, 0.75, 1];
const sx = (v) => PAD.left + v * SIZE;
const sy = (v) => PAD.top + (1 - v) * SIZE;
const short = (label) => label.replace(' (production)', '').replace(' (experimental)', '*');

function Axes({ xLabel, yLabel, diagonal = true }) {
  return (
    <g className="rl-chart__grid">
      {TICKS.map((t) => (
        <g key={t}>
          <line x1={sx(t)} x2={sx(t)} y1={sy(0)} y2={sy(1)} />
          <line x1={sx(0)} x2={sx(1)} y1={sy(t)} y2={sy(t)} />
          <text x={sx(t)} y={sy(0) + 14} textAnchor="middle">{t}</text>
          <text x={sx(0) - 6} y={sy(t) + 3} textAnchor="end">{t}</text>
        </g>
      ))}
      <text x={sx(0.5)} y={sy(0) + 26} textAnchor="middle">{xLabel}</text>
      <text x={10} y={sy(0.5)} textAnchor="middle" transform={`rotate(-90 10 ${sy(0.5)})`}>{yLabel}</text>
      {diagonal && <line className="rl-stat__diag" x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} />}
    </g>
  );
}

function RocChart({ series }) {
  return (
    <figure className="rl-chart">
      <figcaption>ROC curves (higher and further left is better; the dashed diagonal is chance)</figcaption>
      <ul className="rl-legend">
        {series.map((s) => (
          <li key={s.key}><i style={{ background: METHOD_COLORS[s.key] }} />{short(s.label)} · AUC {s.auc === null ? '–' : s.auc.toFixed(3)}</li>
        ))}
      </ul>
      <svg viewBox={`0 0 ${PAD.left + SIZE + PAD.right} ${PAD.top + SIZE + PAD.bottom + 6}`} role="img"
        aria-label="ROC curves: true-positive rate against false-positive rate for each method with probabilities. Exact AUC values are in the table.">
        <Axes xLabel="False-positive rate" yLabel="True-positive rate" />
        {series.map((s) => (
          <g key={s.key}>
            <polyline className="rl-stat__line" points={s.points.map((p) => `${sx(p.fpr)},${sy(p.tpr)}`).join(' ')} stroke={METHOD_COLORS[s.key]} />
            {s.points.slice(1).map((p) => (
              <circle key={`${p.fpr}-${p.tpr}-${p.threshold}`} className="rl-stat__hit" cx={sx(p.fpr)} cy={sy(p.tpr)} r={5}>
                <title>{`${short(s.label)} · threshold ≥ ${p.threshold?.toFixed(3)}: TPR ${(p.tpr * 100).toFixed(1)}%, FPR ${(p.fpr * 100).toFixed(1)}%`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
      <p className="rl-chart__note">* experimental fusion method. Methods that give only a label (majority vote, confidence-weighted vote) have no ROC curve.</p>
    </figure>
  );
}

// Precision is constant between thresholds, so the curve is drawn as steps (no interpolation, like the average
// precision it summarises). The dashed line is the precision of a random classifier: the share of AI samples.
function PrChart({ series }) {
  const step = (points) => {
    const out = [];
    let previousRecall = 0;
    for (const p of points) {
      out.push(`${sx(previousRecall)},${sy(p.precision)}`, `${sx(p.recall)},${sy(p.precision)}`);
      previousRecall = p.recall;
    }
    return out.join(' ');
  };
  return (
    <figure className="rl-chart">
      <figcaption>Precision–recall curves (higher is better; dashed = share of AI samples, i.e. chance)</figcaption>
      <ul className="rl-legend">
        {series.map((s) => (
          <li key={s.key}><i style={{ background: METHOD_COLORS[s.key] }} />{short(s.label)} · AP {s.ap === null ? '–' : s.ap.toFixed(3)}</li>
        ))}
      </ul>
      <svg viewBox={`0 0 ${PAD.left + SIZE + PAD.right} ${PAD.top + SIZE + PAD.bottom + 6}`} role="img"
        aria-label="Precision-recall curves: precision against recall for each method with probabilities. Exact average precision values are in the table.">
        <Axes xLabel="Recall (AI images found)" yLabel="Precision" diagonal={false} />
        {series.map((s) => (
          <g key={s.key}>
            <line className="rl-stat__diag" x1={sx(0)} x2={sx(1)} y1={sy(s.prevalence)} y2={sy(s.prevalence)} stroke={METHOD_COLORS[s.key]} />
            <polyline className="rl-stat__line" points={step(s.points)} stroke={METHOD_COLORS[s.key]} />
            {s.points.map((p) => (
              <circle key={`${p.recall}-${p.precision}-${p.threshold}`} className="rl-stat__hit" cx={sx(p.recall)} cy={sy(p.precision)} r={5}>
                <title>{`${short(s.label)} · threshold ≥ ${p.threshold?.toFixed(3)}: recall ${(p.recall * 100).toFixed(1)}%, precision ${(p.precision * 100).toFixed(1)}%`}</title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
      <p className="rl-chart__note">
        Derived from the recorded ROC points and class counts ({series.map((s) => `${short(s.label)}: ${s.positives} AI / ${s.negatives} real`).join('; ')}).
      </p>
    </figure>
  );
}

function ReliabilityChart({ experiment, methods }) {
  const [method, setMethod] = useState(methods[0]);
  const current = methods.includes(method) ? method : methods[0];
  const bins = reliabilityBins(experiment, current) || [];
  const used = bins.filter((b) => b.count);
  const maxCount = Math.max(1, ...bins.map((b) => b.count));
  const color = METHOD_COLORS[current];
  const stripTop = PAD.top + SIZE + PAD.bottom + 8;
  const stripH = 34;
  return (
    <figure className="rl-chart">
      <figcaption>Reliability diagram: predicted AI probability vs. observed AI share (on the diagonal = well calibrated)</figcaption>
      {methods.length > 1 && (
        <div className="rl-seg" role="radiogroup" aria-label="Method for the reliability diagram">
          {methods.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={current === m} className={current === m ? 'is-active' : undefined} onClick={() => setMethod(m)}>
              {short(METHOD_LABELS[m] || m)}
            </button>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${PAD.left + SIZE + PAD.right} ${stripTop + stripH + 16}`} role="img"
        aria-label={`Reliability diagram for ${METHOD_LABELS[current] || current}, with the number of samples per probability bin below. Exact values are in the Statistics CSV.`}>
        <Axes xLabel="Mean predicted AI probability" yLabel="Observed AI share" />
        {used.length > 1 && <polyline className="rl-stat__line" stroke={color} points={used.map((b) => `${sx(b.mean_predicted)},${sy(b.observed_ai_rate)}`).join(' ')} />}
        {used.map((b) => (
          <circle key={b.lower} className="rl-stat__dot" cx={sx(b.mean_predicted)} cy={sy(b.observed_ai_rate)} r={4 + 5 * Math.sqrt(b.count / maxCount)} fill={color}>
            <title>{`${b.lower.toFixed(1)}–${b.upper.toFixed(1)}: ${b.count} samples, mean predicted ${b.mean_predicted.toFixed(3)}, observed AI ${(b.observed_ai_rate * 100).toFixed(1)}%`}</title>
          </circle>
        ))}
        <g className="rl-chart__grid">
          <text x={sx(0) - 6} y={stripTop + stripH / 2 + 3} textAnchor="end">n</text>
        </g>
        {bins.map((b) => {
          const h = (b.count / maxCount) * stripH;
          return (
            <rect key={b.lower} className="rl-chart__bar" x={sx(b.lower) + 1} y={stripTop + stripH - h} width={SIZE / bins.length - 2} height={Math.max(h, b.count ? 1 : 0)} rx={2} fill={color}>
              <title>{`${b.lower.toFixed(1)}–${b.upper.toFixed(1)}: ${b.count} samples`}</title>
            </rect>
          );
        })}
      </svg>
      <p className="rl-chart__note">Dot size and the strip below show how many samples fall in each 0.1-wide bin; bins with few samples are unreliable.</p>
    </figure>
  );
}

const percent = (x) => `${(x * 100).toFixed(1)} %`;

// Accuracy and false-positive rate under fixed thresholds and false-positive budgets, read from the stored ROC points.
export function OperatingPoints({ experiment }) {
  const rows = operatingPointRows(experiment);
  if (!rows.length) return null;
  const voice = experiment.modality === 'voice';
  const positive = voice ? 'spoof' : 'AI';
  const negative = voice ? 'bona fide' : 'real';
  const fixed = [...new Set(rows.flatMap((r) => r.points.filter((p) => p.kind === 'threshold').map((p) => p.value.toFixed(2))))];
  const coarse = rows.some((r) => r.points.some((p) => p.belowResolution));
  return (
    <>
      <h3 className="rl-subhead">Operating points: accuracy and false positives under different thresholds</h3>
      <div className="rl-table-wrap">
        <table className="rl-table">
          <caption>Read from the stored ROC points; TPR = share of {positive} samples flagged, FPR = share of {negative} samples wrongly flagged</caption>
          <thead>
            <tr><th scope="col">Method</th><th scope="col">Operating point</th><th scope="col">Decision rule</th><th scope="col">Accuracy</th><th scope="col">TPR</th><th scope="col">FPR</th></tr>
          </thead>
          <tbody>
            {rows.flatMap((r) => r.points.map((p, i) => (
              <tr key={`${r.key}-${p.key}`}>
                {i === 0 && <th scope="row" rowSpan={r.points.length}>{r.label}</th>}
                <td>{p.label}<span className="rl-ci">{p.note}</span></td>
                <td className="sc-small">{thresholdRuleText(p.threshold, positive)}</td>
                <td>{percent(p.accuracy)}</td>
                <td>{percent(p.tpr)} <span className="rl-ci">{p.tp}/{p.positives}</span></td>
                <td>{percent(p.fpr)} <span className="rl-ci">{p.fp}/{p.negatives}{p.belowResolution ? ' *' : ''}</span></td>
              </tr>
            )))}
          </tbody>
        </table>
      </div>
      <p className="rl-chart__note">
        Fixed thresholds ({fixed.join(', ')}) are set in advance. The false-positive budgets pick the most sensitive threshold
        that stays within the budget on these same images, so their accuracy is optimistic and would need a separate
        test set to confirm.
        {coarse && ` * With ${Math.min(...rows.map((r) => r.negatives))} ${negative} samples the false-positive rate moves in steps of 1/N, so a 1 % budget can only be met with no false positives at all.`}
        {rows.some((r) => r.unscored) && ' Samples without a score are not included.'}
      </p>
    </>
  );
}

export default function StatisticsView({ experiment }) {
  const stats = experiment.statistics;
  if (!stats) return null;
  const rows = statisticsRows(experiment);
  const roc = rocSeries(experiment);
  const pr = prSeries(experiment);
  const missing = notEvaluated(experiment);
  const oneClass = rows.filter((r) => !r.labelOnly && r.auc === '' );
  const smallest = Math.min(...rows.map((r) => r.scored ?? Infinity));
  const scoredMethods = rows.filter((r) => !r.labelOnly).map((r) => r.key);
  const pairs = mcnemarRows(experiment);
  const cell = (value, ci) => (value ? <>{value}<span className="rl-ci">{ci}</span></> : '–');
  return (
    <section className="rl-robust" aria-labelledby="rl-stats-title">
      <h3 id="rl-stats-title" className="rl-subhead">Statistical evaluation: ranking, calibration and uncertainty</h3>
      <p className="sc-small">
        Brackets show 95&nbsp;% bootstrap intervals ({stats.resamples} resamples, seed {stats.seed}). They describe
        sampling uncertainty for this dataset only. Lower Brier, ECE and MCE are better; MCE from a bin with few
        samples is noisy (see the reliability diagram's count strip).
        {experiment.statistics_origin ? ` Source: ${experiment.statistics_origin}.` : ''}
      </p>
      {Number.isFinite(smallest) && smallest < 100 && (
        <p className="sc-small rl-muted">
          Small sample ({smallest} scored): the intervals are wide, so small differences between methods are not
          meaningful. Compare methods only within the same experiment (same images), never across experiments.
        </p>
      )}
      {missing.length > 0 && (
        <p className="sc-small rl-muted">Not evaluated in this experiment, so not compared: {missing.join(', ')}.</p>
      )}
      {oneClass.length > 0 && (
        <p className="sc-small rl-muted">
          {oneClass.map((r) => r.label).join(', ')}: ROC, PR and calibration need both AI and real samples with a probability; not computable here.
        </p>
      )}
      <div className="rl-table-wrap">
        <table className="rl-table">
          <caption>Ranking and calibration use the AI probability; accuracy and F1 use the decided labels (values in %)</caption>
          <thead>
            <tr>
              <th scope="col">Method</th><th scope="col">ROC-AUC</th><th scope="col">PR-AUC</th><th scope="col">Brier</th>
              <th scope="col">ECE</th><th scope="col"><abbr title="Maximum calibration error: largest gap in any non-empty bin">MCE</abbr></th>
              <th scope="col">Accuracy</th><th scope="col">F1</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">{r.label}</th>
                {r.labelOnly
                  ? <td colSpan={5} className="rl-muted">label only: no probability</td>
                  : <><td>{cell(r.auc, r.aucCi)}</td><td>{cell(r.prAuc, r.prAucCi)}</td><td>{cell(r.brier, r.brierCi)}</td><td>{cell(r.ece, r.eceCi)}</td><td>{r.mce || '–'}</td></>}
                <td>{cell(r.accuracy, r.accuracyCi)}</td><td>{cell(r.f1, r.f1Ci)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(roc.length > 0 || scoredMethods.length > 0) && (
        <div className="rl-charts">
          {roc.length > 0 && <RocChart series={roc} />}
          {pr.length > 0 && <PrChart series={pr} />}
          {scoredMethods.length > 0 && <ReliabilityChart experiment={experiment} methods={scoredMethods} />}
        </div>
      )}
      <OperatingPoints experiment={experiment} />
      <h3 className="rl-subhead">Paired comparison (McNemar test)</h3>
      {pairs.length === 0 ? (
        <p className="sc-small">Needs at least two methods evaluated on the same samples; this experiment has one.</p>
      ) : (
        <div className="rl-table-wrap">
          <table className="rl-table">
            <caption>Do two methods make errors at different rates on the same samples? Exact two-sided test; Holm-adjusted for the number of pairs</caption>
            <thead>
              <tr><th scope="col">Method A</th><th scope="col">Method B</th><th scope="col">Paired samples</th><th scope="col">Only A right</th><th scope="col">Only B right</th><th scope="col">p</th><th scope="col">p (Holm)</th></tr>
            </thead>
            <tbody>
              {pairs.map((p) => (
                <tr key={p.key}><td>{p.a}</td><td>{p.b}</td><td>{p.paired}</td><td>{p.aOnly}</td><td>{p.bOnly}</td><td>{p.p}</td><td>{p.pHolm}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
