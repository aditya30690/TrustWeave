import { useEffect, useState } from 'react';
import { VERSION_STATUS, getModelCards, measuredText, versionText } from '../api/research.js';

// W.3 model cards, read-only. Author-reported facts, how TrustWeave uses each model, the installed version, and
// metrics measured in saved experiments (marked current only if the experiment recorded the installed version).

export default function ModelCards() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    getModelCards().then((d) => alive && setData(d)).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, []);
  if (error || !data?.cards?.length) return null; // older servers have no model-cards endpoint

  return (
    <section className="rl-card" aria-labelledby="rl-cards-title">
      <h2 id="rl-cards-title">Model cards</h2>
      <p className="sc-small">{data.notes.join(' ')}</p>
      {data.cards.map((c) => (
        <details key={c.key} className="rl-repro rl-model">
          <summary>
            <strong>{c.name}</strong> <span className="rl-badge">{c.modality}</span>{' '}
            <span className="sc-small">{versionText(c.installed)}</span>
          </summary>
          <dl className="rl-model__facts">
            <dt>Role in TrustWeave</dt><dd>{c.role}</dd>
            <dt>Architecture</dt><dd>{c.architecture}</dd>
            <dt>Base model</dt><dd>{c.base_model}</dd>
            <dt>Training data</dt><dd>{c.training_data}</dd>
            <dt>Licence</dt><dd>{c.licence}</dd>
            <dt>Input</dt><dd>{c.input}</dd>
            <dt>Decision rule</dt>
            <dd>{c.installed.threshold != null ? `AI probability ≥ ${c.installed.threshold} → AI-generated` : c.installed.rule}</dd>
          </dl>
          <h3 className="rl-subhead">{c.reported_label}</h3>
          <ul className="rl-defs">{c.reported.map((r) => <li key={r}>{r}</li>)}</ul>
          <h3 className="rl-subhead">Known weaknesses</h3>
          <ul className="rl-defs">
            {c.weaknesses.map((w) => <li key={w.text}><span className="rl-badge">{w.source === 'authors' ? 'Authors' : 'TrustWeave'}</span> {w.text}</li>)}
          </ul>
          <h3 className="rl-subhead">Measured by TrustWeave</h3>
          {c.measured.length ? (
            <ul className="rl-defs">
              {c.measured.map((m) => (
                <li key={m.experiment_id}>
                  <strong>{m.experiment}</strong> ({new Date(m.created_at).toLocaleDateString()}): {measuredText(m)}.{' '}
                  <span className={m.version_status === 'current' ? 'rl-badge' : 'rl-badge rl-badge--mock'}>{VERSION_STATUS[m.version_status]}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rl-muted">Not measured yet: no saved experiment has answers from this model.</p>
          )}
          <p className="rl-chart__note">Sources: {c.sources.join(' · ')}</p>
        </details>
      ))}
    </section>
  );
}
