import { useEffect, useState } from 'react';
import {
  ERROR_KIND_LABELS, METHOD_LABELS, errorBreakdownRows, errorCaseFacts, errorTestRows, getErrorAnalysis, listErrorAnalyses,
} from '../api/research.js';

// R.E error analysis, read-only. Analyses are produced offline (python -m app.research.error_analysis) from a saved
// experiment's recorded predictions; no model runs. Shows which images a detector got wrong and whether its errors
// follow a file property or source inside each class.

const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);

export function MethodErrors({ name, method }) {
  const breakdown = errorBreakdownRows(method);
  const tests = errorTestRows(method);
  const byClass = method.error_rate_by_class || {};
  return (
    <>
      <h3 className="rl-subhead">{METHOD_LABELS[name] || name}</h3>
      <p className="sc-small">
        {method.errors} errors of {method.decided} decided images: {method.false_positives} false positives
        {byClass.real ? ` (${pct(byClass.real.error_rate)} of real images)` : ''}, {method.false_negatives} missed AI images
        {byClass.ai ? ` (${pct(byClass.ai.error_rate)} of AI images)` : ''}; {method.confident_errors} made with high confidence.
        {method.abstained ? ` ${method.abstained} abstained (not counted).` : ''}
      </p>

      {method.cases?.length > 0 && (
        <div className="rl-table-wrap">
          <table className="rl-table">
            <caption className="sc-small">Misclassified images, most confident first</caption>
            <thead><tr><th scope="col">Image</th><th scope="col">Error</th><th scope="col">AI score</th><th scope="col">File and source</th></tr></thead>
            <tbody>
              {method.cases.map((c) => (
                <tr key={c.file}>
                  <th scope="row">{c.file}</th>
                  <td>{ERROR_KIND_LABELS[c.kind] || c.kind}{c.confident && <span className="rl-badge rl-badge--mock">Confident</span>}</td>
                  <td>{c.score == null ? '–' : c.score.toFixed(3)}</td>
                  <td className="sc-small">{errorCaseFacts(c)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {breakdown.length > 0 && (
        <div className="rl-table-wrap">
          <table className="rl-table">
            <caption className="sc-small">Error rate by group, within each class</caption>
            <thead><tr><th scope="col">Property</th><th scope="col">Class</th><th scope="col">Errors per group</th></tr></thead>
            <tbody>
              {breakdown.map((r) => (
                <tr key={r.key}><th scope="row">{r.property}</th><td>{r.cls}</td><td className="sc-small">{r.text}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tests.length > 0 && (
        <div className="rl-table-wrap">
          <table className="rl-table">
            <caption className="sc-small">Within-class tests (Fisher’s exact, two largest groups; Holm-adjusted)</caption>
            <thead><tr><th scope="col">Property</th><th scope="col">Class</th><th scope="col">Comparison</th><th scope="col">p</th><th scope="col">p (Holm)</th></tr></thead>
            <tbody>
              {tests.map((t) => (
                <tr key={t.key}>
                  <th scope="row">{t.property}</th><td>{t.cls}</td><td>{t.comparison}</td><td>{t.p}</td>
                  <td>{t.pHolm}{t.holdsAfterHolm && <span className="rl-badge">p &lt; 0.05</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function ErrorAnalysisView({ analysis }) {
  const e = analysis.experiment || {};
  const d = analysis.dataset || {};
  return (
    <>
      <p className="sc-small">
        Experiment: {e.name || e.id} on {d.name}, analysed {new Date(analysis.created_at).toLocaleString()}.
        {d.fingerprint_matches === false && ' The dataset has changed since the run.'}
        {d.unmatched_samples?.length ? ` ${d.unmatched_samples.length} sample(s) not found in the dataset.` : ''}
      </p>
      {Object.entries(analysis.methods || {}).map(([name, method]) => <MethodErrors key={name} name={name} method={method} />)}
      <ul className="rl-chart__note">
        {(analysis.notes || []).map((n) => <li key={n}>{n}</li>)}
      </ul>
    </>
  );
}

export default function ErrorAnalyses() {
  const [list, setList] = useState(null);
  const [selected, setSelected] = useState('');
  const [loaded, setLoaded] = useState({ id: '', analysis: null, error: '' }); // the answer for one analysis id

  useEffect(() => {
    let alive = true;
    listErrorAnalyses().then((d) => {
      if (!alive) return;
      setList(d.analyses || []);
      if (d.analyses?.length) setSelected(d.analyses[0].id);
    }).catch(() => alive && setList([])); // older servers have no error-analyses endpoint
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!selected) return undefined;
    let alive = true;
    getErrorAnalysis(selected)
      .then((d) => alive && setLoaded({ id: selected, analysis: d, error: '' }))
      .catch((err) => alive && setLoaded({ id: selected, analysis: null, error: err.message }));
    return () => { alive = false; };
  }, [selected]);

  if (!list?.length) return null;
  const current = loaded.id === selected ? loaded : { analysis: null, error: '' };
  return (
    <section className="rl-card" aria-labelledby="rl-errors-title">
      <h2 id="rl-errors-title">Error analysis</h2>
      <p className="sc-small">Which images a detector got wrong, and whether its mistakes depend on file format, size, metadata or source inside each class. Read from the stored predictions; no model is run.</p>
      {list.length > 1 && (
        <label className="sc-small">
          Analysis{' '}
          <select value={selected} onChange={(ev) => setSelected(ev.target.value)}>
            {list.map((a) => <option key={a.id} value={a.id}>{a.experiment?.name || a.id} ({new Date(a.created_at).toLocaleDateString()})</option>)}
          </select>
        </label>
      )}
      {current.error && <p className="rl-muted" role="alert">{current.error}</p>}
      {current.analysis ? <ErrorAnalysisView analysis={current.analysis} /> : !current.error && <p className="rl-muted">Loading…</p>}
    </section>
  );
}
