import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useSavedHistory } from '../hooks/useSavedHistory';
import { formatBytes, formatSavedDate } from '../utils/formatters';
import { useAuth } from '../auth/authContextValue.js';
import { getDashboardPreferences } from '../utils/dashboardPreferences.js';
import AppFrame from '../features/AppFrame.jsx';
import { CATEGORIES, FEATURES } from '../features/catalog';
import { FeatureIcon } from '../features/FeatureIcon.jsx';
import TrustShieldVisual from '../features/TrustShieldVisual.jsx';
import ActivityChart from '../features/dashboard/ActivityChart.jsx';
import PasskeySetupPrompt from '../features/dashboard/PasskeySetupPrompt.jsx';
import {
  AccountProtection,
  ResultBreakdown,
  TrustInsights,
  WeaveInsights,
} from '../features/dashboard/DashboardPanels.jsx';

// Dashboard (/dashboard). Every number on this page is counted from the signed-in user's saved history
// (GET /api/verification/history, up to 50 recent records of each kind). Nothing is estimated or invented.

/* ---------- quick actions (keys are shared with the Settings page) ---------- */

const QUICK_ACTIONS = [
  { key: 'verify', title: 'Verify content', desc: 'Open the Verification Hub', icon: 'hub', to: '/verify', accent: 'teal' },
  { key: 'history', title: 'View history', desc: 'Reload and jump to your saved records', icon: 'history', href: '#recent-verifications', accent: 'violet' },
  { key: 'provenance', title: 'Provenance', desc: 'Timelines and PDF reports', icon: 'provenance', to: '/verify/provenance', accent: 'teal' },
  { key: 'security', title: 'Security', desc: 'Account and session protections', icon: 'lock', to: '/security', accent: 'amber' },
];


const REPORT_PREVIEW = 3;

// Report types that are not plain image-metadata reports (everything else in image_analysis_reports is).
const NON_METADATA_REPORTS = new Set(['ai_image_detection', 'visual_comparison', 'ai_video_detection', 'voice_detection']);

// Which tools the saved records came from (only tools that save records can be counted).
const USAGE_GROUPS = [
  { label: 'Fingerprint', match: (item) => item.kind === 'fingerprint' },
  { label: 'File comparison', match: (item) => item.kind === 'comparison' },
  { label: 'AI image detection', match: (item) => item.kind === 'image_report' && item.report_type === 'ai_image_detection' },
  { label: 'Photo comparison', match: (item) => item.kind === 'image_report' && item.report_type === 'visual_comparison' },
  { label: 'AI video detection', match: (item) => item.kind === 'image_report' && item.report_type === 'ai_video_detection' },
  { label: 'Voice detection', match: (item) => item.kind === 'image_report' && item.report_type === 'voice_detection' },
  {
    label: 'Image analysis',
    match: (item) => item.kind === 'image_report' && !NON_METADATA_REPORTS.has(item.report_type),
  },
];

/* ---------- helpers ---------- */

function getGreeting(date = new Date()) {
  const hour = date.getHours();

  if (hour >= 0 && hour < 5) return 'Hey, night owl';
  if (hour >= 5 && hour < 8) return 'Hey, early bird';
  if (hour >= 8 && hour < 12) return 'Hey, morning person';
  if (hour >= 12 && hour < 17) return 'Hey, afternoon explorer';
  if (hour >= 17 && hour < 21) return 'Hey, evening adventurer';

  return 'Hey, night owl';
}

function percent(value) {
  return Number.isFinite(value) ? `${(value * 100).toFixed(1)}%` : null;
}

function isAiDetection(item) {
  return item.kind === 'image_report' && item.report_type === 'ai_image_detection';
}

function aiPrediction(item) {
  const prediction = String(item.details?.prediction || '').toUpperCase();
  if (prediction.includes('AI')) return 'ai';
  if (prediction.includes('AUTHENTIC')) return 'authentic';
  return prediction ? 'inconclusive' : null;
}

const RESULT_LABEL = {
  MATCH: { text: 'MATCH · identical bytes', tone: 'match' },
  MISMATCH: { text: 'MISMATCH · different bytes', tone: 'mismatch' },
};

const STATUS_LABEL = { fingerprint_generated: 'Fingerprint generated' };

const IMAGE_VERDICT = {
  identical_bytes: { text: 'Identical files', tone: 'match' },
  visually_very_similar: { text: 'Different files, very similar', tone: '' },
  visually_similar: { text: 'Different files, somewhat similar', tone: '' },
  different: { text: 'Different files', tone: 'mismatch' },
};

/* ---------- history items (every field shown before is still shown) ---------- */

function ImageReportItem({ item }) {
  const details = item.details || {};
  const isComparison = item.report_type === 'visual_comparison';
  const isAi = isAiDetection(item);
  const size = formatBytes(item.file_size_bytes);
  const verdict = isComparison ? IMAGE_VERDICT[details.verdict] : null;
  const similarity = isComparison ? percent(details.dhash_similarity) : null;
  const dimensions = Number.isFinite(details.width) ? `${details.width}×${details.height}` : null;
  const prediction = isAi ? aiPrediction(item) : null;
  const agreement = isAi && typeof details.detector_agreement === 'string' ? details.detector_agreement : null;
  const name = isComparison ? `${item.filename} vs ${item.other_filename}` : item.filename;
  const accent = isAi ? 'violet' : 'amber';

  return (
    <li className={`tw-hist__item tw-accent--${accent}`}>
      <div className="tw-hist__top">
        <span className="tw-hist__icon" aria-hidden="true">
          <FeatureIcon name={isAi ? 'ai-image' : 'photos'} size={18} />
        </span>
        <span className="tw-hist__name" title={name}>
          {name}
        </span>
        <time className="tw-hist__date" dateTime={item.created_at}>
          {formatSavedDate(item.created_at)}
        </time>
      </div>

      <p className="tw-hist__badges">
        <span className="tw-badge">{isAi ? 'AI image detection' : isComparison ? 'Image comparison' : 'Image analysis'}</span>
        {verdict && <span className={`tw-badge${verdict.tone ? ` tw-badge--${verdict.tone}` : ''}`}>{verdict.text}</span>}
        {isAi && details.label && (
          <span className={`tw-badge${prediction === 'ai' ? ' tw-badge--ai' : prediction === 'authentic' ? ' tw-badge--match' : ' tw-badge--warn'}`}>
            {details.label}
          </span>
        )}
        {agreement && <span className="tw-badge">Detectors: {agreement}</span>}
      </p>

      {isComparison ? (
        <p className="tw-hist__meta">
          {similarity ? `Visual similarity estimate ${similarity}` : 'Byte-for-byte identical, so no visual estimate was needed'}
        </p>
      ) : isAi ? (
        <p className="tw-hist__meta">
          {[item.content_type, size].filter(Boolean).join(' · ')} · model prediction, not proof
        </p>
      ) : (
        <p className="tw-hist__meta">
          {[details.format, dimensions, size].filter(Boolean).join(' · ')}
          {details.metadata_status === 'none_found' ? ' · no embedded metadata found' : ''}
          {details.metadata_status === 'found' ? ' · embedded metadata found' : ''}
        </p>
      )}

      <details>
        <summary>Fingerprints</summary>
        <p className="tw-hist__label">{isComparison ? 'Image A SHA-256' : 'SHA-256'}</p>
        <code className="tw-hist__hash">{item.sha256 || 'Not available'}</code>
        {isComparison && (
          <>
            <p className="tw-hist__label">Image B SHA-256</p>
            <code className="tw-hist__hash">{item.other_sha256 || 'Not available'}</code>
          </>
        )}
      </details>
    </li>
  );
}

// W.5: saved video and voice results (summary only; the media itself is never stored).
const VOICE_LABEL = { SPOOF: 'Predicted spoofed speech', BONAFIDE: 'Predicted genuine speech' };

function MediaReportItem({ item }) {
  const details = item.details || {};
  const isVoice = item.report_type === 'voice_detection';
  const size = formatBytes(item.file_size_bytes);
  let reading;
  let tone;
  let meta;
  if (isVoice) {
    reading = VOICE_LABEL[details.prediction] || 'Result saved';
    tone = details.prediction === 'SPOOF' ? 'ai' : details.prediction === 'BONAFIDE' ? 'match' : 'warn';
    const spoof = percent(details.spoof_score);
    meta = [item.content_type, size, spoof && `spoof score ${spoof}`].filter(Boolean).join(' · ');
  } else {
    reading = details.label || 'Result saved';
    tone = details.code === 'MOSTLY_FLAGGED_AI' || details.code === 'SOME_FLAGGED_AI' ? 'ai'
      : details.code === 'NONE_FLAGGED' ? 'match' : 'warn';
    const frames = Number.isFinite(details.frames_analysed) ? `${details.frames_analysed} frames analysed` : null;
    const duration = Number.isFinite(details.video?.duration_seconds) ? `${details.video.duration_seconds.toFixed(1)} s` : null;
    meta = [item.content_type, size, duration, frames].filter(Boolean).join(' · ');
  }
  return (
    <li className="tw-hist__item tw-accent--violet">
      <div className="tw-hist__top">
        <span className="tw-hist__icon" aria-hidden="true">
          <FeatureIcon name={isVoice ? 'voice' : 'video'} size={18} />
        </span>
        <span className="tw-hist__name" title={item.filename}>{item.filename}</span>
        <time className="tw-hist__date" dateTime={item.created_at}>{formatSavedDate(item.created_at)}</time>
      </div>
      <p className="tw-hist__badges">
        <span className="tw-badge">{isVoice ? 'Voice detection' : 'AI video detection'}</span>
        <span className={`tw-badge tw-badge--${tone}`}>{reading}</span>
      </p>
      <p className="tw-hist__meta">{meta} · model prediction, not proof</p>
      <details>
        <summary>Fingerprint</summary>
        <p className="tw-hist__label">SHA-256</p>
        <code className="tw-hist__hash">{item.sha256 || 'Not available'}</code>
      </details>
    </li>
  );
}

function HistoryItem({ item }) {
  if (item.kind === 'image_report' && (item.report_type === 'ai_video_detection' || item.report_type === 'voice_detection')) {
    return <MediaReportItem item={item} />;
  }
  if (item.kind === 'image_report') return <ImageReportItem item={item} />;

  const size = formatBytes(item.file_size_bytes);
  const isComparison = item.kind === 'comparison';
  const result = isComparison ? RESULT_LABEL[item.result_status] : null;
  const recordId = isComparison ? item.record_id : item.id;

  return (
    <li className="tw-hist__item tw-accent--teal">
      <div className="tw-hist__top">
        <span className="tw-hist__icon" aria-hidden="true">
          <FeatureIcon name={isComparison ? 'compare' : 'fingerprint'} size={18} />
        </span>
        <span className="tw-hist__name" title={item.filename}>
          {item.filename}
        </span>
        <time className="tw-hist__date" dateTime={item.created_at}>
          {formatSavedDate(item.created_at)}
        </time>
      </div>

      <p className="tw-hist__badges">
        <span className="tw-badge">{isComparison ? 'Comparison' : 'Fingerprint'}</span>
        {result && <span className={`tw-badge tw-badge--${result.tone}`}>{result.text}</span>}
      </p>

      {isComparison && <p className="tw-hist__meta">Compared with saved record &ldquo;{item.record_filename}&rdquo;</p>}
      <p className="tw-hist__meta">
        {item.content_type || 'Unknown type'}
        {size ? ` · ${size}` : ''}
        {!isComparison && item.analysis_status ? ` · ${STATUS_LABEL[item.analysis_status] || item.analysis_status}` : ''}
      </p>

      <details>
        <summary>Fingerprints and record ID</summary>
        <p className="tw-hist__label">{isComparison ? 'Uploaded file SHA-256' : 'SHA-256'}</p>
        <code className="tw-hist__hash">{item.sha256 || 'Not available'}</code>
        {isComparison && (
          <>
            <p className="tw-hist__label">Saved record SHA-256</p>
            <code className="tw-hist__hash">{item.original_sha256 || 'Not available'}</code>
          </>
        )}
        <p className="tw-hist__label">Record ID</p>
        <code className="tw-hist__hash">{recordId || 'removed'}</code>
      </details>

      {recordId && (
        <div className="tw-hist__actions">
          <Link to={`/verify/compare?record=${encodeURIComponent(recordId)}`}>Compare a file</Link>
          {!isComparison && <Link to={`/verify/signature/${encodeURIComponent(recordId)}`}>Sign</Link>}
          <Link to={`/verify/provenance/${encodeURIComponent(recordId)}`}>Provenance</Link>
        </div>
      )}
    </li>
  );
}

function SavedHistory({ state, onRetry, limit }) {
  const { status, items, comparisonsAvailable, imageReportsAvailable } = state;

  if (status === 'loading') {
    return (
      <div className="tw-hist" role="status" aria-live="polite" aria-label="Loading your saved verifications">
        <div className="tw-skeleton" />
        <div className="tw-skeleton" />
        <div className="tw-skeleton" />
      </div>
    );
  }

  if (status === 'loggedout') {
    return (
      <div className="tw-state">
        <p className="tw-state__title">Log in to see your history</p>
        <p>Saved verifications are private to your account. Log in, then fingerprint a file to save it here.</p>
        <Link className="tw-btn tw-btn--primary" to="/login">
          Log in
        </Link>
      </div>
    );
  }

  if (status === 'error') {
    return (
      <div className="tw-state" role="alert">
        <p className="tw-state__title">Couldn&rsquo;t load your history</p>
        <p>
          {state.message ||
            'The history service didn’t respond as expected. If the server or database was just restarted, try again in a moment.'}{' '}
          Nothing was changed.
        </p>
        <button type="button" className="tw-btn" onClick={onRetry}>
          <FeatureIcon name="refresh" size={16} />
          Try again
        </button>
      </div>
    );
  }

  const partial = (!comparisonsAvailable || !imageReportsAvailable) && (
    <p className="tw-db__note" role="status">
      Some saved reports can&rsquo;t be loaded right now, so the list may be incomplete.
    </p>
  );

  if (status === 'empty') {
    return (
      <>
        {partial}
        <div className="tw-state">
          <p className="tw-state__title">No saved verifications yet</p>
          <p>
            Fingerprint a file while logged in, compare a file with one of your records, or run an AI image check, and it
            will appear here. Only the file name, type, size, SHA-256 and time are saved, not the file itself.
          </p>
          <Link className="tw-btn tw-btn--primary" to="/verify/fingerprint">
            <FeatureIcon name="fingerprint" size={16} />
            Create a fingerprint
          </Link>
        </div>
      </>
    );
  }

  return (
    <>
      {partial}
      <ul className="tw-hist" aria-label="Saved verifications">
        {items.slice(0, limit).map((item) => (
          <HistoryItem key={`${item.kind}-${item.id}`} item={item} />
        ))}
      </ul>
    </>
  );
}

function StatCard({ icon, accent, label, value, caption, muted }) {
  return (
    <article className={`tw-stat tw-accent--${accent}`}>
      <span className="tw-stat__icon" aria-hidden="true">
        <FeatureIcon name={icon} size={20} />
      </span>
      <p className="tw-stat__label">{label}</p>
      <p className={`tw-stat__value${muted ? ' tw-stat__value--muted' : ''}`}>{value}</p>
      <p className="tw-stat__caption">{caption}</p>
    </article>
  );
}

/* ---------- page ---------- */

export default function Dashboard() {
  const [history, refreshHistory] = useSavedHistory();
  const greeting = getGreeting();

  const { hash } = useLocation();
  const { isAuthenticated, user, status: authStatus, error: authError } = useAuth();
  const displayName = user?.name?.trim().split(/\s+/)[0] || '';
  const heading = displayName ? `${greeting}, ${displayName}!` : `${greeting}!`;

  const [dashboardPreferences, setDashboardPreferences] = useState(getDashboardPreferences);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [showAllReports, setShowAllReports] = useState(false);

  useEffect(() => {
    const syncPreferences = () => setDashboardPreferences(getDashboardPreferences());
    window.addEventListener('trustweave-dashboard-preferences-updated', syncPreferences);
    return () => window.removeEventListener('trustweave-dashboard-preferences-updated', syncPreferences);
  }, []);

  // A late sign-in (for example after the server came back) loads the history that was not available before.
  useEffect(() => {
    if (isAuthenticated && (history.status === 'loggedout' || history.status === 'error')) refreshHistory();
    // Only react to a change of sign-in state, not to every history update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  // Arriving from another page with #recent-verifications scrolls to the list.
  useEffect(() => {
    if (hash === '#recent-verifications') {
      document.getElementById('recent-verifications')?.scrollIntoView();
    }
  }, [hash]);

  // "View history": reload the records, scroll to the list and move focus to its heading.
  const handleViewHistory = useCallback(
    (event) => {
      event.preventDefault();
      refreshHistory();
      const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      document
        .getElementById('recent-verifications')
        ?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      document.getElementById('db-recent')?.focus({ preventScroll: true });
    },
    [refreshHistory],
  );

  const counts = useMemo(() => {
    const items = history.items;
    const comparisons = items.filter((item) => item.kind === 'comparison');
    const aiReports = items.filter(isAiDetection);
    return {
      total: items.length,
      fingerprints: items.filter((item) => item.kind === 'fingerprint').length,
      comparisons: comparisons.length,
      matches: comparisons.filter((item) => item.result_status === 'MATCH').length,
      mismatches: comparisons.filter((item) => item.result_status === 'MISMATCH').length,
      imageReports: items.filter((item) => item.kind === 'image_report').length,
      aiReports: aiReports.length,
      aiFlagged: aiReports.filter((item) => aiPrediction(item) === 'ai').length,
      latest: items.reduce((latest, item) => (!latest || item.created_at > latest ? item.created_at : latest), null),
      allReports: items.filter((item) => item.kind === 'image_report'),
      categoriesUsed: USAGE_GROUPS.map((group) => ({ label: group.label, count: items.filter(group.match).length })).filter(
        (group) => group.count > 0,
      ),
    };
  }, [history.items]);

  const haveData = history.status === 'ready' || history.status === 'empty';
  const show = (value) => (haveData ? value : '—');
  const unavailableCaption =
    history.status === 'loading'
      ? 'Loading…'
      : history.status === 'loggedout'
        ? 'Log in to see your numbers'
        : 'History unavailable right now';

  const stats = [
    {
      key: 'total',
      icon: 'layers',
      accent: 'teal',
      label: 'Saved records',
      value: show(counts.total),
      caption: haveData ? 'In your recent history' : unavailableCaption,
    },
    {
      key: 'fingerprints',
      icon: 'fingerprint',
      accent: 'teal',
      label: 'Fingerprints',
      value: show(counts.fingerprints),
      caption: haveData ? 'SHA-256 records you saved' : unavailableCaption,
    },
    {
      key: 'comparisons',
      icon: 'compare',
      accent: 'amber',
      label: 'File comparisons',
      value: show(counts.comparisons),
      caption: haveData ? `${counts.matches} match · ${counts.mismatches} mismatch` : unavailableCaption,
    },
    {
      key: 'images',
      icon: 'ai-image',
      accent: 'violet',
      label: 'Image reports',
      value: show(counts.imageReports),
      caption: haveData
        ? counts.aiReports
          ? `${counts.aiFlagged} of ${counts.aiReports} AI checks predicted AI-generated`
          : 'Metadata, comparison and AI checks'
        : unavailableCaption,
    },
  ];

  const historyChip =
    history.status === 'ready'
      ? `${history.items.length} saved`
      : { loading: 'Loading', empty: 'None saved', loggedout: 'Log in required', error: 'Unavailable' }[history.status];

  const quickActions = QUICK_ACTIONS.filter((action) => dashboardPreferences.visibleQuickActions.includes(action.key));
  const previewLimit = dashboardPreferences.recentVerificationsLimit;
  const hiddenHistory = Math.max(0, history.items.length - previewLimit);
  const hiddenReports = Math.max(0, counts.allReports.length - REPORT_PREVIEW);
  // With few or no records the main column is short, so the tips card moves there and the two columns stay level.
  const sparse = !haveData || counts.total < 3;

  return (
    <AppFrame current="dashboard" className="tw-page--dashboard">
      <main className="tw-db">
        {/* welcome */}
        <section className="tw-db__welcome" aria-labelledby="db-title">
          <div>
            <p className="tw-eyebrow">
              <FeatureIcon name="shield" size={15} />
              Your digital trust workspace
            </p>
            <h1 id="db-title" className="tw-db__greeting">
              {heading}
            </h1>
            <p className="tw-db__sub">
              Fingerprint important files, check images, videos and voices for signs of AI, and look for warning signs in
              payment screenshots and messages. Everything you save stays private to your account.
            </p>
            <div className="tw-db__cta-row">
              <Link className="tw-btn tw-btn--primary" to="/verify">
                <FeatureIcon name="hub" size={18} />
                Start a verification
              </Link>
              <Link className="tw-btn" to="/verify/fingerprint">
                <FeatureIcon name="fingerprint" size={18} />
                Create fingerprint
              </Link>
              <Link className="tw-btn" to="/verify/ai-image">
                <FeatureIcon name="ai-image" size={18} />
                Check an image
              </Link>
            </div>
          </div>
          <div className="tw-db__visual">
            <TrustShieldVisual />
          </div>
        </section>

        {isAuthenticated && user?.id && <PasskeySetupPrompt key={user.id} userId={user.id} />}

        {/* A. verification overview */}
        <section aria-labelledby="db-overview">
          <div className="tw-db__section-head">
            <h2 id="db-overview" className="tw-db__title">
              Verification overview
            </h2>
            <span className="tw-db__chip">
              {haveData && counts.latest ? `Last activity ${formatSavedDate(counts.latest)}` : historyChip}
            </span>
          </div>
          <div className="tw-db__stats">
            {stats.map(({ key, ...stat }) => (
              <StatCard key={key} {...stat} muted={!haveData} />
            ))}
          </div>
          {haveData && counts.categoriesUsed.length > 0 && (
            <p className="tw-db__used">
              <span className="tw-db__used-label">Tools used</span>
              {counts.categoriesUsed.map((category) => (
                <span key={category.label} className="tw-badge">
                  {category.label} · {category.count}
                </span>
              ))}
            </p>
          )}
        </section>

        {/* Two independent columns. Cards keep their own content height (align-items: start); nothing is stretched
            to match the other column, so no card ever shows an empty block. */}
        <div className="tw-db__grid">
          <div className="tw-db__col tw-db__col--main">
            {/* B. activity chart */}
            <ActivityChart items={history.items} status={history.status} unavailableText={unavailableCaption} />

            {/* H. recent verifications */}
            <section className="tw-panel" id="recent-verifications" aria-labelledby="db-recent">
              <div className="tw-db__section-head">
                <h2 id="db-recent" className="tw-db__title" tabIndex={-1}>
                  Recent verifications
                </h2>
                <div className="tw-db__head-actions">
                  <span className="tw-db__chip">{historyChip}</span>
                  <button type="button" className="tw-btn tw-btn--sm" onClick={refreshHistory} aria-label="Reload saved verifications">
                    <FeatureIcon name="refresh" size={15} />
                  </button>
                </div>
              </div>
              <SavedHistory state={history} onRetry={refreshHistory} limit={showAllHistory ? history.items.length : previewLimit} />
              {history.status === 'ready' && hiddenHistory > 0 && (
                <button
                  type="button"
                  className="tw-btn tw-btn--ghost tw-btn--sm tw-db__more"
                  aria-expanded={showAllHistory}
                  onClick={() => setShowAllHistory((value) => !value)}
                >
                  {showAllHistory ? 'Show fewer' : `View all ${history.items.length}`}
                  <FeatureIcon name="chevronRight" size={15} className={showAllHistory ? 'tw-db__more-up' : 'tw-db__more-down'} />
                </button>
              )}
            </section>

            {/* H. recent reports */}
            <section className="tw-panel" aria-labelledby="db-reports">
              <div className="tw-db__section-head">
                <h2 id="db-reports" className="tw-db__title">
                  Recent reports
                </h2>
                <Link className="tw-db__link" to="/verify/provenance">
                  Provenance &amp; PDF reports
                  <FeatureIcon name="arrowRight" size={14} />
                </Link>
              </div>
              {haveData && counts.allReports.length > 0 ? (
                <>
                  <ul className="tw-hist">
                    {counts.allReports.slice(0, showAllReports ? undefined : REPORT_PREVIEW).map((item) => (
                      <ImageReportItem key={`report-${item.id}`} item={item} />
                    ))}
                  </ul>
                  {hiddenReports > 0 && (
                    <button
                      type="button"
                      className="tw-btn tw-btn--ghost tw-btn--sm tw-db__more"
                      aria-expanded={showAllReports}
                      onClick={() => setShowAllReports((value) => !value)}
                    >
                      {showAllReports ? 'Show fewer' : `View all ${counts.allReports.length}`}
                      <FeatureIcon name="chevronRight" size={15} className={showAllReports ? 'tw-db__more-up' : 'tw-db__more-down'} />
                    </button>
                  )}
                </>
              ) : (
                <p className="tw-db__note">
                  {haveData
                    ? 'Image analysis, comparison and AI detection reports you save while logged in will appear here.'
                    : unavailableCaption}
                </p>
              )}
            </section>

            {sparse && <TrustInsights />}
          </div>

          <div className="tw-db__col tw-db__col--side">
            {/* C. result breakdown */}
            <ResultBreakdown items={history.items} ready={haveData} unavailableText={unavailableCaption} />

            {/* D. account protection */}
            <AccountProtection user={user} isAuthenticated={isAuthenticated} authStatus={authStatus} authError={authError} />

            {/* quick actions (chosen in Settings) */}
            {quickActions.length > 0 && (
              <section className="tw-panel" aria-labelledby="db-quick">
                <div className="tw-db__section-head">
                  <h2 id="db-quick" className="tw-db__title">
                    Quick actions
                  </h2>
                </div>
                <ul className="tw-quick">
                  {quickActions.map((action) => (
                    <li key={action.key}>
                      {action.to ? (
                        <Link className={`tw-mini tw-accent--${action.accent}`} to={action.to}>
                          <span className="tw-mini__icon" aria-hidden="true">
                            <FeatureIcon name={action.icon} size={18} />
                          </span>
                          <span className="tw-mini__text">
                            <span className="tw-mini__title">{action.title}</span>
                            <span className="tw-mini__desc">{action.desc}</span>
                          </span>
                          <FeatureIcon name="chevronRight" size={16} className="tw-mini__go" />
                        </Link>
                      ) : (
                        <a className={`tw-mini tw-accent--${action.accent}`} href={action.href} onClick={handleViewHistory}>
                          <span className="tw-mini__icon" aria-hidden="true">
                            <FeatureIcon name={action.icon} size={18} />
                          </span>
                          <span className="tw-mini__text">
                            <span className="tw-mini__title">{action.title}</span>
                            <span className="tw-mini__desc">{action.desc}</span>
                          </span>
                          <FeatureIcon name="chevronRight" size={16} className="tw-mini__go" />
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {/* G. Weave AI insights */}
            <WeaveInsights />

            {/* E. digital trust insights */}
            {!sparse && <TrustInsights />}
          </div>
        </div>

        {/* every tool */}
        <section className="tw-panel" aria-labelledby="db-tools">
          <div className="tw-db__section-head">
            <h2 id="db-tools" className="tw-db__title">
              Quick verification tools
            </h2>
            <Link className="tw-db__note" to="/verify">
              Open the Verification Hub →
            </Link>
          </div>
          {CATEGORIES.map((category) => (
            <div key={category.key} className={`tw-accent--${category.accent}`} style={{ marginTop: '0.9rem' }}>
              <p className="tw-eyebrow">
                <FeatureIcon name={category.icon} size={15} />
                {category.title}
              </p>
              <ul className="tw-tools">
                {FEATURES.filter((feature) => feature.category === category.key).map((feature) => (
                  <li key={feature.key}>
                    <Link className="tw-tool" to={feature.path}>
                      <span className="tw-tool__icon" aria-hidden="true">
                        <FeatureIcon name={feature.icon} size={18} />
                      </span>
                      {feature.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>

        <p className="tw-db__foot">
          Statistics are counted from your most recent saved records (up to 50 of each kind). Model predictions are
          estimates, not proof.
        </p>
      </main>
    </AppFrame>
  );
}
