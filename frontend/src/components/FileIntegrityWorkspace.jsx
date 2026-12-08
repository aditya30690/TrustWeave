import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ALLOWED_MIME_TYPES, ApiError, MAX_FILE_BYTES, analyzeFile, compareFile, isValidRecordId } from '../api/verification';
import { Icon } from './Icon';

// The fingerprint ("create") and compare workspace that used to be two tabs on the Verify page. The behaviour is
// unchanged: the same validation, upload progress, cancel, copy buttons, results and history messages. Each mode now
// has its own page (/verify/fingerprint and /verify/compare).
//
//   mode             'create' | 'compare'
//   initialRecordId  optional record ID to compare against (from /verify/compare?record=<id>)

/* ---------- configuration ---------- */

const MAX_FILE_LABEL = '50 MB';
const SUPPORTED_LABEL = 'JPEG, PNG, WebP, GIF, MP4, WebM, MP3, WAV, OGG or PDF';
const ACCEPT_ATTRIBUTE = ALLOWED_MIME_TYPES.join(',');

// What each step of a request really is. The browser can only measure the first one.
const STAGE_LABELS = {
  create: ['Uploading file', 'Server is fingerprinting and saving'],
  compare: ['Uploading file', 'Server is comparing with the saved record'],
};

/* ---------- helpers ---------- */

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Returns an error message, or null when the file can be sent. Mirrors the server's rules.
function validateFile(file) {
  if (file.size === 0) return 'This file is empty (0 bytes). Choose a file that has content.';
  if (file.size > MAX_FILE_BYTES) {
    return `This file is too large (${formatSize(file.size)}). The limit is ${MAX_FILE_LABEL}.`;
  }
  if (!file.type) {
    return `Your browser did not report this file's type, so it cannot be uploaded. Supported types: ${SUPPORTED_LABEL}.`;
  }
  if (!ALLOWED_MIME_TYPES.includes(file.type.toLowerCase())) {
    return `This file type (${file.type}) is not supported. Supported types: ${SUPPORTED_LABEL}.`;
  }
  return null;
}

// Splits the hex string into 8-character groups for display only. The groups are
// separate elements with no spaces between them, so selecting or copying the text
// still gives the exact 64-character hash.
function hashGroups(hex) {
  return hex.match(/.{1,8}/g) || [];
}

function formatTimestamp(iso) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? String(iso) : date.toLocaleString();
}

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

/* ---------- small components ---------- */

function CopyButton({ label, done, onClick }) {
  return (
    <button type="button" className="verify__btn verify__btn--small" onClick={onClick}>
      <Icon name={done ? 'check' : 'copy'} size={15} />
      {done ? 'Copied' : label}
    </button>
  );
}

// `other` is a second hash to compare against. Groups that differ are marked, so a
// mismatch can be seen at a glance (the marking is an underline, not colour alone).
function HashDisplay({ hash, other, testId }) {
  const groups = hashGroups(hash);
  const otherGroups = other ? hashGroups(other) : null;
  return (
    <code className="verify__hash" data-testid={testId}>
      {groups.map((group, index) => (
        <span
          key={index}
          className={`verify__hash-group${otherGroups && otherGroups[index] !== group ? ' is-diff' : ''}`}
        >
          {group}
        </span>
      ))}
    </code>
  );
}

/* ---------- workspace ---------- */

export default function FileIntegrityWorkspace({ mode, initialRecordId = '' }) {
  const navigate = useNavigate();
  const recordFieldId = useId();

  const [file, setFile] = useState(null);
  const [status, setStatus] = useState('idle'); // idle | uploading | processing | complete | error
  const [percent, setPercent] = useState(0);
  const [result, setResult] = useState(null); // { mode, data, fileName } straight from the server
  const [recordId, setRecordId] = useState(initialRecordId);
  const [recordIdError, setRecordIdError] = useState('');
  const [selectError, setSelectError] = useState('');
  const [notice, setNotice] = useState('');
  const [requestError, setRequestError] = useState('');
  const [copied, setCopied] = useState(''); // '' | name of the copied item | 'failed'
  const [dragActive, setDragActive] = useState(false);

  const inputRef = useRef(null);
  const runId = useRef(0); // lets a reset, cancel or new file ignore a request that is still in progress
  const abortRef = useRef(null);
  const dragDepth = useRef(0);
  const copyTimer = useRef(0);

  const busy = status === 'uploading' || status === 'processing';

  useEffect(
    () => () => {
      window.clearTimeout(copyTimer.current);
      runId.current += 1;
      if (abortRef.current) abortRef.current.abort();
    },
    [],
  );

  // Stops any request in progress and forgets its results.
  const clearResults = useCallback(() => {
    runId.current += 1;
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setStatus('idle');
    setPercent(0);
    setResult(null);
    setRequestError('');
    setCopied('');
  }, []);

  const selectFile = useCallback(
    (files) => {
      if (busy || !files || files.length === 0) return;

      const candidate = files[0];
      const problem = validateFile(candidate);
      if (problem) {
        setSelectError(problem); // keep any file that is already loaded
        setNotice('');
        return;
      }

      clearResults();
      setSelectError('');
      setNotice(files.length > 1 ? `Only one file is used at a time. Using "${candidate.name}".` : '');
      setFile(candidate);
    },
    [busy, clearResults],
  );

  const handleInputChange = (event) => {
    selectFile(event.target.files);
    event.target.value = ''; // allow choosing the same file again after a reset
  };

  const handleDragEnter = (event) => {
    event.preventDefault();
    if (busy) return;
    dragDepth.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
  };

  const handleDragLeave = (event) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };

  const handleDrop = (event) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    selectFile(event.dataTransfer && event.dataTransfer.files);
  };

  const handleRecordIdChange = (event) => {
    setRecordId(event.target.value);
    setRecordIdError('');
  };

  const handleSubmit = async () => {
    if (!file || busy) return;

    const problem = validateFile(file);
    if (problem) {
      setSelectError(problem);
      return;
    }
    if (mode === 'compare' && !isValidRecordId(recordId)) {
      setRecordIdError(
        'Enter the record ID shown after a fingerprint was saved (letters, numbers and hyphens only).',
      );
      return;
    }

    clearResults();
    const thisRun = runId.current;
    const controller = new AbortController();
    abortRef.current = controller;
    const submittedMode = mode;

    setSelectError('');
    setNotice('');
    setRecordIdError('');
    setPercent(0);
    setStatus('uploading');

    // Values come from the browser's own upload events, never estimated.
    const onProgress = ({ phase, percent: sent }) => {
      if (runId.current !== thisRun) return;
      setPercent(sent);
      if (phase === 'processing') setStatus('processing');
    };
    const options = { signal: controller.signal, onProgress };

    try {
      const data =
        submittedMode === 'create' ? await analyzeFile(file, options) : await compareFile(recordId, file, options);
      if (runId.current !== thisRun) return; // cancelled, cleared or replaced meanwhile

      setResult({ mode: submittedMode, data, fileName: file.name });
      setStatus('complete');
    } catch (error) {
      if (runId.current !== thisRun) return;
      if (error instanceof ApiError && error.kind === 'aborted') {
        setStatus('idle');
        return;
      }
      setRequestError(error instanceof ApiError ? error.message : 'Something went wrong. Please try again.');
      setStatus('error');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const handleCancel = () => {
    const wasProcessing = status === 'processing';
    clearResults();
    setNotice(
      wasProcessing
        ? mode === 'create'
          ? 'Request cancelled after the upload finished. The server may already have saved a record.'
          : 'Request cancelled after the upload finished.'
        : 'Upload cancelled before it finished.',
    );
  };

  const handleReset = () => {
    clearResults();
    setFile(null);
    setSelectError('');
    setNotice('');
    setRecordId('');
    setRecordIdError('');
    setDragActive(false);
    dragDepth.current = 0;
    if (inputRef.current) inputRef.current.value = '';
  };

  const handleCopy = async (name, text) => {
    if (!text) return;
    const ok = await copyText(text);
    setCopied(ok ? name : 'failed');
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(''), 2500);
  };

  // Opens the Compare page with this record filled in. The fingerprint result stays in this page's history entry.
  const handleCompareWithRecord = (id) => {
    if (busy) return;
    navigate(`/verify/compare?record=${encodeURIComponent(id)}`);
  };

  const create = result && result.mode === 'create' ? result.data : null;
  const compare = result && result.mode === 'compare' ? result.data : null;
  const isMatch = Boolean(compare && compare.status === 'MATCH');
  const createHash = create ? create.sha256.trim() : '';

  let pillLabel = 'Waiting for a file';
  let pillClass = 'idle';

  if (status === 'uploading') {
    pillLabel = `Uploading ${percent}%`;
    pillClass = 'analyzing';
  } else if (status === 'processing') {
    pillLabel = 'Processing';
    pillClass = 'analyzing';
  } else if (status === 'complete') {
    if (create) {
      pillLabel = 'Fingerprint saved';
      pillClass = 'complete';
    } else {
      pillLabel = isMatch ? 'Match' : 'Mismatch';
      pillClass = isMatch ? 'complete' : 'mismatch';
    }
  } else if (status === 'error') {
    pillLabel = 'Request failed';
    pillClass = 'error';
  }

  const stageLabels = STAGE_LABELS[mode] || STAGE_LABELS.create;
  const stageIndex = status === 'processing' ? 1 : 0;

  const announcement =
    status === 'uploading'
      ? 'Uploading file.'
      : status === 'processing'
        ? 'Upload complete. Waiting for the server.'
        : status === 'complete'
          ? create
            ? 'Fingerprint saved.'
            : isMatch
              ? 'Result: match.'
              : 'Result: mismatch.'
          : status === 'error'
            ? requestError
            : '';

  const primaryLabel = mode === 'create' ? 'Generate & Save Fingerprint' : 'Compare File';
  const submitDisabled = !file || busy || (mode === 'compare' && !recordId.trim());
  const resetDisabled = !file && status === 'idle' && !selectError && !recordId && !notice;

  const createSizeLabel = create && typeof create.file_size_bytes === 'number' ? formatSize(create.file_size_bytes) : '—';
  const compareSizeLabel =
    compare && typeof compare.uploaded_file_size_bytes === 'number' ? formatSize(compare.uploaded_file_size_bytes) : '—';

  const implemented = [
    {
      key: 'hash',
      label: 'SHA-256 fingerprint',
      detail: "Computed by the server from the uploaded file's bytes.",
      state: create ? 'Computed' : 'Ready',
    },
    {
      key: 'record',
      label: 'Saved metadata record',
      detail: "Filename, type, size, SHA-256 and timestamp are stored. The file's contents are not.",
      state: create ? 'Saved' : 'Ready',
    },
    {
      key: 'compare',
      label: 'Integrity comparison',
      detail: "Compares an uploaded file's SHA-256 with a saved record.",
      state: compare ? (isMatch ? 'Match' : 'Mismatch') : 'Ready',
    },
  ];

  return (
    <>
      <p className="verify__sr" role="status" aria-live="polite">
        {announcement}
      </p>

      <div className="verify__grid">
        {/* ---------- evidence ---------- */}
        <section className="verify__panel" aria-labelledby={`${recordFieldId}-evidence`}>
          <div className="verify__panel-head">
            <h2 id={`${recordFieldId}-evidence`} className="verify__panel-title">
              {mode === 'create' ? 'File to fingerprint' : 'File to check'}
            </h2>
            <span className="verify__chip">Max {MAX_FILE_LABEL}</span>
          </div>

          {mode === 'compare' && (
            <div className="verify__field">
              <label className="verify__label" htmlFor={recordFieldId}>
                Saved record ID
              </label>
              <input
                id={recordFieldId}
                className="verify__input"
                type="text"
                value={recordId}
                onChange={handleRecordIdChange}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') handleSubmit();
                }}
                disabled={busy}
                maxLength={64}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                placeholder="Paste the ID of a saved fingerprint"
                aria-invalid={Boolean(recordIdError)}
                aria-describedby={`${recordFieldId}-hint`}
              />
              <p id={`${recordFieldId}-hint`} className="verify__hint">
                The ID is shown after a fingerprint is saved, and in your{' '}
                <Link to="/verify/provenance">saved records</Link>. Letters, numbers and hyphens only.
              </p>
              {recordIdError && (
                <p className="verify__message verify__message--error" role="alert">
                  {recordIdError}
                </p>
              )}
            </div>
          )}

          <div
            className={`verify__drop${dragActive ? ' is-active' : ''}${busy ? ' is-disabled' : ''}`}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <span className="verify__drop-icon">
              <Icon name="upload" size={22} />
            </span>
            <p className="verify__drop-title">{dragActive ? 'Release to select this file' : 'Drag and drop a file here'}</p>
            <p className="verify__drop-sub">
              {SUPPORTED_LABEL}, up to {MAX_FILE_LABEL}
            </p>
            <button
              type="button"
              className="verify__btn verify__btn--ghost"
              onClick={() => inputRef.current && inputRef.current.click()}
              disabled={busy}
            >
              Choose File
            </button>
            <input
              ref={inputRef}
              className="verify__file-input"
              type="file"
              accept={ACCEPT_ATTRIBUTE}
              onChange={handleInputChange}
              tabIndex={-1}
              aria-hidden="true"
            />
          </div>

          {selectError && (
            <p className="verify__message verify__message--error" role="alert">
              {selectError}
            </p>
          )}
          {notice && !selectError && <p className="verify__message verify__message--info">{notice}</p>}

          <div className="verify__file" aria-live="polite">
            <p className="verify__label">Selected file</p>
            {file ? (
              <div className="verify__file-card">
                <span className="verify__file-icon">
                  <Icon name="file" size={20} />
                </span>
                <dl className="verify__facts">
                  <div className="verify__fact verify__fact--wide">
                    <dt>Filename</dt>
                    <dd className="verify__name">{file.name}</dd>
                  </div>
                  <div className="verify__fact">
                    <dt>Size</dt>
                    <dd>{formatSize(file.size)}</dd>
                  </div>
                  <div className="verify__fact">
                    <dt>Type</dt>
                    <dd>{file.type || 'Not reported'}</dd>
                  </div>
                </dl>
              </div>
            ) : (
              <p className="verify__empty">No file selected yet.</p>
            )}
          </div>

          <div className="verify__actions">
            <button type="button" className="verify__btn verify__btn--primary" onClick={handleSubmit} disabled={submitDisabled}>
              {busy ? (
                <>
                  <span className="verify__spinner" aria-hidden="true" />
                  {status === 'uploading' ? `Uploading ${percent}%` : 'Processing'}&hellip;
                </>
              ) : (
                primaryLabel
              )}
            </button>
            <button type="button" className="verify__btn verify__btn--ghost" onClick={handleReset} disabled={resetDisabled}>
              <Icon name="reset" size={16} />
              Clear
            </button>
          </div>

          <p className="verify__privacy">
            <Icon name="shield" size={16} />
            <span>
              {mode === 'create'
                ? "The file is uploaded to the TrustWeave server to be fingerprinted. Its name, type, size, SHA-256 and timestamp are saved; its contents are not."
                : 'The file is uploaded to the TrustWeave server so it can be hashed and compared. When you are logged in, the report (names, SHA-256 hashes and result, not the file) is saved to your history; otherwise nothing is saved.'}
            </span>
          </p>
        </section>

        {/* ---------- report ---------- */}
        <section className="verify__panel" aria-labelledby={`${recordFieldId}-report`} aria-busy={busy}>
          <div className="verify__panel-head">
            <h2 id={`${recordFieldId}-report`} className="verify__panel-title">
              Verification report
            </h2>
            <span className={`verify__pill verify__pill--${pillClass}`}>{pillLabel}</span>
          </div>

          {status === 'idle' && (
            <p className="verify__placeholder">
              {mode === 'create' ? (
                <>
                  Choose a file and select <strong>Generate &amp; Save Fingerprint</strong>. The server&rsquo;s SHA-256
                  fingerprint and saved record ID will appear here.
                </>
              ) : (
                <>
                  Choose a file, enter a saved record ID and select <strong>Compare File</strong>. The result will show
                  MATCH or MISMATCH here.
                </>
              )}
            </p>
          )}

          {busy && (
            <div className="verify__progress">
              <div
                className={`verify__bar${status === 'uploading' ? ' verify__bar--fixed' : ''}`}
                style={{ '--p': `${percent}%` }}
                {...(status === 'uploading'
                  ? { role: 'progressbar', 'aria-label': 'Upload progress', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }
                  : { 'aria-hidden': 'true' })}
              >
                <i />
              </div>
              <p className="verify__percent">
                {status === 'uploading' ? `${percent}% uploaded` : 'Upload complete. Waiting for the server…'}
              </p>
              <ol className="verify__stages">
                {stageLabels.map((label, index) => {
                  const state = index < stageIndex ? 'done' : index === stageIndex ? 'active' : 'todo';
                  return (
                    <li key={label} className={`verify__stage verify__stage--${state}`}>
                      <span className="verify__stage-dot" aria-hidden="true">
                        {state === 'done' ? <Icon name="check" size={12} /> : null}
                      </span>
                      <span>{label}</span>
                      <span className="verify__sr">{state === 'done' ? ' (done)' : state === 'active' ? ' (in progress)' : ''}</span>
                    </li>
                  );
                })}
              </ol>
              <button type="button" className="verify__btn verify__btn--small verify__cancel" onClick={handleCancel}>
                Cancel
              </button>
            </div>
          )}

          {status === 'error' && (
            <div className="verify__message verify__message--error" role="alert">
              <strong>Request failed.</strong> {requestError}
            </div>
          )}

          {status === 'complete' && create && (
            <div className="verify__result">
              <p className="verify__message verify__message--info" role="status">
                {create.saved_to_history ? (
                  <>
                    Fingerprint saved to your account history.{' '}
                    <Link to="/dashboard#recent-verifications">View history</Link>
                  </>
                ) : (
                  <>
                    Fingerprint created and saved, but not linked to an account because you are not logged in, so it
                    will not appear in any history. <Link to="/login">Log in</Link> to keep a history.
                  </>
                )}
              </p>
              <div className="verify__result-head">
                <p className="verify__label">Saved record ID</p>
                <CopyButton label="Copy ID" done={copied === 'id'} onClick={() => handleCopy('id', create.id)} />
              </div>
              <code className="verify__recordid" data-testid="record-id">
                {create.id}
              </code>

              <div className="verify__result-head verify__result-head--spaced">
                <p className="verify__label">SHA-256 fingerprint (computed by the server)</p>
                <CopyButton label="Copy Hash" done={copied === 'hash'} onClick={() => handleCopy('hash', createHash)} />
              </div>
              <HashDisplay hash={createHash} testId="hash" />
              <ul className="verify__hash-facts" aria-label="Fingerprint details">
                <li>Algorithm: SHA-256</li>
                <li>256 bits</li>
                <li>{createHash.length} hex characters</li>
              </ul>

              <dl className="verify__facts verify__facts--result">
                <div className="verify__fact verify__fact--wide">
                  <dt>Saved filename</dt>
                  <dd className="verify__name">{create.filename}</dd>
                </div>
                <div className="verify__fact">
                  <dt>Type</dt>
                  <dd>{create.content_type || '—'}</dd>
                </div>
                <div className="verify__fact">
                  <dt>Size</dt>
                  <dd>{createSizeLabel}</dd>
                </div>
                <div className="verify__fact">
                  <dt>Saved at</dt>
                  <dd>{formatTimestamp(create.created_at)}</dd>
                </div>
                <div className="verify__fact">
                  <dt>Record status</dt>
                  <dd>{create.analysis_status}</dd>
                </div>
              </dl>

              <p className="verify__copy-status" role="status" aria-live="polite">
                {copied && copied !== 'failed' && 'Copied to clipboard.'}
                {copied === 'failed' && 'Copy failed. Select the text and copy it manually.'}
              </p>

              <div className="verify__result-actions">
                <button
                  type="button"
                  className="verify__btn verify__btn--ghost verify__btn--small"
                  onClick={() => handleCompareWithRecord(create.id)}
                >
                  Compare a file with this record
                </button>
                {create.saved_to_history && (
                  <>
                    <Link
                      className="verify__btn verify__btn--ghost verify__btn--small"
                      to={`/verify/signature/${encodeURIComponent(create.id)}`}
                    >
                      Sign this record
                    </Link>
                    <Link
                      className="verify__btn verify__btn--ghost verify__btn--small"
                      to={`/verify/provenance/${encodeURIComponent(create.id)}`}
                    >
                      View provenance
                    </Link>
                  </>
                )}
              </div>

              <div className="verify__note">
                <Icon name="info" size={18} />
                <p>
                  This fingerprint identifies the exact contents of the file you uploaded: changing even one byte
                  produces a completely different fingerprint. It does <strong>not</strong> show whether the content is
                  genuine, edited, or AI-generated, and it does not show who created it. AI authenticity analysis has
                  not been run.
                </p>
              </div>
            </div>
          )}

          {status === 'complete' && compare && (
            <div className="verify__result">
              <p className="verify__message verify__message--info" role="status">
                {compare.saved_to_history ? (
                  <>
                    Comparison report saved to your account history.{' '}
                    <Link to="/dashboard#recent-verifications">View history</Link>
                  </>
                ) : (
                  <>
                    This comparison was not saved. Reports are saved only when you are logged in and the report can be
                    stored.
                  </>
                )}
              </p>
              <div className={`verify__verdict verify__verdict--${isMatch ? 'match' : 'mismatch'}`} role="status">
                <Icon name={isMatch ? 'check' : 'alert'} size={24} />
                <div>
                  <p className="verify__verdict-title" data-testid="verdict">
                    {compare.status}
                  </p>
                  <p className="verify__verdict-text">
                    {isMatch
                      ? "The uploaded file's SHA-256 is identical to the fingerprint saved in this record."
                      : "The uploaded file's SHA-256 is different from the fingerprint saved in this record."}
                  </p>
                </div>
              </div>

              <div className="verify__result-head">
                <p className="verify__label">Record ID</p>
                <CopyButton label="Copy ID" done={copied === 'id'} onClick={() => handleCopy('id', compare.record_id)} />
              </div>
              <code className="verify__recordid" data-testid="record-id">
                {compare.record_id}
              </code>

              <div className="verify__result-head verify__result-head--spaced">
                <p className="verify__label">Saved fingerprint (from the record)</p>
                <CopyButton
                  label="Copy Hash"
                  done={copied === 'original'}
                  onClick={() => handleCopy('original', compare.original_sha256)}
                />
              </div>
              <HashDisplay hash={compare.original_sha256} other={isMatch ? null : compare.uploaded_sha256} testId="original-hash" />

              <div className="verify__result-head verify__result-head--spaced">
                <p className="verify__label">Uploaded file fingerprint (computed by the server)</p>
                <CopyButton
                  label="Copy Hash"
                  done={copied === 'uploaded'}
                  onClick={() => handleCopy('uploaded', compare.uploaded_sha256)}
                />
              </div>
              <HashDisplay hash={compare.uploaded_sha256} other={isMatch ? null : compare.original_sha256} testId="uploaded-hash" />
              {!isMatch && <p className="verify__hint">Underlined groups are the parts of the hash that differ.</p>}

              <dl className="verify__facts verify__facts--result">
                <div className="verify__fact verify__fact--wide">
                  <dt>Saved filename</dt>
                  <dd className="verify__name">{compare.filename || '—'}</dd>
                </div>
                <div className="verify__fact verify__fact--wide">
                  <dt>Uploaded filename</dt>
                  <dd className="verify__name">{result.fileName}</dd>
                </div>
                <div className="verify__fact">
                  <dt>Uploaded size</dt>
                  <dd>{compareSizeLabel}</dd>
                </div>
              </dl>

              <p className="verify__copy-status" role="status" aria-live="polite">
                {copied && copied !== 'failed' && 'Copied to clipboard.'}
                {copied === 'failed' && 'Copy failed. Select the text and copy it manually.'}
              </p>

              <div className="verify__note">
                <Icon name="info" size={18} />
                <p>
                  {isMatch ? (
                    <>
                      A match means the uploaded bytes are identical to the file that was fingerprinted. It does{' '}
                      <strong>not</strong> prove the file is genuine, unedited before it was fingerprinted, or
                      human-made. Filenames are not part of the comparison.
                    </>
                  ) : (
                    <>
                      A mismatch means the bytes are different, for example because the file was edited, re-saved or
                      re-encoded, or is simply a different file. It does <strong>not</strong> say what changed or why.
                      Filenames are not part of the comparison.
                    </>
                  )}
                </p>
              </div>
            </div>
          )}

          <div className="verify__capabilities">
            <h3 className="verify__sub">What this tool does</h3>
            <ul className="verify__list">
              {implemented.map((item) => (
                <li key={item.key} className="verify__item">
                  <div>
                    <p className="verify__item-title">{item.label}</p>
                    <p className="verify__item-detail">{item.detail}</p>
                  </div>
                  <span className={`verify__badge${item.state === 'Mismatch' ? '' : ' verify__badge--ok'}`}>{item.state}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </div>
    </>
  );
}
