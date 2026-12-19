import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AppFrame from '../features/AppFrame.jsx';
import { FeatureIcon } from '../features/FeatureIcon.jsx';
import { useAuth } from '../auth/authContextValue.js';
import { METHOD_LABELS, experimentCsv, getExperiment, listExperiments, metricRows } from '../api/research.js';
import { InferenceTimeChart, MetricComparisonChart } from './ResearchCharts.jsx';
import './Security.css';
import './ResearchLab.css';

// Research Lab (Phase 2, benchmarking): shows only results of experiments that were actually run offline on a labelled dataset.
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
    doc.text(String(text), 48, y);
    y += gap;
  };
  line('TrustWeave Research Lab - Experiment report', 15, 24);
  if (experiment.mock) line('MOCK DATA - produced with stand-in detectors for testing; not a real measurement.', 11, 20);
  line(`Experiment: ${experiment.name} (${experiment.id})`);
  line(`Created: ${experiment.created_at}`);
  line(`Dataset: ${experiment.dataset?.samples} images (${experiment.dataset?.ai} AI-generated, ${experiment.dataset?.real} real)`);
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
            {experiment.dataset?.samples} labelled images ({experiment.dataset?.ai} AI-generated, {experiment.dataset?.real} real)
            · {new Date(experiment.created_at).toLocaleString()}
          </p>
        </div>
        <div className="rl-actions">
          <button type="button" className="sc-btn" onClick={() => download(`trustweave-research-${experiment.id}.csv`, new Blob([experimentCsv(experiment)], { type: 'text/csv' }))}>
            Export CSV
          </button>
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
          <caption>Each detector on its own vs. the production majority vote (values in %, mean time in ms)</caption>
          <thead>
            <tr>
              <th scope="col">Method</th><th scope="col">Accuracy</th><th scope="col">Precision</th><th scope="col">Recall</th>
              <th scope="col">F1</th><th scope="col">Specificity</th><th scope="col">False-positive rate</th>
              <th scope="col">Coverage</th><th scope="col">Mean time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.key === 'majority_vote' ? 'rl-row--vote' : undefined}>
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
      <Reproducibility experiment={experiment} />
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
          {d.description ? ` · ${d.description}` : ''} · {d.samples} images ({d.ai} AI-generated, {d.real} real)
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
          <p className="tw-eyebrow"><FeatureIcon name="ai-image" size={15} /> Research Lab · Phase 2: benchmarking</p>
          <h1 className="sc-hero__title">Detector evaluation</h1>
          <p className="sc-hero__lede">
            Benchmarks Detectra-OpenFake, Smaug and UnivFD individually against the majority vote used in production,
            on a labelled dataset of authentic and AI-generated images. Experiments run offline and separately from the live detection service; this page only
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
                {' '}(or <code>--manifest manifest.csv</code>).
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
                      <span>{e.dataset?.samples} images · {new Date(e.created_at).toLocaleDateString()}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            {selected && <ExperimentView experiment={selected} />}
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
            <li>Results describe one dataset on one machine. They are not a general accuracy claim.</li>
          </ul>
        </section>

        <section className="rl-card">
          <h2>Planned (not implemented yet)</h2>
          <ul className="rl-defs">
            {(state.data?.planned || [
              { key: 'adaptive_fusion', title: 'Adaptive model fusion' },
              { key: 'robustness', title: 'Robustness testing (compression, resizing, noise)' },
              { key: 'explainability', title: 'Explainable AI (saliency / attribution maps)' },
            ]).map((p) => <li key={p.key}>{p.title} <span className="rl-badge">Planned</span></li>)}
          </ul>
        </section>
      </main>
    </AppFrame>
  );
}
