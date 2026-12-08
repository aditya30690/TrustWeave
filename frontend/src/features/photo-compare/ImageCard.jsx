import { useEffect, useRef, useState } from 'react';
import PcIcon from './PcIcon.jsx';
import ZoomStage from './ZoomStage.jsx';
import { RESET_VIEW, zoomAt } from './zoomMath.js';
import { AGREEMENT_LABEL, DETECTOR_NAMES, VERDICT_TONE, predictionLabel } from './findings.js';
import { formatBytes } from '../../utils/formatters.js';
import { VoteRow } from './ResultSummary.jsx';

const ACCEPT = 'image/jpeg,image/png,image/webp';

function Lightbox({ url, title, aspect, onClose }) {
  const [view, setView] = useState(RESET_VIEW);
  const [size, setSize] = useState({ width: 1, height: 1 });
  const closeRef = useRef(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => {
    const previous = document.activeElement;
    closeRef.current?.focus();
    const onKey = (event) => event.key === 'Escape' && onCloseRef.current();
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      previous?.focus?.();
    };
  }, []);
  return (
    <div className="pc-lightbox" role="dialog" aria-modal="true" aria-label={title}>
      <div className="pc-lightbox__bar">
        <p>{title}</p>
        <div className="pc-toolbar__tools">
          <button type="button" className="pc-icon-btn" onClick={() => setView((v) => zoomAt(v, 1.5, size.width / 2, size.height / 2, size.width, size.height))} aria-label="Zoom in">
            <PcIcon name="zoomIn" />
          </button>
          <button type="button" className="pc-icon-btn" onClick={() => setView(RESET_VIEW)} aria-label="Reset zoom">
            <PcIcon name="reset" />
          </button>
          <button ref={closeRef} type="button" className="pc-icon-btn" onClick={onClose} aria-label="Close preview">
            <PcIcon name="close" />
          </button>
        </div>
      </div>
      <div className="pc-lightbox__body">
        <ZoomStage aspect={aspect} view={view} onView={setView} onSize={setSize} label={`${title}, zoomable`} className="pc-stage--lightbox">
          <img className="pc-layer" src={url} alt={title} draggable={false} />
        </ZoomStage>
      </div>
    </div>
  );
}

function DropZone({ label, onFiles, busy }) {
  const inputRef = useRef(null);
  const depth = useRef(0);
  const [over, setOver] = useState(false);
  return (
    <div
      className={`pc-drop${over ? ' is-over' : ''}`}
      onDragEnter={(e) => {
        e.preventDefault();
        depth.current += 1;
        setOver(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault();
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        onFiles(e.dataTransfer?.files);
      }}
    >
      <span className="pc-drop__icon">
        <PcIcon name="upload" size={22} />
      </span>
      <p className="pc-drop__title">{over ? 'Release to add this image' : `Add ${label}`}</p>
      <p className="pc-drop__sub">Drop an image here or choose one · JPG, PNG or WebP, up to 50 MB</p>
      <button type="button" className="pc-btn" onClick={() => inputRef.current?.click()} disabled={busy}>
        Choose image
      </button>
      <input
        ref={inputRef}
        className="pc-file"
        type="file"
        accept={ACCEPT}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}

function Detectors({ assessment }) {
  return (
    <table className="pc-detectors">
      <caption className="pc-sr">Individual detector results</caption>
      <thead>
        <tr>
          <th scope="col">Detector</th>
          <th scope="col">Prediction</th>
          <th scope="col">AI score</th>
        </tr>
      </thead>
      <tbody>
        {Object.entries(assessment.detectors).map(([key, d]) => (
          <tr key={key}>
            <th scope="row">{DETECTOR_NAMES[key] || d.model}</th>
            <td className={`pc-pred pc-pred--${d.prediction === 'LIKELY_AI_GENERATED' ? 'risk' : d.prediction === 'LIKELY_AUTHENTIC' ? 'ok' : 'muted'}`}>
              {predictionLabel(d.prediction)}
            </td>
            <td className="pc-num">{Number.isFinite(d.ai_score) ? d.ai_score.toFixed(3) : '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function InfoList({ report }) {
  const meta = report.metadata;
  const exif = Object.entries(meta.exif_fields || {});
  const c2pa = report.c2pa_verification;
  return (
    <dl className="pc-info">
      <div><dt>Format</dt><dd>{report.format}</dd></div>
      <div><dt>Megapixels</dt><dd>{report.megapixels} MP</dd></div>
      <div><dt>Aspect ratio</dt><dd>{report.aspect_ratio?.toFixed(3)}</dd></div>
      <div><dt>Embedded metadata</dt><dd>{meta.status === 'found' ? 'Found' : 'None found'}</dd></div>
      <div><dt>EXIF</dt><dd>{meta.exif_present ? `${meta.exif_tag_count} tags` : 'None'}</dd></div>
      <div><dt>GPS location</dt><dd>{meta.gps_present ? 'Present (not shown)' : 'None'}</dd></div>
      <div><dt>Colour profile</dt><dd>{meta.icc_profile_present ? 'Embedded' : 'None'}</dd></div>
      <div><dt>Content Credentials</dt><dd>{c2pa?.credentials_found ? `Found · ${c2pa.validation_state || 'state not reported'}` : c2pa?.status === 'error' ? 'Could not be checked' : 'None found'}</dd></div>
      {exif.map(([key, value]) => (
        <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>
      ))}
      {report.observations?.length > 0 && (
        <div className="pc-info__wide">
          <dt>Worth knowing</dt>
          <dd>
            <ul>{report.observations.map((line) => <li key={line}>{line}</li>)}</ul>
          </dd>
        </div>
      )}
    </dl>
  );
}

export default function ImageCard({ slot, label, role, photo, report, loading, error, busy, onFiles, onRemove, analysed }) {
  const [preview, setPreview] = useState(false);
  const replaceRef = useRef(null);
  const assessment = report?.ai_assessment;
  const pending = busy && !assessment;
  const tone = assessment ? VERDICT_TONE[assessment.verdict] : pending ? 'busy' : 'muted';

  return (
    <article className={`pc-card pc-card--${slot}`} aria-label={label}>
      <header className="pc-card__head">
        <div>
          <p className="pc-card__eyebrow">{role}</p>
          <h3 className="pc-card__title">{label}</h3>
        </div>
        {photo && (
          <div className="pc-card__actions">
            <button type="button" className="pc-icon-btn" onClick={() => setPreview(true)} aria-label={`Full-screen preview of ${label}`} title="Full-screen preview">
              <PcIcon name="expand" />
            </button>
            <button type="button" className="pc-btn pc-btn--quiet pc-btn--sm" onClick={() => replaceRef.current?.click()} disabled={busy}>
              Replace
            </button>
            <button type="button" className="pc-btn pc-btn--quiet pc-btn--sm" onClick={onRemove} disabled={busy}>
              Remove
            </button>
            <input
              ref={replaceRef}
              className="pc-file"
              type="file"
              accept={ACCEPT}
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                onFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        )}
      </header>

      {photo ? (
        <>
          <button type="button" className="pc-card__preview" onClick={() => setPreview(true)} aria-label={`Open ${label} full screen`}>
            <img src={photo.url} alt={`${label}: ${photo.file.name}`} draggable={false} />
          </button>
          <p className="pc-card__name" title={photo.file.name}>{photo.file.name}</p>
          <p className="pc-card__facts">
            {photo.width} × {photo.height} px · {(report?.format || photo.file.type.replace('image/', '').toUpperCase())} · {formatBytes(photo.file.size)}
          </p>

          <div className={`pc-verdict pc-verdict--${tone}`}>
            {pending ? (
              <span className="pc-spinner pc-spinner--tiny" aria-hidden="true" />
            ) : (
              <PcIcon name={tone === 'ok' ? 'check' : tone === 'muted' ? 'info' : 'alert'} size={18} />
            )}
            <div className="pc-verdict__body">
              <p className="pc-verdict__label">
                {assessment ? assessment.label : pending ? 'Analysis in progress' : analysed ? 'Assessment unavailable' : 'Not analysed yet'}
              </p>
              {assessment && <VoteRow assessment={assessment} compact />}
              <p className="pc-verdict__sub">
                {assessment
                  ? `${AGREEMENT_LABEL[assessment.agreement] || assessment.agreement} · model predictions, not proof`
                  : pending
                    ? 'Detectra, Smaug and UnivFD are checking this image on the server.'
                    : 'Run the authenticity analysis to check this image with Detectra, Smaug and UnivFD.'}
              </p>
            </div>
          </div>

          {assessment && (
            <details className="pc-disclosure">
              <summary>AI detection insights</summary>
              <p className="pc-small">{assessment.reason}</p>
              <Detectors assessment={assessment} />
              <p className="pc-small pc-muted">AI scores are each model&rsquo;s own output (0 = authentic, 1 = AI), not calibrated probabilities.</p>
            </details>
          )}
          {report && (
            <details className="pc-disclosure">
              <summary>Image information</summary>
              <InfoList report={report} />
            </details>
          )}
        </>
      ) : (
        <DropZone label={label} onFiles={onFiles} busy={busy} />
      )}

      {loading && <p className="pc-msg pc-msg--info" role="status">Reading {label}…</p>}
      {error && <p className="pc-msg pc-msg--error" role="alert">{error}</p>}

      {preview && photo && (
        <Lightbox url={photo.url} title={`${label}: ${photo.file.name}`} aspect={photo.width / photo.height} onClose={() => setPreview(false)} />
      )}
    </article>
  );
}
