import { useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTheme } from '../theme/theme';
import { useSavedHistory } from '../hooks/useSavedHistory';
import { Icon } from '../components/Icon';
import { formatBytes, formatSavedDate } from '../utils/formatters';
import { buildProvenanceReport } from '../utils/provenanceReport';
import './Verify.css'; // shared page shell, tokens and buttons
import './Provenance.css';
import AppTopbar from '../features/AppTopbar.jsx';
import FeatureIntro from '../features/FeatureIntro.jsx';
import RelatedTools from '../features/RelatedTools.jsx';
import './Verify.css';
import '../features/features.css';


// Digital Provenance dashboard (/provenance).
//
// It is a read-only view of the user's saved fingerprint records and the evidence the server has stored about them.
// Everything shown comes from the history API (useSavedHistory). Nothing here signs, uploads or verifies a file, and
// nothing is scored or estimated.
//
// Timeline sources, and why only these:
//   - fingerprint creation: the record itself.
//   - comparison reports whose record_id is this record: these are stored verification events.
//   - image analysis reports for a file with the same SHA-256: stored reports about identical content.
//   - digital signature: the server has no read-only endpoint for it, so the page says so instead of guessing.

const CATEGORIES = [
  { id: 'all', label: 'All files' },
  { id: 'image', label: 'Images' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'document', label: 'PDF' },
  { id: 'other', label: 'Other' },
];

const SORTS = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'name', label: 'File name A-Z' },
];

const COMPARISON_LABELS = {
  MATCH: 'Match: the compared file had the same SHA-256 as this record.',
  MISMATCH: 'Mismatch: the compared file had a different SHA-256 from this record.',
};

function categoryOf(contentType) {
  const type = String(contentType || '').toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('audio/')) return 'audio';
  if (type === 'application/pdf') return 'document';
  return 'other';
}

const timeOf = (iso) => {
  const value = new Date(iso).getTime();
  return Number.isNaN(value) ? 0 : value;
};

const when = (iso) => (iso ? formatSavedDate(iso) : 'Time not recorded');

async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fall through to the legacy method */
    }
  }
  try {
    const field = document.createElement('textarea');
    field.value = text;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(field);
    return ok;
  } catch {
    return false;
  }
}

// Builds the chronological timeline for one record from the history items. Returns oldest-first entries.

function buildEvents(record, items, comparisonsAvailable, imageReportsAvailable) {
  const isFingerprint = record.kind === 'fingerprint';
  const isComparison = record.kind === 'comparison';
  const isImageReport = record.kind === 'image_report';

  let title = 'Verification record saved';
  let detail = `TrustWeave saved a verification record for "${record.filename}".`;
  let eventKind = 'info';

  if (isFingerprint) {
    title = 'Fingerprint created';
    detail =
      `TrustWeave saved the SHA-256 fingerprint of "${record.filename}" to your account.` +
      (record.analysis_status ? ` Analysis status: ${record.analysis_status}.` : '');
    eventKind = 'created';
  } else if (isComparison) {
    title = 'File comparison saved';
    detail = `Comparison result: ${record.result_status || 'Not recorded'}. ` +
      `Compared file: "${record.filename}".`;
    eventKind = record.result_status === 'MATCH' ? 'ok' : 'warn';
  } else if (isImageReport) {
    const reportType = String(record.report_type || 'image_analysis').replace(/_/g, ' ');

    title = `${reportType} report saved`;

    detail = `TrustWeave saved an ${reportType} report for "${record.filename}".`;

    if (record.report_type === 'ai_image_detection') {
      const prediction = record.details?.label || record.details?.prediction;
      if (prediction) {
        detail += ` Model prediction: ${prediction}.`;
      }
    }
  }

  const events = [
    {
      key: `created-${record.id}`,
      kind: eventKind,
      at: record.created_at,
      title,
      detail,
    },
  ];

  for (const item of items) {
    if (isFingerprint && item.kind === 'comparison' && item.record_id === record.id) {
      events.push({
        key: `comparison-${item.id}`,
        kind: item.result_status === 'MATCH' ? 'ok' : 'warn',
        at: item.created_at,
        title: `File compared with this record: ${item.result_status || 'result not recorded'}`,
        detail:
          `${COMPARISON_LABELS[item.result_status] || 'The saved result was not recognised.'} ` +
          `Compared file: "${item.filename}".`,
      });
    } else if (
      item.kind === 'image_report' &&
      record.sha256 &&
      item.sha256 === record.sha256 &&
      item.id !== record.id
    ) {
      events.push({
        key: `image-${item.id}`,
        kind: 'info',
        at: item.created_at,
        title: 'Related image analysis report saved',
        detail: `A saved ${String(item.report_type || 'image').replace(/_/g, ' ')} report exists for a file with this same SHA-256.`,
      });
    }
  }

  events.sort((a, b) => timeOf(a.at) - timeOf(b.at) || a.key.localeCompare(b.key));

  return {
    events,
    notes: [
      !comparisonsAvailable && 'Saved comparison results could not be read from the server, so verification events may be missing.',
      !imageReportsAvailable && 'Saved image reports could not be read from the server, so some reports may be missing.',
    ].filter(Boolean),
  };
}


function Header() {
  return (
    <>
      <AppTopbar current="verify" />
      <FeatureIntro featureKey="provenance" />
    </>
  );
}

function CopyButton({ id, label, copied, onCopy, text }) {
  const done = copied === id;
  return (
    <button type="button" className="verify__btn verify__btn--small" onClick={() => onCopy(id, text)} aria-label={`Copy ${label}`}>
      <Icon name={done ? 'check' : 'copy'} size={15} />
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

function Fact({ id, label, value, copied, onCopy, mono = false, copyable = false }) {
  return (
    <div className="pv__fact">
      <dt>{label}</dt>
      <dd>
        {mono ? <code className="pv__mono">{value}</code> : value}
        {copyable && <CopyButton id={id} label={label} copied={copied} onCopy={onCopy} text={value} />}
      </dd>
    </div>
  );
}

function Timeline({ events, notes }) {
  return (
    <>
      <ol className="pv__timeline" aria-label="Provenance timeline, oldest first">
        {events.map((event) => (
          <li key={event.key} className={`pv__event pv__event--${event.kind}`}>
            <span className="pv__dot" aria-hidden="true">
  {event.kind === 'created' ? (
    <Icon name="fingerprint" size={18} />
  ) : event.kind === 'ok' || event.kind === 'warn' ? (
    <Icon name="git-compare" size={15} />
  ) : (
    <Icon name="scan-search" size={15} />
  )}
</span>
            <p className="pv__event-title">{event.title}</p>
            <p className="pv__event-time">{when(event.at)}</p>
            <p className="pv__event-text">{event.detail}</p>
          </li>
        ))}
        <li className="pv__event pv__event--missing">
          <span className="pv__dot" aria-hidden="true" />
          <p className="pv__event-title">Digital signature</p>
          <p className="pv__event-text">
            Not shown here. The server has no read-only way to look up a record&apos;s signature, so this page cannot
            tell you whether the record is signed. Nothing is assumed either way.
          </p>
        </li>
      </ol>
      {notes.map((note) => (
        <p key={note} className="verify__message verify__message--warn" role="status">{note}</p>
      ))}
    </>
  );
}

function RecordDetail({ record, items, history, copied, onCopy }) {
  const [pdfError, setPdfError] = useState('');
  const { events, notes } = useMemo(
    () => buildEvents(record, items, history.comparisonsAvailable, history.imageReportsAvailable),
    [record, items, history.comparisonsAvailable, history.imageReportsAvailable],
  );

  function downloadReport() {
    setPdfError('');
    try {
      const blob = buildProvenanceReport({
        record,
        events: events.map((event) => ({ title: event.title, when: when(event.at), detail: event.detail })),
        generatedAt: new Date().toLocaleString(),
        formatDate: formatSavedDate,
        formatSize: formatBytes,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `trustweave-provenance-${record.id.slice(0, 8)}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setPdfError('The report could not be created in this browser. Please try again.');
    }
  }

  return (
    <section className="verify__panel pv__detail" aria-labelledby="pv-detail-title">
      <div className="verify__panel-head">
        <h2 className="verify__panel-title pv__name" id="pv-detail-title">{record.filename}</h2>
        <button
  type="button"
  className="verify__btn verify__btn--small"
  onClick={() =>
    onCopy(
      'all-details',
      [
        `File Name: ${record.filename}`,
        `Record ID: ${record.id}`,
        `SHA-256: ${record.sha256 || 'Not available'}`,
        `File Type: ${record.content_type || 'Not recorded'}`,
        `File Size: ${Number.isFinite(record.file_size_bytes) ? formatBytes(record.file_size_bytes) : 'Not recorded'}`,
        `Record Saved: ${when(record.created_at)}`,
      ].join('\n')
    )
  }
>
  <Icon name={copied === 'all-details' ? 'check' : 'copy'} size={15} />
  {copied === 'all-details' ? 'Copied' : 'Copy Record Details'}
</button>
        <button type="button" className="verify__btn verify__btn--primary" onClick={downloadReport}>
          <Icon name="file" size={16} />
          Download Provenance Report (PDF)
        </button>
      </div>
      {pdfError && <p className="verify__message verify__message--error" role="alert">{pdfError}</p>}

      <dl className="pv__facts">
        <Fact id="id" label="Record ID" value={record.id} mono copyable copied={copied} onCopy={onCopy} />
        <Fact id="hash" label="SHA-256" value={record.sha256 || 'Not available'} mono copyable={Boolean(record.sha256)} copied={copied} onCopy={onCopy} />
        <Fact id="type" label="File type" value={record.content_type || 'Not recorded'} />
        <Fact id="size" label="File size" value={Number.isFinite(record.file_size_bytes) ? formatBytes(record.file_size_bytes) : 'Not recorded'} />
        <Fact
  id="created"
  label="Record saved"
  value={when(record.created_at)}
/>
      </dl>

      <h3 className="pv__subhead">Timeline</h3>
      <Timeline events={events} notes={notes} />
    </section>
  );
}

function Explainer() {
  return (
    <section className="verify__panel" aria-labelledby="pv-explain-title">
      <h2 className="verify__panel-title" id="pv-explain-title">What provenance evidence means</h2>
      <div className="pv__explain">
        <div>
          <h3 className="pv__subhead">It can show</h3>
          <ul>
            <li>TrustWeave saved a verification record for the file at the recorded time. A separate saved fingerprint record confirms when its SHA-256 was registered.</li>
            <li>Matching SHA-256 hashes provide strong evidence that two files have identical content.</li>
            <li>Which comparisons and reports TrustWeave has saved for the record.</li>
          </ul>
        </div>
        <div>
          <h3 className="pv__subhead">It cannot show</h3>
          <ul>
            <li>Who created the file, or that it was genuine before it was fingerprinted.</li>
            <li>That the content of the file is true or has not been edited elsewhere.</li>
            <li>Anything about a file with a different SHA-256, which is simply a different file.</li>
          </ul>
        </div>
      </div>
      <p className="pv__muted">There is no score or percentage here. This is a record of history, not a verdict on authenticity.</p>
    </section>
  );
}

export default function Provenance() {
  const { theme } = useTheme();
  const { recordId } = useParams(); // optional: /provenance/<id> opens that record in the list
  const [history, refresh] = useSavedHistory();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [sort, setSort] = useState('newest');
  const [selectedId, setSelectedId] = useState(recordId || '');
  const [copied, setCopied] = useState('');
  const copyTimer = useRef(null);
  const detailRef = useRef(null);

  const records = useMemo(() => history.items, [history.items]);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = records.filter((record) => {
      if (category !== 'all' && categoryOf(record.content_type) !== category) return false;
      if (!needle) return true;
      return [record.filename, record.id, record.sha256].some((field) => String(field || '').toLowerCase().includes(needle));
    });
    list.sort((a, b) => {
      if (sort === 'name') return String(a.filename).localeCompare(String(b.filename), undefined, { sensitivity: 'base' });
      const diff = timeOf(a.created_at) - timeOf(b.created_at);
      return sort === 'oldest' ? diff : -diff;
    });
    return list;
  }, [records, query, category, sort]);

  // The chosen record if it is in the list, otherwise the first one shown.
  const selected = visible.find((record) => record.id === selectedId) || visible[0] || null;

  async function onCopy(id, text) {
    const ok = await copyText(text);
    window.clearTimeout(copyTimer.current);
    setCopied(ok ? id : 'failed');
    copyTimer.current = window.setTimeout(() => setCopied(''), 2000);
  }

  function choose(id) {
    setSelectedId(id);
    // On a narrow screen the details are below the list, so bring them into view.
    window.requestAnimationFrame(() => {
      try {
        detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch {
        /* scrolling is only a convenience */
      }
    });
  }

  const filtering = query.trim() !== '' || category !== 'all';
  const showList = history.status === 'ready' || history.status === 'empty';

  return (
    <div className="verify tw-page tw-page--feature" data-theme={theme}>
      <div className="verify__shell">
        <Header />

        {history.status === 'loading' && (
          <p className="verify__message verify__message--info" role="status">Loading your saved records…</p>
        )}

        {history.status === 'loggedout' && (
          <div className="verify__message verify__message--info" role="status">
            <p className="pv__state-title">Log in to see your provenance records</p>
            <p>Saved fingerprints are private to your account.</p>
            <Link className="verify__btn verify__btn--primary" to="/login">Log in</Link>
          </div>
        )}

        {history.status === 'error' && (
          <div className="verify__message verify__message--error" role="alert">
            <p className="pv__state-title">Your records could not be loaded</p>
            <p>The TrustWeave server did not return your saved history. Check that the backend is running.</p>
            <button type="button" className="verify__btn" onClick={refresh}>Try again</button>
          </div>
        )}

        {showList && records.length === 0 && (
          <div className="verify__message verify__message--info" role="status">
            <p className="pv__state-title">No saved records yet</p>
            <p>
              On the Verify page, choose a file and select Generate &amp; Save Fingerprint while logged in. Its record
              will appear here.
            </p>
            <Link className="verify__btn verify__btn--primary" to="/verify">Go to Verify</Link>
          </div>
        )}

        {records.length > 0 && (
          <>
            <section className="verify__panel" aria-labelledby="pv-records-title">
              <div className="verify__panel-head">
                <h2 className="verify__panel-title" id="pv-records-title">Saved records</h2>
                <span className="verify__chip">
                  {visible.length === records.length ? `${records.length} records` : `${visible.length} of ${records.length}`}
                </span>
              </div>

              <div className="pv__controls">
                <label className="pv__field pv__field--search">
                  <span className="verify__label">Search</span>
                  <input
                    type="search"
                    className="pv__input"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="File name, record ID or SHA-256"
                    autoComplete="off"
                  />
                </label>
                <label className="pv__field">
                  <span className="verify__label">File type</span>
                  <select className="pv__input" value={category} onChange={(event) => setCategory(event.target.value)}>
                    {CATEGORIES.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                </label>
                <label className="pv__field">
                  <span className="verify__label">Sort by</span>
                  <select className="pv__input" value={sort} onChange={(event) => setSort(event.target.value)}>
                    {SORTS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                  </select>
                </label>
              </div>

              {visible.length === 0 ? (
                <div className="pv__nomatch" role="status">
                  <p>No records match{filtering ? ' your search or filter' : ''}.</p>
                  <button type="button" className="verify__btn verify__btn--small" onClick={() => { setQuery(''); setCategory('all'); }}>
                    Clear search and filter
                  </button>
                </div>
              ) : (
                <ul className="pv__list">
                  {visible.map((record) => {
                    const active = selected && selected.id === record.id;
                    return (
                      <li key={record.id}>
                        <button
                          type="button"
                          className={`pv__card${active ? ' is-active' : ''}`}
                          onClick={() => choose(record.id)}
                          aria-pressed={active}
                        >
                          <span className="pv__card-name">{record.filename}</span>
                          <span className="pv__card-meta">
                            {[
                              record.content_type || 'Type not recorded',
                              Number.isFinite(record.file_size_bytes) ? formatBytes(record.file_size_bytes) : null,
                              record.created_at ? formatSavedDate(record.created_at) : null,
                            ].filter(Boolean).join(' · ')}
                          </span>
                          <span className="pv__card-id">ID {record.id}</span>
                          <span className="pv__card-id">SHA-256 {record.sha256 ? `${record.sha256.slice(0, 16)}…` : 'not available'}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="verify__copy-status" role="status" aria-live="polite">
                {copied === 'failed' ? 'Could not copy. Select the text and copy it manually.' : ''}
              </p>
              {records.length >= 50 && (
                <p className="pv__muted">Only your most recent saved items are loaded, so older records may not be listed.</p>
              )}
            </section>

            <div ref={detailRef} className="pv__anchor">
              {selected && (
                <RecordDetail key={selected.id} record={selected} items={history.items} history={history} copied={copied} onCopy={onCopy} />
              )}
            </div>
          </>
        )}

        <Explainer />

        <RelatedTools featureKey="provenance" />
      </div>
    </div>
  );
}
