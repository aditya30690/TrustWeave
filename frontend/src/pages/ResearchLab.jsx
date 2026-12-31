import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AppFrame from '../features/AppFrame.jsx';
import { FeatureIcon } from '../features/FeatureIcon.jsx';
import { useAuth } from '../auth/authContextValue.js';
import {
  FUSION_METHODS, METHOD_COLORS, METHOD_LABELS, ROBUSTNESS_VIEWS, experimentCsv, getExperiment, listExperiments,
  datasetText, metricRows, robustnessCsv, robustnessMethods, robustnessRows, stabilitySummary, mcnemarRows, statisticsCsv, statisticsRows,
} from '../api/research.js';
import { InferenceTimeChart, MetricComparisonChart, StabilityChart } from './ResearchCharts.jsx';
import ExplainPanel from './ResearchExplain.jsx';
import RegionPanel from './ResearchRegions.jsx';
import StatisticsView from './ResearchStatistics.jsx';
import AvSyncPanel from './ResearchAvSync.jsx';
import ValidationStudies from './ResearchValidation.jsx';
import ModelCards from './ResearchModelCards.jsx';
import DatasetAudits from './ResearchDatasetAudit.jsx';
import ErrorAnalyses from './ResearchErrorAnalysis.jsx';
import './Security.css';
import './ResearchLab.css';

// Research Lab (benchmarking, experimental fusion, robustness): shows only results of experiments that were actually
// run offline on a labelled dataset.
// Nothing is estimated or filled in: until a result file exists, the page shows an empty state.

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadPdf(experiment) {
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
  doc.save(`trustweave-research-${experiment.id}.pdf`);
}

function Matrix({ cm }) {
  return (
    <table className="rl-matrix" aria-label="Confusion matrix">
      <thead>
        <tr><th /><th scope="col">Predicted AI</th><th scope="col">Predicted real</th></tr>
      </thead>
      <tbody>
        <tr><th scope="row">Actually AI</th><td>{cm.tp} <small>TP</small></td><td>{cm.fn} <small>FN</small></td></tr>
        <tr><th scope="row">Actually real</th><td>{cm.fp} <small>FP</small></td><td>{cm.tn} <small>TN</small></td></tr>
      </tbody>
    </table>
  );
}

function ExperimentView({ experiment }) {
  const rows = metricRows(experiment);
  const [pdfBusy, setPdfBusy] = useState(false);
  return (
    <section className="rl-card" aria-labelledby="rl-exp-title">
      <div className="rl-card__head">
        <div>
          <h2 id="rl-exp-title">
            {experiment.name}{' '}
            {experiment.mock && <span className="rl-badge rl-badge--mock">Mock data · not a real measurement</span>}
          </h2>
          <p className="sc-small">
            labelled {datasetText(experiment.dataset, experiment.modality)}
            · {new Date(experiment.created_at).toLocaleString()}
          </p>
          {experiment.incomplete && (
            <p className="rl-incomplete" role="note">
              <strong>Incomplete experiment.</strong> Not run: {experiment.incomplete.not_run.map((k) => METHOD_LABELS[k] || k).join(', ')}.
              {' '}{experiment.incomplete.reason}
            </p>
          )}
        </div>
        <div className="rl-actions">
          <button type="button" className="sc-btn" onClick={() => download(`trustweave-research-${experiment.id}.csv`, new Blob([experimentCsv(experiment)], { type: 'text/csv' }))}>
            Export CSV
          </button>
          {experiment.robustness && (
            <button type="button" className="sc-btn" onClick={() => download(`trustweave-robustness-${experiment.id}.csv`, new Blob([robustnessCsv(experiment)], { type: 'text/csv' }))}>
              Robustness CSV
            </button>
          )}
          {experiment.statistics && (
            <button type="button" className="sc-btn" onClick={() => download(`trustweave-statistics-${experiment.id}.csv`, new Blob([statisticsCsv(experiment)], { type: 'text/csv' }))}>
              Statistics CSV
            </button>
          )}
          <button
            type="button"
            className="sc-btn"
            disabled={pdfBusy}
            onClick={() => { setPdfBusy(true); downloadPdf(experiment).finally(() => setPdfBusy(false)); }}
          >
            {pdfBusy ? 'Preparing PDF…' : 'Export PDF'}
          </button>
        </div>
      </div>
      <div className="rl-table-wrap">
        <table className="rl-table">
          <caption>Each detector on its own vs. the production majority vote and the experimental fusion methods (values in %, mean time in ms)</caption>
          <thead>
            <tr>
              <th scope="col">Method</th><th scope="col">Accuracy</th><th scope="col">Precision</th><th scope="col">Recall</th>
              <th scope="col">F1</th><th scope="col">Specificity</th><th scope="col">False-positive rate</th>
              <th scope="col">Coverage</th><th scope="col">Mean time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.key === 'majority_vote' ? 'rl-row--vote' : FUSION_METHODS.includes(r.key) ? 'rl-row--fusion' : undefined}>
                <th scope="row">{r.label}</th>
                <td>{r.accuracy || '–'}</td><td>{r.precision || '–'}</td><td>{r.recall || '–'}</td>
                <td>{r.f1 || '–'}</td><td>{r.specificity || '–'}</td><td>{r.fpr || '–'}</td>
                <td>{r.coverage || '–'}</td><td>{r.meanMs || '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="rl-charts">
        <MetricComparisonChart rows={rows} />
        <InferenceTimeChart rows={rows} />
      </div>
      <h3 className="rl-subhead">Confusion matrices</h3>
      <div className="rl-matrices">
        {rows.map((r) => (
          <div key={r.key} className="rl-matrix-card">
            <h3>{r.label}</h3>
            <Matrix cm={r.cm} />
          </div>
        ))}
      </div>
      <StatisticsView experiment={experiment} />
      {experiment.fusion && <FusionNotes fusion={experiment.fusion} />}
      {experiment.robustness && <RobustnessView experiment={experiment} />}
      <Reproducibility experiment={experiment} />
    </section>
  );
}

function FusionNotes({ fusion }) {
  const adaptive = fusion.adaptive_logistic || {};
  return (
    <details className="rl-repro">
      <summary>Experimental fusion methods: how they decide</summary>
      <p className="sc-small">{fusion.note} Fusion uses the probabilities the three detectors already returned; it adds no inference time.</p>
      <dl>
        {Object.entries(fusion.methods || {}).map(([key, text]) => (
          <div key={key} className="rl-dl-row"><dt>{METHOD_LABELS[key] || key}</dt><dd>{text}</dd></div>
        ))}
        <div className="rl-dl-row">
          <dt>Learned weights</dt>
          <dd>
            {adaptive.available
              ? <>{Object.entries(adaptive.weights_all_data).map(([k, v]) => `${METHOD_LABELS[k] || k} ${v}`).join(' · ')}. {adaptive.weights_note} ({adaptive.folds} folds, seed {adaptive.seed})</>
              : `Not available: ${adaptive.reason || 'not computed'}.`}
          </dd>
        </div>
      </dl>
    </details>
  );
}

// Heatmap colours: a drop is vermillion, a gain is blue, no change is neutral; prediction changes use one hue.
// The number is always printed in the cell, so colour is never the only cue.
function cellStyle(view, cell) {
  if (view === 'change') {
    const a = cell.change === null ? 0 : Math.min(1, cell.change / 0.5) * 0.55;
    return { background: `rgba(213, 94, 0, ${a.toFixed(3)})` };
  }
  const d = view === 'f1' ? cell.deltaF1 : cell.deltaAccuracy;
  if (d === null || d === 0) return undefined;
  const a = Math.min(1, Math.abs(d) / 0.3) * 0.55;
  return { background: d < 0 ? `rgba(213, 94, 0, ${a.toFixed(3)})` : `rgba(0, 114, 178, ${a.toFixed(3)})` };
}

const fmtPct = (v) => (v === null || v === undefined ? '–' : `${(v * 100).toFixed(1)}`);
const fmtPts = (v) => (v === null || v === undefined ? '' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${Math.abs(v * 100).toFixed(1)}`);

function RobustnessView({ experiment }) {
  const [view, setView] = useState('accuracy');
  const rows = robustnessRows(experiment);
  const methods = robustnessMethods(experiment);
  const summary = stabilitySummary(experiment);
  const rob = experiment.robustness;
  return (
    <section className="rl-robust" aria-labelledby="rl-robust-title">
      <h3 id="rl-robust-title" className="rl-subhead">Robustness: the same images after common degradations</h3>
      <p className="sc-small">
        {rows.length - 1} transforms, seed {rob.seed}. {rob.note} Accuracy and F1 cells show the value in % with the
        change versus the original images in points; “Prediction change” shows the share of images whose answer changed.
      </p>
      <div className="rl-seg" role="radiogroup" aria-label="Robustness measure">
        {ROBUSTNESS_VIEWS.map(([key, label]) => (
          <button key={key} type="button" role="radio" aria-checked={view === key} className={view === key ? 'is-active' : undefined} onClick={() => setView(key)}>
            {label}
          </button>
        ))}
      </div>
      <div className="rl-table-wrap">
        <table className="rl-table rl-heat">
          <caption>
            {view === 'change' ? 'Images whose answer changed (%), per transform and method' : `${view === 'f1' ? 'F1' : 'Accuracy'} (%) and change versus the original (points)`}
            {' '}· vermillion = worse or changed, blue = better
          </caption>
          <thead>
            <tr>
              <th scope="col">Transform</th>
              {methods.map((m) => (
                <th key={m} scope="col"><i className="rl-key" style={{ background: METHOD_COLORS[m] }} />{METHOD_LABELS[m].replace(' (production)', '').replace(' (experimental)', '*')}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row" title={Object.keys(row.params || {}).length ? JSON.stringify(row.params) : undefined}>{row.label}</th>
                {methods.map((m) => {
                  const c = row.cells[m];
                  const title = `${row.label} · ${METHOD_LABELS[m]}: accuracy ${fmtPct(c.accuracy)}%, F1 ${fmtPct(c.f1)}%, coverage ${fmtPct(c.coverage)}%, answers changed ${fmtPct(c.change)}%`
                    + (c.shift !== null && c.shift !== undefined ? `, mean probability shift ${fmtPct(c.shift)} pts` : '');
                  return (
                    <td key={m} style={cellStyle(view, c)} title={title}>
                      {view === 'change' ? fmtPct(c.change) : fmtPct(view === 'f1' ? c.f1 : c.accuracy)}
                      {view !== 'change' && row.key !== 'original' && <small> {fmtPts(view === 'f1' ? c.deltaF1 : c.deltaAccuracy)}</small>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="rl-chart__note">* experimental fusion method. “–” means not computable (no decided images). Hover a cell for coverage and the probability shift.</p>
      <div className="rl-charts">
        <StabilityChart summary={summary} />
      </div>
    </section>
  );
}

function Reproducibility({ experiment }) {
  const d = experiment.dataset || {};
  const env = experiment.environment || {};
  const models = Object.entries(experiment.models || {});
  return (
    <details className="rl-repro">
      <summary>Reproducibility: dataset, model versions, thresholds, environment</summary>
      <dl>
        <dt>Dataset</dt>
        <dd>
          {d.source ? `${d.source} (${d.format || 'manifest'})` : 'not recorded'}
          {d.description ? ` · ${d.description}` : ''} · {datasetText(d, experiment.modality)}
          {d.limit ? ` · limit ${d.limit}` : ''}
        </dd>
        <dt>Dataset fingerprint</dt>
        <dd><code>{d.fingerprint_sha256 || 'not recorded'}</code></dd>
        <dt>Environment</dt>
        <dd>
          {env.python ? `Python ${env.python} · ${env.platform || ''}` : 'not recorded'}
          {env.packages && ` · ${Object.entries(env.packages).map(([k, v]) => `${k} ${v ?? 'n/a'}`).join(', ')}`}
        </dd>
      </dl>
      {models.length > 0 && (
        <div className="rl-table-wrap">
          <table className="rl-table">
            <caption>Models exactly as used by production (read-only)</caption>
            <thead><tr><th scope="col">Method</th><th scope="col">Model</th><th scope="col">Version</th><th scope="col">Threshold</th><th scope="col">Decision rule</th></tr></thead>
            <tbody>
              {models.map(([key, m]) => (
                <tr key={key}>
                  <th scope="row">{METHOD_LABELS[key] || key}</th>
                  <td>{m.model_id || '–'}</td>
                  <td><code>{(m.revision || m.weights_sha256 || '–').slice(0, 12)}</code></td>
                  <td>{m.threshold ?? '–'}</td>
                  <td>{m.rule || '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
  );
}

export default function ResearchLab() {
  const { status: authStatus } = useAuth();
  const [state, setState] = useState({ status: 'loading', data: null, error: '' });
  const [selected, setSelected] = useState(null);

  useEffect(() => {
    if (authStatus !== 'authenticated') return undefined;
    let alive = true;
    listExperiments()
      .then((data) => alive && setState({ status: 'ready', data, error: '' }))
      .catch((error) => alive && setState({ status: 'error', data: null, error: error.message }));
    return () => { alive = false; };
  }, [authStatus]);

  async function open(id) {
    try {
      setSelected(await getExperiment(id));
    } catch (error) {
      setState((s) => ({ ...s, error: error.message }));
    }
  }

  const experiments = state.data?.experiments || [];

  return (
    <AppFrame current="research" className="tw-page--security">
      <main className="sc rl">
        <div className="sc-hero">
          <p className="tw-eyebrow"><FeatureIcon name="ai-image" size={15} /> Research Lab · benchmarking, fusion, robustness, explainability and regional signals</p>
          <h1 className="sc-hero__title">Detector evaluation</h1>
          <p className="sc-hero__lede">
            Benchmarks Detectra-OpenFake, Smaug and UnivFD individually against the majority vote used in production and
            experimental fusion methods, on a labelled dataset of authentic and AI-generated images, and measures how
            the answers change when the images are compressed, resized, noised, blurred, cropped, rotated or re-coloured. Experiments run offline and separately from the live detection service; this page only
            shows results that were actually measured.
          </p>
        </div>

        {authStatus === 'anonymous' ? (
          <section className="rl-card">
            <p>Please <Link to="/login">log in</Link> to open the Research Lab.</p>
          </section>
        ) : state.status === 'loading' ? (
          <section className="rl-card"><p className="sc-small">Loading experiments…</p></section>
        ) : state.status === 'error' ? (
          <section className="rl-card"><p role="alert">{state.error}</p></section>
        ) : experiments.length === 0 ? (
          <section className="rl-card rl-empty">
            <h2>No experiments yet</h2>
            <p>
              No metrics are shown until an evaluation has been run on a labelled dataset. Accuracy, precision,
              recall, F1, specificity, false-positive rate, confusion matrices, comparison charts and inference times
              appear here after the first run, together with the dataset fingerprint, model versions and thresholds.
            </p>
            <ol>
              <li>
                Prepare a labelled dataset: a folder with <code>real/</code> and <code>ai/</code> subfolders, or a CSV
                manifest with the columns <code>path,label</code> (label: <code>ai</code> or <code>real</code>).
              </li>
              <li>
                On the server, with enough free memory, start small:{' '}
                <code>python -m app.research.evaluate --dataset-dir E:\data\benchmark --limit 50 --name "Pilot" --description "source, licence"</code>
                {' '}(or <code>--manifest manifest.csv</code>). Add <code>--robustness quick</code> (or <code>all</code>, or a
                list such as <code>jpeg_70,blur_2</code>) for the robustness comparison; every transform repeats the
                analysis of every image, so keep <code>--limit</code> small.
              </li>
              <li>Reload this page to see the measured results and export them as CSV or PDF.</li>
            </ol>
          </section>
        ) : (
          <>
            <section className="rl-card">
              <h2>Experiments</h2>
              <ul className="rl-list">
                {experiments.map((e) => (
                  <li key={e.id}>
                    <button type="button" className={`rl-list__item${selected?.id === e.id ? ' is-active' : ''}`} onClick={() => open(e.id)}>
                      <strong>{e.name}{e.mock ? ' (mock data)' : ''}</strong>
                      <span>{e.dataset?.samples} {e.modality === 'voice' ? 'voice clips' : 'images'}{e.robustness ? ' · robustness' : ''} · {new Date(e.created_at).toLocaleDateString()}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            {selected && <ExperimentView experiment={selected} />}
          </>
        )}

        {state.status === 'ready' && authStatus !== 'anonymous' && <ValidationStudies />}

        {state.status === 'ready' && authStatus !== 'anonymous' && <ModelCards />}

        {state.status === 'ready' && authStatus !== 'anonymous' && <DatasetAudits />}

        {state.status === 'ready' && authStatus !== 'anonymous' && <ErrorAnalyses />}

        {state.status === 'ready' && authStatus !== 'anonymous' && (
          <>
            <ExplainPanel caps={state.data?.explainability} />
            <RegionPanel caps={state.data?.explainability} />
            <AvSyncPanel caps={state.data?.explainability} />
          </>
        )}

        <section className="rl-card">
          <h2>How to read the metrics</h2>
          <ul className="rl-defs">
            <li><strong>Positive class</strong> is “AI-generated”. Inconclusive answers and unavailable models are abstentions: they are left out of the scores and shown as coverage.</li>
            <li><strong>Accuracy</strong>: share of decided images labelled correctly.</li>
            <li><strong>Precision</strong>: of the images called AI-generated, how many really were.</li>
            <li><strong>Recall</strong>: of the AI-generated images, how many were found.</li>
            <li><strong>F1</strong>: balance of precision and recall.</li>
            <li><strong>Specificity</strong>: of the authentic images, how many were correctly passed as real.</li>
            <li><strong>False-positive rate</strong>: of the authentic images, how many were wrongly flagged as AI-generated (1 − specificity).</li>
            <li><strong>Mean time</strong>: average analysis time per image on the machine that ran the experiment.</li>
            <li><strong>Fusion methods</strong> are experimental and combine the detectors’ probabilities; the adaptive one is scored by cross-validation, never on images it was fitted on.</li>
            <li><strong>Heatmaps</strong> (Explainable AI) show where a detector was sensitive. They are not confirmed manipulated regions.</li>
            <li><strong>Prediction change</strong>: share of images whose answer differs after a transform (lower is more stable).</li>
            <li>Results describe one dataset on one machine. They are not a general accuracy claim.</li>
          </ul>
        </section>

        <section className="rl-card">
          <h2>Research roadmap</h2>
          <ul className="rl-defs">
            {(state.data?.planned || [
              { key: 'adaptive_fusion', title: 'Adaptive model fusion', status: 'experimental' },
              { key: 'robustness', title: 'Robustness testing (compression, resizing, noise)', status: 'experimental' },
              { key: 'explainability', title: 'Explainable AI (occlusion / gradient attribution maps)', status: 'experimental' },
              { key: 'regions', title: 'Partial manipulation screening (regional AI signals)', status: 'experimental' },
              { key: 'avsync', title: 'Audio-video consistency and lip-sync screening', status: 'experimental' },
            ]).map((p) => (
              <li key={p.key}>{p.title} <span className="rl-badge">{p.status === 'experimental' ? 'Experimental · offline' : 'Planned'}</span></li>
            ))}
          </ul>
        </section>
      </main>
    </AppFrame>
  );
}
