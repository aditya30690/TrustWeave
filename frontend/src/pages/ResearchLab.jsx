import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AppFrame from '../features/AppFrame.jsx';
import { FeatureIcon } from '../features/FeatureIcon.jsx';
import { useAuth } from '../auth/authContextValue.js';
import { experimentCsv, getExperiment, listExperiments, metricRows } from '../api/research.js';
import './Security.css';
import './ResearchLab.css';

// Research Lab (Phase 1): shows only results of experiments that were actually run offline on a labelled dataset.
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
  line(`Experiment: ${experiment.name} (${experiment.id})`);
  line(`Created: ${experiment.created_at}`);
  line(`Dataset: ${experiment.dataset?.samples} images (${experiment.dataset?.ai} AI-generated, ${experiment.dataset?.real} real)`);
  line('Positive class: AI-generated. Values are percentages of decided samples; inconclusive results are abstentions.', 9, 26);
  line('Method | Accuracy | Precision | Recall | F1 | Coverage | Mean ms | TP FP TN FN', 9);
  metricRows(experiment).forEach((r) => {
    line(`${r.label} | ${r.accuracy} | ${r.precision} | ${r.recall} | ${r.f1} | ${r.coverage} | ${r.meanMs} | `
      + `${r.cm.tp} ${r.cm.fp} ${r.cm.tn} ${r.cm.fn}`, 9);
  });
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
          <h2 id="rl-exp-title">{experiment.name}</h2>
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
              <th scope="col">F1</th><th scope="col">Coverage</th><th scope="col">Mean time</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={r.key === 'majority_vote' ? 'rl-row--vote' : undefined}>
                <th scope="row">{r.label}</th>
                <td>{r.accuracy || '–'}</td><td>{r.precision || '–'}</td><td>{r.recall || '–'}</td>
                <td>{r.f1 || '–'}</td><td>{r.coverage || '–'}</td><td>{r.meanMs || '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="rl-matrices">
        {rows.map((r) => (
          <div key={r.key} className="rl-matrix-card">
            <h3>{r.label}</h3>
            <Matrix cm={r.cm} />
          </div>
        ))}
      </div>
    </section>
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
          <p className="tw-eyebrow"><FeatureIcon name="ai-image" size={15} /> Research Lab · Phase 1</p>
          <h1 className="sc-hero__title">Detector evaluation</h1>
          <p className="sc-hero__lede">
            Compares Detectra-OpenFake, Smaug and UnivFD individually with the majority vote used in production, on a
            labelled dataset. Experiments run offline and separately from the live detection service; this page only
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
              recall, F1, confusion matrices and inference times appear here after the first run.
            </p>
            <ol>
              <li>Prepare a CSV manifest with the columns <code>path,label</code> (label: <code>ai</code> or <code>real</code>).</li>
              <li>On the server, with enough free memory, run <code>python -m app.research.evaluate --manifest manifest.csv --limit 50</code>.</li>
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
                      <strong>{e.name}</strong>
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
