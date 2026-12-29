import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { FeatureIcon } from '../FeatureIcon.jsx';
import { getSecurityStatus } from '../../api/security.js';
import { askWeave } from '../../utils/askWeave.js';

// Dashboard side panels. Only real data is shown: counts come from the user's saved records, account protection
// comes from the signed-in user and the Security Center status endpoint. Anything the backend does not confirm is
// shown as "not available", never assumed.

/* ---------- C. result breakdown ---------- */

function aiPrediction(item) {
  const prediction = String(item.details?.prediction || '').toUpperCase();
  if (prediction.includes('AI')) return 'ai';
  if (prediction.includes('AUTHENTIC')) return 'authentic';
  return 'inconclusive';
}

// Each kind of result is its own group: an exact byte comparison, a visual similarity estimate and an AI model
// prediction measure different things and are never added together.
function buildGroups(items) {
  const comparisons = items.filter((item) => item.kind === 'comparison');
  const visual = items.filter((item) => item.kind === 'image_report' && item.report_type === 'visual_comparison');
  const ai = items.filter((item) => item.kind === 'image_report' && item.report_type === 'ai_image_detection');
  const video = items.filter((item) => item.kind === 'image_report' && item.report_type === 'ai_video_detection');
  const voice = items.filter((item) => item.kind === 'image_report' && item.report_type === 'voice_detection');
  const analysis = items.filter(
    (item) => item.kind === 'image_report'
      && !['visual_comparison', 'ai_image_detection', 'ai_video_detection', 'voice_detection'].includes(item.report_type),
  );
  const fingerprints = items.filter((item) => item.kind === 'fingerprint');
  const count = (list, test) => list.filter(test).length;

  return [
    {
      key: 'comparison',
      title: 'File comparisons',
      note: 'Exact SHA-256 check against a saved record.',
      total: comparisons.length,
      rows: [
        { label: 'Match · identical bytes', value: count(comparisons, (i) => i.result_status === 'MATCH'), tone: 'ok' },
        { label: 'Mismatch · file changed', value: count(comparisons, (i) => i.result_status === 'MISMATCH'), tone: 'risk' },
      ],
    },
    {
      key: 'ai',
      title: 'AI image detection',
      note: 'Model predictions — useful signals, not proof.',
      total: ai.length,
      rows: [
        { label: 'Predicted AI-generated', value: count(ai, (i) => aiPrediction(i) === 'ai'), tone: 'risk' },
        { label: 'Predicted authentic', value: count(ai, (i) => aiPrediction(i) === 'authentic'), tone: 'ok' },
        { label: 'Inconclusive', value: count(ai, (i) => aiPrediction(i) === 'inconclusive'), tone: 'warn' },
      ],
    },
    {
      key: 'video',
      title: 'AI video detection',
      note: 'Sampled-frame model readings — useful signals, not proof.',
      total: video.length,
      rows: [
        { label: 'Frames flagged as AI', value: count(video, (i) => ['MOSTLY_FLAGGED_AI', 'SOME_FLAGGED_AI'].includes(i.details?.code)), tone: 'risk' },
        { label: 'No frame flagged', value: count(video, (i) => i.details?.code === 'NONE_FLAGGED'), tone: 'ok' },
        { label: 'Inconclusive', value: count(video, (i) => !['MOSTLY_FLAGGED_AI', 'SOME_FLAGGED_AI', 'NONE_FLAGGED'].includes(i.details?.code)), tone: 'warn' },
      ],
    },
    {
      key: 'voice',
      title: 'Voice detection',
      note: 'VoiceGuard model predictions — useful signals, not proof.',
      total: voice.length,
      rows: [
        { label: 'Predicted spoofed speech', value: count(voice, (i) => i.details?.prediction === 'SPOOF'), tone: 'risk' },
        { label: 'Predicted genuine speech', value: count(voice, (i) => i.details?.prediction === 'BONAFIDE'), tone: 'ok' },
      ],
    },
    {
      key: 'visual',
      title: 'Image comparisons',
      note: 'Visual similarity estimate between two images.',
      total: visual.length,
      rows: [
        { label: 'Identical files', value: count(visual, (i) => i.details?.verdict === 'identical_bytes'), tone: 'ok' },
        {
          label: 'Different but similar',
          value: count(visual, (i) => ['visually_very_similar', 'visually_similar'].includes(i.details?.verdict)),
          tone: 'warn',
        },
        { label: 'Different images', value: count(visual, (i) => i.details?.verdict === 'different'), tone: 'risk' },
      ],
    },
    {
      key: 'records',
      title: 'Saved records',
      note: 'Records you created; these have no verdict.',
      total: fingerprints.length + analysis.length,
      rows: [
        { label: 'Fingerprints', value: fingerprints.length, tone: 'neutral' },
        { label: 'Image analyses', value: analysis.length, tone: 'neutral' },
      ],
    },
  ].filter((group) => group.total > 0);
}

export function ResultBreakdown({ items, ready, unavailableText }) {
  const groups = useMemo(() => buildGroups(items), [items]);

  return (
    <section className="tw-panel" aria-labelledby="db-breakdown">
      <div className="tw-db__section-head">
        <h2 id="db-breakdown" className="tw-db__title">
          Result breakdown
        </h2>
      </div>
      {!ready ? (
        <p className="tw-db__note">{unavailableText}</p>
      ) : groups.length === 0 ? (
        <p className="tw-db__note">Results appear here after your first saved comparison, AI image, video or voice check.</p>
      ) : (
        <div className="tw-break">
          {groups.map((group) => (
            <div key={group.key} className="tw-break__group">
              <p className="tw-break__title">
                {group.title}
                <span>{group.total}</span>
              </p>
              <ul className="tw-break__rows">
                {group.rows
                  .filter((row) => row.value > 0 || group.key !== 'records')
                  .map((row) => (
                    <li key={row.label} className={`tw-break__row tw-break__row--${row.tone}`}>
                      <span className="tw-break__label">{row.label}</span>
                      <span className="tw-break__value">{row.value}</span>
                      <span className="tw-break__meter" aria-hidden="true">
                        <span style={{ width: `${group.total ? (row.value / group.total) * 100 : 0}%` }} />
                      </span>
                    </li>
                  ))}
              </ul>
              <p className="tw-break__note">{group.note}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ---------- D. account protection ---------- */

function useSecurityStatus(enabled) {
  const [state, setState] = useState({ status: 'idle', data: null });

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- start of an external request
    setState({ status: 'loading', data: null });
    getSecurityStatus()
      .then((data) => !cancelled && setState({ status: data?.account ? 'ready' : 'error', data }))
      .catch(() => !cancelled && setState({ status: 'error', data: null }));
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return state;
}

function ProtectionRow({ icon, label, value, tone }) {
  return (
    <li className="tw-protect__row">
      <span className={`tw-protect__icon tw-protect__icon--${tone}`} aria-hidden="true">
        <FeatureIcon name={icon} size={16} />
      </span>
      <span className="tw-protect__label">{label}</span>
      <span className={`tw-protect__value tw-protect__value--${tone}`}>{value}</span>
    </li>
  );
}

export function AccountProtection({ user, isAuthenticated, authStatus, authError }) {
  const security = useSecurityStatus(Boolean(isAuthenticated && user));
  const account = security.status === 'ready' ? security.data.account : null;
  const pending = security.status === 'loading' || security.status === 'idle';
  const unconfirmed = { value: pending ? 'Checking…' : 'Not available', tone: 'muted' };

  if (!isAuthenticated || !user) {
    return (
      <section className="tw-panel" aria-labelledby="db-account">
        <div className="tw-db__section-head">
          <h2 id="db-account" className="tw-db__title">
            Account protection
          </h2>
        </div>
        <div className="tw-state">
          <p className="tw-state__title">
            {authStatus === 'loading' ? 'Checking your sign-in…' : authStatus === 'error' ? 'Sign-in status unknown' : 'You are not signed in'}
          </p>
          <p>{authStatus === 'error' ? authError : 'Log in to keep a private history of your verifications.'}</p>
          {authStatus !== 'loading' && (
            <Link className="tw-btn tw-btn--primary" to="/login">
              Log in
            </Link>
          )}
        </div>
      </section>
    );
  }

  const twoFactor = account
    ? account.two_factor_enabled
      ? { value: 'On', tone: 'ok' }
      : { value: 'Off', tone: 'warn' }
    : unconfirmed;
  const passkeys = account
    ? account.passkeys > 0
      ? { value: `${account.passkeys} registered`, tone: 'ok' }
      : { value: 'None', tone: 'muted' }
    : unconfirmed;
  const sessions = account ? `${account.active_sessions} active` : authError ? 'Could not re-check' : 'Active';

  return (
    <section className="tw-panel" aria-labelledby="db-account">
      <div className="tw-db__section-head">
        <h2 id="db-account" className="tw-db__title">
          Account protection
        </h2>
      </div>
      <p className="tw-protect__who" title={user.email}>
        <FeatureIcon name="user" size={15} />
        {user.email}
      </p>
      <ul className="tw-protect">
        <ProtectionRow
          icon="email"
          label="E-mail"
          value={user.is_email_verified ? 'Verified' : 'Not verified'}
          tone={user.is_email_verified ? 'ok' : 'warn'}
        />
        <ProtectionRow icon="clock" label="Sessions" value={sessions} tone={authError ? 'warn' : 'ok'} />
        <ProtectionRow icon="lock" label="Two-factor" value={twoFactor.value} tone={twoFactor.tone} />
        <ProtectionRow icon="shield" label="Passkeys" value={passkeys.value} tone={passkeys.tone} />
      </ul>
      {security.status === 'error' && (
        <p className="tw-db__note tw-protect__note">Two-factor and passkey status could not be confirmed right now.</p>
      )}
      <div className="tw-account__links">
        <Link className="tw-btn tw-btn--sm" to="/security">
          <FeatureIcon name="lock" size={15} />
          Security Center
        </Link>
        <Link className="tw-btn tw-btn--sm" to="/profile">
          <FeatureIcon name="user" size={15} />
          Profile
        </Link>
      </div>
    </section>
  );
}

/* ---------- G. Weave AI insights ---------- */

const WEAVE_QUESTIONS = [
  'How should I interpret my verification result?',
  'Why do AI detectors disagree?',
  'How can I verify a suspicious image?',
  'How can I protect important digital documents?',
];

export function WeaveInsights() {
  return (
    <section className="tw-panel tw-weave-card" aria-labelledby="db-weave">
      <div className="tw-db__section-head">
        <h2 id="db-weave" className="tw-db__title">
          Ask Weave AI
        </h2>
        <FeatureIcon name="sparkle" size={18} className="tw-weave-card__icon" />
      </div>
      <ul className="tw-weave-card__list">
        {WEAVE_QUESTIONS.map((question) => (
          <li key={question}>
            <button type="button" className="tw-weave-card__q" onClick={() => askWeave(question)}>
              <span>{question}</span>
              <FeatureIcon name="chevronRight" size={15} />
            </button>
          </li>
        ))}
      </ul>
      <p className="tw-db__note">Opens the assistant with the question filled in. Your records are not sent.</p>
    </section>
  );
}

/* ---------- E. digital trust insights ---------- */

const TIPS = [
  {
    icon: 'fingerprint',
    title: 'Fingerprint originals early',
    text: 'Save a SHA-256 fingerprint when you receive an important file. Later, one comparison shows whether even a single byte changed.',
  },
  {
    icon: 'ai',
    title: 'Treat AI scores as signals',
    text: 'Detectors are trained on different data and can disagree. Combine the result with the source, context and other checks.',
  },
  {
    icon: 'provenance',
    title: 'Keep the trail',
    text: 'A provenance timeline and PDF report record when a file was fingerprinted and compared, which helps when you need to explain it later.',
  },
  {
    icon: 'payment',
    title: 'Confirm payments at the source',
    text: 'A screenshot can be edited. Check the transaction in your bank or payment app before you hand over goods or money.',
  },
];

export function TrustInsights() {
  return (
    <section className="tw-panel" aria-labelledby="db-tips">
      <div className="tw-db__section-head">
        <h2 id="db-tips" className="tw-db__title">
          Digital trust insights
        </h2>
      </div>
      <ul className="tw-tips">
        {TIPS.map((tip) => (
          <li key={tip.title} className="tw-tips__item">
            <span className="tw-tips__icon" aria-hidden="true">
              <FeatureIcon name={tip.icon} size={17} />
            </span>
            <div>
              <p className="tw-tips__title">{tip.title}</p>
              <p className="tw-tips__text">{tip.text}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
