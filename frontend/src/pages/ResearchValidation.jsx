import { useEffect, useState } from 'react';
import { listValidations, validationCsv, validationSummary } from '../api/research.js';
import { pdfWriter } from './researchShared.js';

// Phase 8: controlled validation studies, read-only. Every number shown comes from a saved study file written by
// app/research/validate.py on real models; nothing here is estimated in the browser.

const TITLES = { avsync: 'Audio-video consistency', regions: 'Regional screening', xai: 'Explainability (deletion test)' };

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportPdf(studies) {
  const pdf = await pdfWriter();
  pdf.text('TrustWeave Research Lab - Controlled validation studies', 14, 22);
  pdf.text('Small pilot studies on real models. They are not general accuracy claims.', 9, 18);
  studies.forEach((s) => {
    pdf.gap(6);
    pdf.text(`${TITLES[s.study] || s.study}: ${s.name}`, 11, 16);
    pdf.text(`${s.created_at} · ${s.dataset?.source || ''}${s.dataset?.licence ? ` (${s.dataset.licence})` : ''}`, 8, 12);
    validationSummary(s).forEach((l) => pdf.text(`- ${l}`));
    pdf.text(`Settings: ${Object.entries(s.settings || {}).map(([k, v]) => `${k} = ${Array.isArray(v) ? v.join(', ') : v}`).join('; ')}`, 8, 12);
    (s.limitations || []).forEach((l) => pdf.text(`Limitation: ${l}`, 8, 12));
  });
  pdf.save(`trustweave-validation-${Date.now()}.pdf`);
}

export default function ValidationStudies() {
  const [studies, setStudies] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    listValidations().then((d) => alive && setStudies(d.studies || [])).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, []);
  if (error) return null; // older servers have no studies endpoint; the rest of the lab still works
  if (!studies?.length) return null;
  return (
    <section className="rl-card" aria-labelledby="rl-val-title">
      <div className="rl-card__head">
        <div>
          <h2 id="rl-val-title">Controlled validation studies <span className="rl-badge">Pilot · real models</span></h2>
          <p className="sc-small">Known, controlled changes (audio shifts, pasted regions, removed image areas) check whether the experimental tools react as intended. Small samples: read them as evidence about the method, not as accuracy figures.</p>
        </div>
        <div className="rl-actions">
          <button type="button" className="sc-btn" onClick={() => exportPdf(studies)}>Export PDF</button>
        </div>
      </div>
      {studies.map((s) => (
        <article key={s.id} className="rl-val">
          <h3 className="rl-subhead">{TITLES[s.study] || s.study}: {s.name}</h3>
          <p className="rl-chart__note">
            {new Date(s.created_at).toLocaleString()} · {s.dataset?.source}{s.dataset?.licence ? ` (${s.dataset.licence})` : ''}
          </p>
          <ul className="rl-defs">{validationSummary(s).map((l) => <li key={l}>{l}</li>)}</ul>
          <details className="rl-repro">
            <summary>Per-item results ({s.rows?.length || 0}), settings and limitations</summary>
            <div className="rl-table-wrap">
              <table className="rl-table rl-val__table">
                <thead><tr>{Object.keys(s.rows?.[0] || {}).map((k) => <th key={k} scope="col">{k.replace(/_/g, ' ')}</th>)}</tr></thead>
                <tbody>
                  {(s.rows || []).map((r, i) => (
                    <tr key={i}>{Object.values(r).map((v, j) => <td key={j}>{v === null ? '–' : Array.isArray(v) ? v.join(', ') : String(v)}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ul className="rl-defs">
              {Object.entries(s.settings || {}).map(([k, v]) => <li key={k}>{k.replace(/_/g, ' ')}: {Array.isArray(v) ? v.join(', ') : String(v)}</li>)}
              {(s.limitations || []).map((l) => <li key={l}>Limitation: {l}</li>)}
            </ul>
            <button type="button" className="sc-btn" onClick={() => download(`trustweave-validation-${s.study}-${s.id}.csv`, validationCsv(s))}>Export CSV</button>
          </details>
        </article>
      ))}
    </section>
  );
}
