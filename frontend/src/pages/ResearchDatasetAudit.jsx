import { useEffect, useState } from 'react';
import {
  SEVERITY_LABELS, auditAttributeRows, duplicateMembersText, getDatasetAudit, listDatasetAudits,
} from '../api/research.js';

// Dataset Quality & Bias Monitor, read-only. Audits are produced offline (python -m app.research.dataset_audit);
// this panel shows the saved reports: warnings, counts, duplicates/leakage and the properties that predict the label.

const pct = (x) => (x == null ? '–' : `${Math.round(x * 100)}%`);

function Counts({ title, counts }) {
  const entries = Object.entries(counts || {});
  if (!entries.length) return null;
  return (
    <div>
      <h3 className="rl-subhead">{title}</h3>
      <p className="sc-small">{entries.map(([k, n]) => `${k} ${n}`).join(' · ')}</p>
    </div>
  );
}

export function AuditView({ audit }) {
  const rows = auditAttributeRows(audit);
  const dup = audit.duplicates || {};
  const pairs = [...(dup.exact_groups || []).map((g) => ({ ...g, kind: 'Exact (SHA-256)', text: duplicateMembersText(g.members) })),
    ...(dup.near_pairs || []).map((p) => ({ ...p, kind: `Near (pHash ${p.phash_distance}${p.ssim != null ? `, SSIM ${p.ssim}` : ''})`, text: duplicateMembersText([p.a, p.b]) }))];
  const d = audit.dataset || {};
  return (
    <>
      <p className="sc-small">
        {d.name}: {d.audited} of {d.rows} images audited, {new Date(audit.created_at).toLocaleString()}.
        {' '}No model loaded; peak process memory {audit.runtime?.peak_process_memory_mb ?? '–'} MB.
        {d.unreadable?.length ? ` ${d.unreadable.length} file(s) could not be read.` : ''}
      </p>

      <h3 className="rl-subhead">Warnings</h3>
      {audit.warnings?.length ? (
        <ul className="rl-defs">
          {audit.warnings.map((w) => (
            <li key={w.code}>
              <span className={w.severity === 'info' ? 'rl-badge' : 'rl-badge rl-badge--mock'}>{SEVERITY_LABELS[w.severity]}</span> {w.message}
            </li>
          ))}
        </ul>
      ) : <p className="rl-muted">No warnings.</p>}

      <h3 className="rl-subhead">Properties that could act as shortcuts</h3>
      <div className="rl-table-wrap">
        <table className="rl-table">
          <thead>
            <tr><th scope="col">Property</th><th scope="col">Predicts label</th><th scope="col">Guessing</th><th scope="col">Cramér’s V</th><th scope="col">By class</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">{r.title}{r.flag && <span className={r.flag === 'info' ? 'rl-badge' : 'rl-badge rl-badge--mock'}>{SEVERITY_LABELS[r.flag]}</span>}</th>
                <td>{pct(r.accuracy)}</td><td>{pct(r.majority)}</td><td>{r.v?.toFixed(2) ?? '–'}</td><td className="sc-small">{r.breakdown}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="rl-chart__note">“Predicts label”: accuracy of guessing each image’s label from this property alone (values seen in fewer than 3 images count as a coin flip). A property well above guessing differs between the classes for reasons unrelated to how the image was made, so a detector’s score on this dataset may partly reflect it.</p>

      <h3 className="rl-subhead">Duplicates and leakage</h3>
      {pairs.length ? (
        <ul className="rl-defs">
          {pairs.map((p) => (
            <li key={p.text}>
              <strong>{p.kind}</strong>: {p.text}
              {p.cross_class && <span className="rl-badge rl-badge--mock">Both classes</span>}
              {p.cross_split && <span className="rl-badge rl-badge--mock">Crosses splits</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="rl-muted">
          No exact or near duplicates (pHash ≤ {dup.settings?.near_max_phash_distance} of 64 bits, or ≤ {dup.settings?.review_max_phash_distance} with SSIM ≥ {dup.settings?.review_min_ssim}).
          {!d.has_splits && ' No split column, so train/test leakage could not be checked.'}
        </p>
      )}

      <Counts title="Classes" counts={audit.counts?.classes} />
      <Counts title="Splits" counts={audit.counts?.splits} />
      <Counts title="AI architectures" counts={audit.counts?.architectures} />
      <Counts title="AI generators" counts={audit.counts?.generators} />
      <Counts title="Real image sources" counts={audit.counts?.real_sources} />
    </>
  );
}

export default function DatasetAudits() {
  const [list, setList] = useState(null);
  const [selected, setSelected] = useState('');
  const [loaded, setLoaded] = useState({ id: '', audit: null, error: '' }); // the answer for one audit id

  useEffect(() => {
    let alive = true;
    listDatasetAudits().then((d) => {
      if (!alive) return;
      setList(d.audits || []);
      if (d.audits?.length) setSelected(d.audits[0].id);
    }).catch(() => alive && setList([])); // older servers have no dataset-audits endpoint
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!selected) return undefined;
    let alive = true;
    getDatasetAudit(selected)
      .then((d) => alive && setLoaded({ id: selected, audit: d, error: '' }))
      .catch((e) => alive && setLoaded({ id: selected, audit: null, error: e.message }));
    return () => { alive = false; };
  }, [selected]);

  if (!list?.length) return null;
  const current = loaded.id === selected ? loaded : { audit: null, error: '' };
  return (
    <section className="rl-card" aria-labelledby="rl-audit-title">
      <h2 id="rl-audit-title">Dataset quality and bias</h2>
      <p className="sc-small">Checks an evaluation dataset before its results are trusted: duplicates and leakage, balance, and properties (format, size, JPEG quality, metadata) that differ between real and AI images.</p>
      {list.length > 1 && (
        <label className="sc-small">
          Audit{' '}
          <select value={selected} onChange={(e) => setSelected(e.target.value)}>
            {list.map((a) => <option key={a.id} value={a.id}>{a.name} ({new Date(a.created_at).toLocaleDateString()})</option>)}
          </select>
        </label>
      )}
      {current.error && <p className="rl-muted" role="alert">{current.error}</p>}
      {current.audit ? <AuditView audit={current.audit} /> : !current.error && <p className="rl-muted">Loading…</p>}
    </section>
  );
}
