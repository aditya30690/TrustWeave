import { useEffect, useRef, useState } from 'react';
import { drawBrandMarkJsPdf } from '../utils/brandMarkPdf.js';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useTheme } from '../theme/theme';
import { useSavedHistory } from '../hooks/useSavedHistory';
import { Icon } from '../components/Icon';
import { formatBytes, formatSavedDate } from '../utils/formatters';
import { ALLOWED_MIME_TYPES, ApiError, MAX_FILE_BYTES, fetchHistory } from '../api/verification';
import { isRecordUuid, signRecord, verifySignature } from '../api/signatures';
import './Verify.css'; // shared page shell, tokens and buttons
import "./Provenance.css";
import AppTopbar from '../features/AppTopbar.jsx';
import FeatureIntro from '../features/FeatureIntro.jsx';
import RelatedTools from '../features/RelatedTools.jsx';
import './Verify.css';
import '../features/features.css';

// Digital signature page for one saved fingerprint record (/digital-signature/:recordId). Without a record ID (/digital-signature) the
// same page lists the user's saved records to choose from, so the Provenance link never lands on an empty page.
//
// It shows the saved record, lets the logged-in owner sign it, and checks an uploaded file against that signature.
// Every value on this page comes from the TrustWeave server. Nothing is scored or estimated here, and a valid
// signature only means the file is identical to the one that was signed: it does not show who created the file or
// that its content is true.

const SUPPORTED_LABEL = 'JPEG, PNG, WebP, GIF, MP4, WebM, MP3, WAV, OGG or PDF';
const ACCEPT = ALLOWED_MIME_TYPES.join(',');
const MAX_FILE_LABEL = `${MAX_FILE_BYTES / (1024 * 1024)} MB`;

const NOTICE =
  'A valid signature shows that a file is identical to the file TrustWeave signed. It does not show who created the file or whether its content is true.';

// Short headline for each result. The server's own message is shown under it.
const RESULTS = {
  VALID: { label: 'VALID', tone: 'ok', headline: 'This file matches the signed record.' },
  FILE_MODIFIED: { label: 'FILE MODIFIED', tone: 'warn', headline: 'This file is different from the signed record.' },
  INVALID_SIGNATURE: { label: 'INVALID SIGNATURE', tone: 'risk', headline: 'The saved signature could not be validated.' },
  SIGNATURE_UNAVAILABLE: { label: 'SIGNATURE UNAVAILABLE', tone: 'neutral', headline: 'This record has not been signed.' },
};

const REASONS = {
  SIGNATURE_MISMATCH: 'The signature or the signed details were changed.',
  UNTRUSTED_KEY: 'It was signed with a key this server does not currently trust.',
  RECORD_CHANGED_AFTER_SIGNING: 'The saved record was changed after it was signed.',
  UNSUPPORTED_ALGORITHM: 'The saved signature uses a format this server does not support.',
  UNSUPPORTED_PAYLOAD: 'The saved signature uses a format this server does not support.',
};

/* ---------- helpers ---------- */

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

// Splits the hex string into 8-character groups for display only. Groups that differ from `other` are marked.
const hashGroups = (hex) => hex.match(/.{1,8}/g) || [];

function validateFile(file) {
  if (file.size === 0) return 'This file is empty (0 bytes). Choose a file that has content.';
  if (file.size > MAX_FILE_BYTES) return `This file is too large (${formatBytes(file.size)}). The limit is ${MAX_FILE_LABEL}.`;
  if (!file.type) return `Your browser did not report this file's type, so it cannot be uploaded. Supported types: ${SUPPORTED_LABEL}.`;
  if (!ALLOWED_MIME_TYPES.includes(file.type.toLowerCase())) {
    return `This file type (${file.type}) is not supported. Supported types: ${SUPPORTED_LABEL}.`;
  }
  return null;
}

const looksLikeRecord = (value) =>
  Boolean(value && typeof value === 'object' && typeof value.id === 'string' && typeof value.filename === 'string' && typeof value.sha256 === 'string' && value.sha256);

function errorMessage(error) {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}

// The downloadable receipt holds only what the server returned (plus the time this page exported it).
function buildReceipt(record, signature, verification) {
  return {
    receipt_type: 'trustweave.provenance.receipt',
    receipt_version: 1,
    exported_at: new Date().toISOString(), // this browser's clock, not the server's
    notice: NOTICE,
    record: {
      id: record.id,
      filename: record.filename,
      content_type: record.content_type ?? null,
      file_size_bytes: record.file_size_bytes ?? null,
      sha256: record.sha256,
      created_at: record.created_at ?? null,
    },
    signature: {
      algorithm: signature.algorithm,
      key_id: signature.key_id,
      public_key: signature.public_key,
      signed_at: signature.signed_at,
      payload_version: signature.payload_version,
      payload: signature.payload,
      signature: signature.signature,
    },
    how_to_check:
      'Check the Ed25519 signature (base64) over the ASCII bytes of "payload" with "public_key" (base64 of the 32 raw key bytes). ' +
      'The payload contains the record ID, the SHA-256 of the signed file, its name, size, content type and the signing time.',
    last_verification: verification
      ? {
          status: verification.data.status,
          reason: verification.data.reason,
          uploaded_sha256: verification.data.uploaded_sha256,
          signed_sha256: verification.data.signed_sha256 ?? null,
          checked_at: verification.checkedAt, // this browser's clock
        }
      : null,
  };
}

function downloadJson(filename, data) {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}


// jsPDF (about 400 kB) is downloaded only when a report is requested, not with the page.
async function downloadVerificationPdf(record, signature, verification) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF();
  const pageWidth = pdf.internal.pageSize.getWidth();
  const margin = 18;
  const contentWidth = pageWidth - margin * 2;
  let y = 22;

  const addText = (label, value) => {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(10);
    pdf.text(label, margin, y);
    y += 6;

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    const lines = pdf.splitTextToSize(
      String(value ?? "Not available"),
      contentWidth
    );
    pdf.text(lines, margin, y);
    y += lines.length * 5 + 4;
  };

  drawBrandMarkJsPdf(pdf, pageWidth - margin - 14, 10, 14);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(20);
  pdf.text("TrustWeave", margin, y);
  y += 9;

  pdf.setFontSize(15);
  pdf.text("Digital Signature Verification Report", margin, y);
  y += 12;

  const status = verification?.data?.status || "NOT_CHECKED";

  const descriptions = {
    VALID: "The uploaded file matches the signed record.",
    FILE_MODIFIED: "The uploaded file differs from the signed record.",
    INVALID_SIGNATURE: "The saved digital signature is invalid.",
    SIGNATURE_UNAVAILABLE: "No signature is available for this record.",
    NOT_CHECKED: "No file verification has been performed in this session."
  };

  pdf.setFontSize(13);
  pdf.setTextColor(status === "VALID" ? 0 : 180, status === "VALID" ? 120 : 50, 40);
  pdf.text(`Verification Result: ${status.replaceAll("_", " ")}`, margin, y);
  pdf.setTextColor(0, 0, 0);
  y += 12;

  addText("Result Explanation", descriptions[status] || "Verification result unavailable.");
  addText("Original Filename", record.filename);
  addText("Record ID", record.id);
  addText("File Size", formatBytes(record.file_size_bytes));
  addText("Signature Algorithm", signature.algorithm);
  addText("Signed At", signature.signed_at);
  addText("Report Generated At", new Date().toLocaleString());

  if (verification?.data) {
    addText("Verification Time", verification.checkedAt);
    addText("Original SHA-256", verification.data.signed_sha256 || record.sha256);
    addText("Uploaded File SHA-256", verification.data.uploaded_sha256);
    addText("Result Code", verification.data.reason || status);
  } else {
    addText("Original SHA-256", record.sha256);
  }

  if (y > 270) {
    pdf.addPage();
    y = 22;
  }

  pdf.setDrawColor(200);
  pdf.line(margin, y, pageWidth - margin, y);
  y += 9;

  pdf.setFontSize(9);
  pdf.setTextColor(90);
  const noticeLines = pdf.splitTextToSize(
    "Important: A valid signature confirms file integrity against the signed record. It does not prove who created the file or whether the file's contents are true.",
    contentWidth
  );
  pdf.text(noticeLines, margin, y);

  pdf.save(`TrustWeave_Verification_${record.id.slice(0, 8)}.pdf`);
}


/* ---------- small pieces ---------- */

function CopyButton({ id, label, copied, onCopy, text }) {
  const done = copied === id;
  return (
    <button type="button" className="verify__btn verify__btn--small" onClick={() => onCopy(id, text)} aria-label={`Copy ${label}`}>
      <Icon name={done ? 'check' : 'copy'} size={15} />
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

function Detail({ id, label, value, copied, onCopy, mono = true, copyable = true }) {
  return (
    <div className="prov__row">
      <div className="prov__row-head">
        <p className="verify__label">{label}</p>
        {copyable && <CopyButton id={id} label={label} copied={copied} onCopy={onCopy} text={value} />}
      </div>
      {mono ? <code className="prov__value">{value}</code> : <p className="prov__text">{value}</p>}
    </div>
  );
}

function HashDisplay({ hash, other }) {
  const otherGroups = other ? hashGroups(other) : null;
  return (
    <code className="verify__hash">
      {hashGroups(hash).map((group, index) => (
        <span key={index} className={`verify__hash-group${otherGroups && otherGroups[index] !== group ? ' is-diff' : ''}`}>
          {group}
        </span>
      ))}
    </code>
  );
}

function Header() {
  return (
    <>
      <AppTopbar current="verify" />
      <FeatureIntro featureKey="signature" />
    </>
  );
}

function LoginHint() {
  return (
    <>
      {' '}
      <Link to="/login">Log in</Link>
    </>
  );
}

/* ---------- the record, loaded from the server ---------- */

// The record comes from the page that just created it (passed in the navigation), or from the logged-in user's saved
// history when the page is opened directly or reloaded. There is no other source, and nothing is filled in.
function initialRecord(recordId, fromNavigation) {
  if (!isRecordUuid(recordId)) return { status: 'invalid', data: null };
  if (looksLikeRecord(fromNavigation) && fromNavigation.id.toLowerCase() === recordId.toLowerCase()) {
    // saved_to_history is false when the fingerprint was created while logged out: such a record has no owner.
    return { status: fromNavigation.saved_to_history === false ? 'unowned' : 'ready', data: fromNavigation };
  }
  return { status: 'loading', data: null };
}

function ProvenanceView({ recordId }) {
  const { theme } = useTheme();
  const location = useLocation();
  // The record handed over by the previous page, captured once when this view opens.
  const [navigationRecord] = useState(() => location.state && location.state.record);

  const [record, setRecord] = useState(() => initialRecord(recordId, navigationRecord));
  const [attempt, setAttempt] = useState(0);

  const [sign, setSign] = useState({ status: 'idle', data: null, error: '', code: null }); // idle | busy | done | error
  const [pdfState, setPdfState] = useState('idle'); // idle | busy | error
  const [file, setFile] = useState(null);
  const [fileError, setFileError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [check, setCheck] = useState({ status: 'idle', data: null, error: '', code: null, checkedAt: '' });
  const [copied, setCopied] = useState('');

  const signController = useRef(null);
  const checkController = useRef(null);
  const copyTimer = useRef(0);

  useEffect(
    () => () => {
      signController.current?.abort();
      checkController.current?.abort();
      window.clearTimeout(copyTimer.current);
    },
    [],
  );

  // Opened directly or reloaded: look the record up in the logged-in user's own saved history.
  useEffect(() => {
    if (record.status !== 'loading') return undefined;
    const controller = new AbortController();
    fetchHistory(controller.signal)
      .then(({ items }) => {
        const found = items.find((item) => item.kind === 'fingerprint' && String(item.id).toLowerCase() === recordId.toLowerCase());
        setRecord(found && looksLikeRecord(found) ? { status: 'ready', data: found } : { status: 'notfound', data: null });
      })
      .catch((error) => {
        if (error instanceof ApiError && error.kind === 'aborted') return;
        setRecord({ status: error instanceof ApiError && error.status === 401 ? 'loggedout' : 'error', data: null });
      });
    return () => controller.abort();
  }, [record.status, recordId, attempt]);

  const handleCopy = async (id, text) => {
    if (!text) return;
    const ok = await copyText(text);
    setCopied(ok ? id : 'failed');
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(''), 2500);
  };

  const handleSign = async () => {
    if (sign.status === 'busy') return;
    signController.current?.abort();
    const controller = new AbortController();
    signController.current = controller;
    setSign({ status: 'busy', data: null, error: '', code: null });
    try {
      const data = await signRecord(recordId, controller.signal);
      setSign({ status: 'done', data, error: '', code: null });
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'aborted') return;
      setSign({ status: 'error', data: null, error: errorMessage(error), code: error instanceof ApiError ? error.status : null });
    }
  };

  const chooseFile = (files) => {
    if (!files || files.length === 0 || check.status === 'busy') return;
    const candidate = files[0];
    const problem = validateFile(candidate);
    if (problem) {
      setFileError(problem);
      return;
    }
    checkController.current?.abort();
    setFileError('');
    setFile(candidate);
    setCheck({ status: 'idle', data: null, error: '', code: null, checkedAt: '' }); // an old result belongs to the old file
  };

  const handleVerify = async () => {
    if (!file || check.status === 'busy') return;
    checkController.current?.abort();
    const controller = new AbortController();
    checkController.current = controller;
    setCheck({ status: 'busy', data: null, error: '', code: null, checkedAt: '' });
    try {
      const data = await verifySignature(recordId, file, controller.signal);
      setCheck({ status: 'done', data, error: '', code: null, checkedAt: new Date().toISOString() });
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'aborted') return;
      setCheck({ status: 'error', data: null, error: errorMessage(error), code: error instanceof ApiError ? error.status : null, checkedAt: '' });
    }
  };

  const handleDownload = () => {
    if (!record.data || !sign.data) return;
    const verification = check.status === 'done' ? { data: check.data, checkedAt: check.checkedAt } : null;
    downloadJson(`trustweave-receipt-${recordId.slice(0, 8)}.json`, buildReceipt(record.data, sign.data, verification));
  };

  const data = record.data;
  const canAct = record.status === 'ready';
  const signature = sign.data;
  const outcome = check.status === 'done' ? check.data : null;
  const result = outcome ? RESULTS[outcome.status] : null;
  const comparable = outcome && (outcome.status === 'VALID' || outcome.status === 'FILE_MODIFIED') && outcome.signed_sha256;

  // The three steps shown at the top, so a first-time user can see where they are.
  const steps = [
    { label: 'Fingerprint saved', done: Boolean(data) },
    { label: 'Sign this record', done: Boolean(signature) },
    { label: 'Check a file', done: Boolean(outcome) },
  ];
  const nextStep = steps.findIndex((step) => !step.done);

  return (
    <div className="verify tw-page tw-page--feature" data-theme={theme}>
      <div className="verify__shell">
        <Header />

        <section className="verify__hero">
          <h2 className="verify__title tw-subtitle">Sign and verify this record</h2>
          <p className="verify__lede">
            Seal your saved fingerprint with a digital signature, then use it any time to check that a file is still exactly
            the same. <Link to="/verify/signature">All saved records</Link>
          </p>
          <ol className="prov__steps" aria-label="Steps">
            {steps.map((step, index) => (
              <li key={step.label} className={`prov__step${step.done ? ' is-done' : ''}${index === nextStep ? ' is-next' : ''}`}>
                <span className="prov__step-mark" aria-hidden="true">{step.done ? '✓' : index + 1}</span>
                {step.label}
                {step.done && <span className="prov__sr"> (done)</span>}
              </li>
            ))}
          </ol>
        </section>

        {/* ---------------- the saved record ---------------- */}
        <section className="verify__panel" aria-labelledby="prov-record-title">
          <div className="verify__panel-head">
            <h2 id="prov-record-title" className="verify__panel-title">Your saved fingerprint</h2>
            <span className="verify__chip">From the server</span>
          </div>

          {record.status === 'loading' && (
            <p className="verify__message verify__message--info" role="status">Loading the saved record…</p>
          )}
          {record.status === 'invalid' && (
            <p className="verify__message verify__message--error" role="alert">
              This link does not contain a valid record ID. <Link to="/verify/signature">Choose from your saved records</Link>
            </p>
          )}
          {record.status === 'loggedout' && (
            <p className="verify__message verify__message--warn" role="status">
              Log in to see this record and sign it. Records are shown only to the account that saved them.
              <LoginHint />
            </p>
          )}
          {record.status === 'notfound' && (
            <p className="verify__message verify__message--warn" role="status">
              This record is not in your saved history. It may belong to another account, or it may be older than the most
              recent records the history shows. <Link to="/verify/signature">Choose from your saved records</Link>
            </p>
          )}
          {record.status === 'error' && (
            <p className="verify__message verify__message--error" role="alert">
              The saved record could not be loaded.{' '}
              <button type="button" className="prov__link" onClick={() => { setRecord({ status: 'loading', data: null }); setAttempt((n) => n + 1); }}>
                Try again
              </button>
            </p>
          )}
          {record.status === 'unowned' && (
            <p className="verify__message verify__message--warn" role="status">
              This fingerprint was created while you were logged out, so it is not linked to an account and cannot be signed
              or checked. Log in and create it again to keep a signed record.
              <LoginHint />
            </p>
          )}

          {data && (
            <>
              <Detail id="filename" label="Filename" value={data.filename} copied={copied} onCopy={handleCopy} copyable={false} />
              <Detail id="record-id" label="Record ID" value={data.id} copied={copied} onCopy={handleCopy} />
              <div className="prov__row">
                <div className="prov__row-head">
                  <p className="verify__label">SHA-256 fingerprint</p>
                  <CopyButton id="sha256" label="SHA-256 fingerprint" copied={copied} onCopy={handleCopy} text={data.sha256.trim()} />
                </div>
                <HashDisplay hash={data.sha256.trim()} />
              </div>
              <dl className="prov__facts">
                {data.content_type && (
                  <div><dt>Type</dt><dd>{data.content_type}</dd></div>
                )}
                {Number.isFinite(data.file_size_bytes) && (
                  <div><dt>Size</dt><dd>{formatBytes(data.file_size_bytes)}</dd></div>
                )}
                {data.created_at && (
                  <div><dt>Saved at</dt><dd>{formatSavedDate(data.created_at)}</dd></div>
                )}
              </dl>
            </>
          )}
        </section>

        {canAct && (
          <>
            {/* ---------------- sign (the main action) ---------------- */}
            <section className={`verify__panel prov__main${signature ? ' is-done' : ''}`} aria-labelledby="prov-sign-title">
              <div className="verify__panel-head">
                <h2 id="prov-sign-title" className="verify__panel-title">Sign this record</h2>
                <span className="verify__chip">Step 2</span>
              </div>

              {!signature && (
                <>
                  <p className="prov__explain">
                    Signing seals this fingerprint with TrustWeave&apos;s digital signature, together with the file name, its
                    size and the time of signing. Later, you can check whether a file is still exactly the same as the one
                    you saved. A record is signed once.
                  </p>
                  <div className="prov__actions">
                    <button type="button" className="verify__btn verify__btn--primary prov__big" onClick={handleSign} disabled={sign.status === 'busy'}>
                      {sign.status === 'busy' ? 'Signing…' : 'Sign This Record'}
                    </button>
                  </div>
                </>
              )}

              {sign.status === 'error' && (
                <p className="verify__message verify__message--error" role="alert">
                  {sign.error}
                  {sign.code === 401 && <LoginHint />}
                </p>
              )}

              {signature && (
                <div className="prov__signed">
                  <div className="prov__success" role="status">
                    <p className="prov__success-title">
                      <span aria-hidden="true">✓ </span>
                      {signature.already_signed ? 'This Record Is Already Signed' : 'Signature Created Successfully'}
                    </p>
                    <p className="prov__muted">
                      {signature.already_signed
                        ? 'Its original signature is shown; nothing was signed again. '
                        : 'TrustWeave has sealed this fingerprint. '}
                      Signed on {formatSavedDate(signature.signed_at)}. Next, check a file below, or download your receipt.
                    </p>
                  </div>

                  <details className="prov__details">
                    <summary>Show technical details</summary>
                    <Detail id="signed-at" label="Signed at (server time, UTC)" value={signature.signed_at} copied={copied} onCopy={handleCopy} />
                    <Detail id="algorithm" label="Algorithm" value={signature.algorithm} copied={copied} onCopy={handleCopy} copyable={false} />
                    <Detail id="key-id" label="Key ID" value={signature.key_id} copied={copied} onCopy={handleCopy} />
                    <Detail id="public-key" label="Public key (base64)" value={signature.public_key} copied={copied} onCopy={handleCopy} />
                    <Detail id="signature" label="Digital signature (base64)" value={signature.signature} copied={copied} onCopy={handleCopy} />
                    <div className="prov__row">
                      <div className="prov__row-head">
                        <p className="verify__label">Signed payload (the exact text that was signed)</p>
                        <CopyButton id="payload" label="signed payload" copied={copied} onCopy={handleCopy} text={signature.payload} />
                      </div>
                      <pre className="prov__pre">{signature.payload}</pre>
                    </div>
                  </details>
                </div>
              )}
            </section>

            {/* ---------------- check a file ---------------- */}
            <section className="verify__panel" aria-labelledby="prov-verify-title">
              <div className="verify__panel-head">
                <h2 id="prov-verify-title" className="verify__panel-title">Check a file</h2>
                <span className="verify__chip">Step 3</span>
              </div>
              <p className="prov__explain">
                Choose the file you want to check. The server fingerprints it and compares it with this signed record; the
                file&apos;s contents are not stored.
                {!signature && ' If this record has not been signed yet, the check will say SIGNATURE UNAVAILABLE.'}
              </p>

              <div
                className={`prov__drop${dragging ? ' is-dragging' : ''}`}
                onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
                onDragLeave={() => setDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDragging(false);
                  chooseFile(event.dataTransfer && event.dataTransfer.files);
                }}
              >
                <input
                  id="prov-file"
                  className="prov__file-input"
                  type="file"
                  accept={ACCEPT}
                  disabled={check.status === 'busy'}
                  onChange={(event) => {
                    chooseFile(event.target.files);
                    event.target.value = ''; // lets the same file be chosen again
                  }}
                />
                <label htmlFor="prov-file" className="prov__browse">
                  <Icon name="upload" size={16} />
                  {file ? 'Choose a different file' : 'Choose file'}
                </label>
                <span className="prov__muted">or drag and drop it here. Up to {MAX_FILE_LABEL}.</span>
              </div>

              {fileError && <p className="verify__message verify__message--error" role="alert">{fileError}</p>}
              {file && (
                <p className="prov__file" data-testid="chosen-file">
                  <Icon name="file" size={16} />
                  <span className="prov__file-name">{file.name}</span>
                  <span className="prov__muted">{formatBytes(file.size)}</span>
                </p>
              )}

              <div className="prov__actions">
                <button type="button" className="verify__btn verify__btn--primary" onClick={handleVerify} disabled={!file || check.status === 'busy'}>
                  {check.status === 'busy' ? 'Verifying…' : 'Verify File'}
                </button>
              </div>

              {check.status === 'error' && (
                <p className="verify__message verify__message--error" role="alert">
                  {check.error}
                  {check.code === 401 && <LoginHint />}
                </p>
              )}

              {outcome && result && (
                <div className={`prov__result prov__result--${result.tone}`} role="status" data-testid="verify-result">
                  <p className="prov__status" data-testid="verify-status">{result.label}</p>
                  <p className="prov__headline">{result.headline}</p>
                  <p className="prov__muted">{outcome.message}</p>
                  {REASONS[outcome.reason] && <p className="prov__muted"><strong>Why:</strong> {REASONS[outcome.reason]}</p>}

                  {comparable ? (
                    <>
                      <p className="verify__label">SHA-256 signed in the record</p>
                      <HashDisplay hash={outcome.signed_sha256} />
                      <p className="verify__label">SHA-256 of the file you uploaded</p>
                      <HashDisplay hash={outcome.uploaded_sha256} other={outcome.signed_sha256} />
                    </>
                  ) : (
                    <>
                      <p className="verify__label">SHA-256 of the file you uploaded</p>
                      <HashDisplay hash={outcome.uploaded_sha256} />
                    </>
                  )}
                  <p className="prov__muted">Result code: <code>{outcome.status}</code> · reason: <code>{outcome.reason}</code></p>
                </div>
              )}
            </section>

            {/* ---------------- receipt ---------------- */}
            <section className="verify__panel" aria-labelledby="prov-receipt-title">
              <div className="verify__panel-head">
                <h2 id="prov-receipt-title" className="verify__panel-title">Verification receipt</h2>
                <span className="verify__chip">Optional</span>
              </div>
              <p className="prov__explain">
                A small file that keeps the record, its signature and your latest check together, so you can store it or share
                it with someone who needs to see what was signed. It is a summary, not proof of who created the file.
              </p>
              <div className="prov__actions">
                <button type="button" className="verify__btn" onClick={handleDownload} disabled={!signature}>
                  Download Verification Receipt
                </button>

<button
  type="button"
  className="verify__btn verify__btn--primary"
  onClick={() => {
    if (!data || !signature) return;

    const verification =
      check.status === 'done'
        ? { data: check.data, checkedAt: check.checkedAt }
        : null;

    if (pdfState === 'busy') return;
    setPdfState('busy');
    downloadVerificationPdf(data, signature, verification)
      .then(() => setPdfState('idle'))
      .catch(() => setPdfState('error'));
  }}
  disabled={!signature || pdfState === 'busy'}
  aria-busy={pdfState === 'busy'}
>
  {pdfState === 'busy' ? 'Preparing PDF…' : 'Download Verification Report (PDF)'}
</button>
{pdfState === 'error' && (
  <p className="prov__muted" role="alert">The PDF could not be created. Check your connection and try again.</p>
)}

              </div>
              {!signature && <p className="prov__muted">Sign the record first; the receipt includes the signature.</p>}
            </section>
          </>
        )}

        <p className="verify__copy-status" role="status" aria-live="polite">
          {copied && copied !== 'failed' && 'Copied to clipboard.'}
          {copied === 'failed' && 'Copy failed. Select the text and copy it manually.'}
        </p>

        <p className="prov__muted prov__footer">
          {NOTICE} <Link to="/verify/signature">All saved records</Link> · <Link to="/verify">Back to Verify</Link>
        </p>

        <RelatedTools featureKey="signature" />
      </div>
    </div>
  );
}

/* ---------- /digital-signature: choose one of your saved records ---------- */

function SavedRecords() {
  const { theme } = useTheme();
  const [history, refresh] = useSavedHistory();
  const records = history.items.filter((item) => item.kind === 'fingerprint');

  return (
    <div className="verify tw-page tw-page--feature" data-theme={theme}>
      <div className="verify__shell">
        <Header />

        <section className="verify__hero">
          <h2 className="verify__title tw-subtitle">Choose a saved fingerprint</h2>
          <p className="verify__lede">
            Choose one of your saved fingerprints to sign it, or to check whether a file is still exactly the same as the one
            you saved. {NOTICE}
          </p>
        </section>

        <section className="verify__panel" aria-labelledby="prov-list-title">
          <div className="verify__panel-head">
            <h2 id="prov-list-title" className="verify__panel-title">Your saved fingerprints</h2>
            <span className="verify__chip">Your account only</span>
          </div>

          {history.status === 'loading' && (
            <p className="verify__message verify__message--info" role="status">Loading your saved fingerprints…</p>
          )}
          {history.status === 'loggedout' && (
            <p className="verify__message verify__message--warn" role="status">
              Log in to see your saved fingerprints. They are private to your account.
              <LoginHint />
            </p>
          )}
          {history.status === 'error' && (
            <p className="verify__message verify__message--error" role="alert">
              Your saved fingerprints could not be loaded.{' '}
              <button type="button" className="prov__link" onClick={refresh}>Try again</button>
            </p>
          )}

          {(history.status === 'ready' || history.status === 'empty') && records.length === 0 && (
            <div className="prov__empty">
              <p className="prov__explain">
                You have no saved fingerprints yet. On the Verify page, choose a file and select Generate &amp; Save
                Fingerprint. You will come straight back here to sign it.
              </p>
              <div className="prov__actions">
                <Link className="verify__btn verify__btn--primary" to="/verify">Go to Verify</Link>
              </div>
            </div>
          )}

          {records.length > 0 && (
            <ul className="prov__list">
              {records.map((item) => (
                <li key={item.id} className="prov__item">
                  <div className="prov__item-main">
                    <p className="prov__item-name">{item.filename}</p>
                    <p className="prov__muted">
                      {[
                        item.created_at ? `Saved ${formatSavedDate(item.created_at)}` : null,
                        Number.isFinite(item.file_size_bytes) ? formatBytes(item.file_size_bytes) : null,
                        item.sha256 ? `SHA-256 ${item.sha256.slice(0, 12)}…` : null,
                      ].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                  <Link className="verify__btn verify__btn--small" to={`/verify/signature/${encodeURIComponent(item.id)}`} state={{ record: item }}>
                    Open
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <RelatedTools featureKey="signature" />
      </div>
    </div>
  );
}

export default function Provenance() {
  const { recordId } = useParams();
  // Without a record ID there is nothing to sign, so /digital-signature shows the user's saved records to choose from.
  if (!recordId) return <SavedRecords />;
  // A new record ID starts a fresh page, so nothing from the previous record can carry over.
  return <ProvenanceView key={recordId} recordId={recordId} />;
}
