import { useEffect, useState } from 'react';
import PcIcon from './PcIcon.jsx';
import { formatPercent, sensitivityLabel } from './diffEngine.js';
import {
  AGREEMENT_LABEL,
  VERDICT_TONE,
  detectorVotes,
  overallFindings,
  overallHeadline,
  similarityBand,
  ssimExplanation,
  votesSentence,
} from './findings.js';

// Result summary, detector votes, measurement bars, Overall Findings and the analysis stages.
// Everything shown here is taken from results that were actually computed; nothing is estimated.

const TONE_ICON = { ok: 'check', risk: 'alert', warn: 'alert', info: 'info', muted: 'info', strong: 'alert' };

function useElapsed(since) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}

function formatSeconds(total) {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`;
}

/* ---------- analysis stages (real states only: upload %, then server processing time) ---------- */

export function AnalysisStages({ progress, startedAt, processingAt, onCancel }) {
  const total = useElapsed(startedAt);
  const inServer = progress?.phase === 'processing';
  const serverSeconds = inServer && processingAt ? Math.max(0, total - Math.floor((processingAt - startedAt) / 1000)) : 0;
  const stages = [
    {
      key: 'upload',
      state: inServer ? 'done' : 'active',
      title: 'Uploading both images',
      detail: inServer ? 'Sent. The images are not stored.' : progress?.percent ? `${progress.percent}% sent` : 'Sending…',
    },
    {
      key: 'server',
      state: inServer ? 'active' : 'pending',
      title: 'Analysing on the server',
      detail: inServer
        ? `Running for ${formatSeconds(serverSeconds)}: SHA-256 fingerprints, image information, Content Credentials and structural similarity, then Detectra, Smaug and UnivFD on each image, one image at a time.`
        : 'Fingerprints, image information, Content Credentials, structural similarity and three AI detectors per image.',
    },
    { key: 'results', state: 'pending', title: 'Showing the results', detail: 'The summary below updates as soon as the server answers.' },
  ];
  return (
    <div className="pc-busy" role="status" aria-live="polite">
      <div className="pc-busy__head">
        <span className="pc-spinner" aria-hidden="true" />
        <div className="pc-busy__text">
          <p className="pc-busy__title">Analysis in progress</p>
          <p className="pc-small pc-muted">Elapsed time {formatSeconds(total)}</p>
        </div>
        <button type="button" className="pc-btn pc-btn--quiet pc-btn--sm" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <ol className="pc-stages">
        {stages.map((stage, i) => (
          <li key={stage.key} className={`pc-stage-step is-${stage.state}`} aria-current={stage.state === 'active' ? 'step' : undefined}>
            <span className="pc-stage-step__mark" aria-hidden="true">
              {stage.state === 'done' ? <PcIcon name="check" size={14} /> : stage.state === 'active' ? <span className="pc-spinner pc-spinner--tiny" /> : i + 1}
            </span>
            <div>
              <p className="pc-stage-step__title">
                {stage.title}
                <span className="pc-sr"> ({stage.state === 'done' ? 'done' : stage.state === 'active' ? 'in progress' : 'waiting'})</span>
              </p>
              <p className="pc-stage-step__detail">{stage.detail}</p>
              {stage.key === 'upload' && stage.state === 'active' && progress?.percent > 0 && (
                <span className="pc-bar pc-bar--info" aria-hidden="true">
                  <span style={{ width: `${progress.percent}%` }} />
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>
      <p className="pc-small pc-muted">
        The server does not report its individual steps while it works, so no percentage or remaining time is shown for
        the analysis. It usually takes under a minute; the first run after the server starts takes longer while the
        detectors load.
      </p>
    </div>
  );
}

/* ---------- detector votes ---------- */

export function VoteRow({ assessment, compact = false }) {
  const votes = detectorVotes(assessment);
  if (!votes.total) return null;
  return (
    <div className={`pc-votes${compact ? ' pc-votes--compact' : ''}`}>
      <ul className="pc-votes__list" aria-label="AI detector votes">
        {votes.list.map((v) => (
          <li key={v.key} className={`pc-vote pc-vote--${v.tone}`} title={`${v.name}: ${v.label}`}>
            <span className="pc-vote__dot" aria-hidden="true" />
            <span className="pc-vote__name">{v.name}</span>
            <span className="pc-vote__value">{v.short}</span>
          </li>
        ))}
      </ul>
      <p className="pc-votes__tally">{votesSentence(votes)}</p>
    </div>
  );
}

/* ---------- measurement with a bar ---------- */

function Measure({ label, value, caption, tone, fraction, children }) {
  const width = Number.isFinite(fraction) ? Math.max(fraction > 0 ? 1 : 0, Math.min(100, fraction * 100)) : null;
  return (
    <div className="pc-measure">
      <p className="pc-measure__label">{label}</p>
      <p className="pc-measure__value">
        {value}
        {caption && <span className={`pc-measure__caption pc-tone--${tone || 'muted'}`}>{caption}</span>}
      </p>
      {width !== null && (
        <span className={`pc-bar pc-bar--${tone || 'info'}`} aria-hidden="true">
          <span style={{ width: `${width}%` }} />
        </span>
      )}
      {children}
    </div>
  );
}

function StatusLine({ busy, idleText }) {
  return busy ? (
    <p className="pc-measure__hint">
      <span className="pc-spinner pc-spinner--tiny" aria-hidden="true" /> Analysis in progress
    </p>
  ) : (
    <p className="pc-measure__hint">{idleText}</p>
  );
}

/* ---------- result summary ---------- */

export function ResultSummary({ id, names, local, server, busy, threshold }) {
  const { stats } = local;
  const s = server?.structure;
  const exact = server ? server.exact_match : local.identical;
  const headline = overallHeadline({ local, server, names });
  const band = similarityBand(stats.similarityPercent);
  const ssimText = s ? ssimExplanation(s.ssim) : null;

  return (
    <section className="pc-section pc-summary" aria-labelledby={id}>
      <div className={`pc-hero pc-hero--${busy && !server ? 'busy' : headline.tone}`}>
        <span className="pc-hero__icon" aria-hidden="true">
          {busy && !server ? <span className="pc-spinner" /> : <PcIcon name={TONE_ICON[headline.tone]} size={22} />}
        </span>
        <div>
          <h3 id={id} className="pc-hero__eyebrow">
            Result summary
          </h3>
          <p className="pc-hero__title">{busy && !server ? 'Analysis in progress' : headline.title}</p>
          <p className="pc-hero__text">{busy && !server ? 'The visual comparison is ready below; the AI results follow when the server finishes.' : headline.text}</p>
        </div>
      </div>

      <div className="pc-summary__verdicts">
        {[0, 1].map((i) => {
          const a = server?.images[i]?.ai_assessment;
          const tone = a ? VERDICT_TONE[a.verdict] : busy ? 'busy' : 'muted';
          return (
            <div key={i} className={`pc-pill pc-pill--${tone}`}>
              <span className="pc-pill__name">{names[i]}</span>
              <span className="pc-pill__verdict">
                {a ? a.label : busy ? 'Analysis in progress' : server ? 'Assessment unavailable' : 'Not analysed yet'}
              </span>
              {a ? (
                <>
                  <VoteRow assessment={a} compact />
                  <span className="pc-pill__meta">{AGREEMENT_LABEL[a.agreement] || a.agreement} · model predictions, not proof</span>
                </>
              ) : (
                <span className="pc-pill__meta">
                  {busy ? 'Detectra, Smaug and UnivFD are checking this image.' : 'Run the authenticity analysis to get the detectors’ votes.'}
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div className="pc-measures">
        <Measure
          label="Visual similarity"
          value={formatPercent(stats.similarityPercent, stats.changed > 0, 1)}
          caption={exact ? 'Identical' : band.label}
          tone={exact ? 'ok' : band.tone}
          fraction={stats.similarityPercent / 100}
        >
          <p className="pc-measure__hint">Share of pixels that look the same. Not an authenticity score.</p>
        </Measure>
        <Measure
          label="Changed pixels"
          value={formatPercent(stats.changedPercent, false, 2)}
          caption={`${stats.changed.toLocaleString()} px`}
          tone="change"
          fraction={stats.changedPercent / 100}
        >
          <p className="pc-measure__hint">
            Differ by more than {threshold}/255 ({sensitivityLabel(threshold).toLowerCase()} sensitivity). Same colour as the change map.
          </p>
        </Measure>
        <Measure
          label="Structural similarity"
          value={s ? `SSIM ${s.ssim.toFixed(3)}` : '—'}
          caption={ssimText?.label}
          tone={ssimText?.tone}
          fraction={s ? Math.max(0, Math.min(1, s.ssim)) : null}
        >
          {ssimText ? (
            <p className="pc-measure__hint">{ssimText.text} Scale: 1.000 = identical structure, 0 = unrelated.</p>
          ) : (
            <StatusLine busy={busy} idleText="Compares shapes, edges and textures. Available after the authenticity analysis." />
          )}
        </Measure>
        <Measure label="Digital fingerprint" value={exact ? 'Match' : 'Mismatch'} caption={exact ? 'Same file' : 'Different files'} tone={exact ? 'ok' : 'info'}>
          <p className="pc-measure__hint">
            {exact ? 'Both files are byte-for-byte identical.' : 'Different bytes. Re-saving or resizing alone changes a fingerprint.'}
          </p>
        </Measure>
      </div>

      <p className="pc-note">
        <PcIcon name="info" size={15} />
        <span>
          Similarity and changed pixels describe how different the pictures look. They are never a probability that an
          image is real or fake: {stats.changedPercent.toFixed(1)}% changed pixels does not mean an image is{' '}
          {stats.changedPercent.toFixed(1)}% fake.
        </span>
      </p>
    </section>
  );
}

/* ---------- overall findings ---------- */

export function OverallFindings({ id, names, local, server, busy }) {
  const items = overallFindings({ local, server, names });
  return (
    <section className="pc-section pc-overall" aria-labelledby={id}>
      <h3 id={id} className="pc-section__title">
        Overall Findings
      </h3>
      <ul className="pc-overall__list">
        {items.map((item) => {
          const pending = busy && item.key === 'auth';
          return (
            <li key={item.key} className={`pc-overall__item pc-overall__item--${pending ? 'busy' : item.tone}`}>
              <span className="pc-overall__icon" aria-hidden="true">
                {pending ? <span className="pc-spinner pc-spinner--tiny" /> : <PcIcon name={TONE_ICON[item.tone] || 'info'} size={18} />}
              </span>
              <div>
                <p className="pc-overall__topic">{item.topic}</p>
                <p className="pc-overall__title">{pending ? 'Analysis in progress' : item.title}</p>
                <p className="pc-overall__text">
                  {pending ? 'Detectra, Smaug and UnivFD are checking both images on the server.' : item.text}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
