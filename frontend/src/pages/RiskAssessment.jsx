import { useEffect, useId, useRef, useState } from 'react';

import { Link } from 'react-router-dom';

import { useTheme } from '../theme/theme';

import { formatBytes, formatSavedDate } from '../utils/formatters';

import { RiskApiError, assessRisk, fetchRiskMethod, isValidAssessment } from '../api/riskAssessment';
import { AiImageApiError, analyzeAiImage } from '../api/aiImage';

import './Verify.css'; // shared page shell, tokens and buttons*

import './RiskAssessment.css';
import AppTopbar from '../features/AppTopbar.jsx';
import FeatureIntro from '../features/FeatureIntro.jsx';
import RelatedTools from '../features/RelatedTools.jsx';
import './Verify.css';
import '../features/features.css';



// Risk assessment for one piece of content. The user answers fixed-choice questions and may enter the results of

// TrustWeave's own checks. The TrustWeave backend scores them with a transparent rule table; this page only collects

// answers and shows what the server returned. Detected risks, unknowns, positives and recommendations are kept apart.

// History is saved in this browser only (localStorage). Nothing is stored on the server.

// Attached images are sent to the TrustWeave AI image analysis service.
// Attached documents remain in the browser and are not automatically analysed.
// Risk assessment results are saved in browser localStorage.



const CONTENT_TYPES = [

  ['image', 'Image or photo'],

  ['audio', 'Audio recording'],

  ['video', 'Video'],

  ['document', 'Document'],

  ['message', 'Message or email'],

  ['payment_proof', 'Payment screenshot'],

  ['other', 'Other'],

];



const SOURCES = [

  ['unknown', "I don't know"],

  ['verified_direct', 'Directly from a person or channel I have verified'],

  ['known_unverified_channel', 'From someone I know, but through chat or email that could be spoofed'],

  ['unknown_sender', 'From someone I do not know'],

  ['public_web_social', 'From a public website or social media'],

  ['forwarded_chain', 'Forwarded through several people'],

];



const YES_NO = [

  ['unknown', "I don't know"],

  ['yes', 'Yes'],

  ['no', 'No'],

];



const QUESTIONS = [

  ['asks_for_money_or_credentials', 'Does it ask for money, payment, codes or login details?'],

  ['creates_urgency_or_pressure', 'Does it pressure you to act quickly?'],

  ['sender_identity_confirmed', "Did you confirm the sender's identity through a separate channel?"],

  ['high_stakes', 'Does an important financial, legal or safety decision depend on it?'],

];



const IMAGE_LIKE = ['image', 'payment_proof'];

const CHECKS = {

  integrity_check: {

    label: 'SHA-256 fingerprint comparison',

    applies: () => true,

    link: ['/verify/compare', 'Open Compare Files'],

    options: [

      ['not_run', 'Not checked'],

      ['match', 'Matches the saved record'],

      ['mismatch', 'Does not match the saved record'],

      ['no_saved_record', 'No saved record to compare with'],

    ],

  },

  metadata_check: {

    label: 'Image metadata',

    applies: (type) => IMAGE_LIKE.includes(type),

    link: ['/verify/photo-comparison', 'Open Smart Photo Comparison'],

    options: [

      ['not_run', 'Not checked'],

      ['present', 'Metadata present'],

      ['missing', 'No embedded metadata'],

    ],

  },

  ai_image_check: {

    label: 'AI image analysis result',

    applies: (type) => IMAGE_LIKE.includes(type),

    link: ['/verify/ai-image', 'Open AI image analysis'],

    options: [

      ['not_run', 'Not run'],

      ['likely_authentic', 'Likely Authentic'],

      ['inconclusive', 'Inconclusive'],

      ['likely_ai_generated', 'Likely AI-Generated'],

    ],

  },

  voice_check: {

    label: 'Voice check result',

    applies: (type) => type === 'audio' || type === 'video',

    link: ['/verify/voice', 'Open VoiceGuard'],

    options: [

      ['not_run', 'Not run'],

      ['bonafide', 'Bona fide (genuine speech)'],

      ['spoof', 'Spoof (likely synthetic)'],

    ],

  },

  payment_check: {

    label: 'Payment screenshot check result',

    applies: (type) => type === 'payment_proof',

    link: ['/verify/payment', 'Open payment check'],

    options: [

      ['not_run', 'Not run'],

      ['no_indicators', 'No indicators found'],

      ['indicators_found', 'Indicators found'],

    ],

  },

};



const EMPTY_FORM = {

  title: '',

  content_type: '',

  source: 'unknown',

  asks_for_money_or_credentials: 'unknown',

  creates_urgency_or_pressure: 'unknown',

  sender_identity_confirmed: 'unknown',

  high_stakes: 'unknown',

  integrity_check: 'not_run',

  metadata_check: 'not_run',

  ai_image_check: 'not_run',

  voice_check: 'not_run',

  payment_check: 'not_run',

};



const CATEGORY_LABEL = { source: 'Source', behaviour: 'Behaviour of the content', technical: 'Technical checks' };

const CONTENT_LABEL = Object.fromEntries(CONTENT_TYPES);



// ---------------------------------------------------------------- file attachment (this browser only, for now)



const MAX_FILE_BYTES = 20 * 1024 * 1024;

const MAX_FILE_LABEL = `${MAX_FILE_BYTES / (1024 * 1024)} MB`;

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];

const DOCUMENT_EXTENSIONS = ['.pdf', '.doc', '.docx', '.txt'];

const FILE_ACCEPT = [...IMAGE_EXTENSIONS, ...DOCUMENT_EXTENSIONS].join(',');

const KIND_LABEL = { image: 'Image', document: 'Document' };

// Content types that fit each kind of file. A mismatch only shows a hint; it never blocks anything.

const KIND_CONTENT_TYPES = { image: ['image', 'payment_proof'], document: ['document', 'message', 'other'] };



function extensionOf(name) {

  const dot = typeof name === 'string' ? name.lastIndexOf('.') : -1;

  return dot >= 0 ? name.slice(dot).toLowerCase() : '';

}



// Returns { kind } for a file we accept, or { error } with a message. The server will check again later.

function checkAttachment(file) {

  const extension = extensionOf(file.name);

  const kind = IMAGE_EXTENSIONS.includes(extension) ? 'image' : DOCUMENT_EXTENSIONS.includes(extension) ? 'document' : null;

  if (!kind) {

    return { error: 'This file type is not supported. Attach an image (JPG, PNG, WebP, GIF) or a document (PDF, DOC, DOCX, TXT).' };

  }

  if (file.size === 0) return { error: 'This file is empty.' };

  if (file.size > MAX_FILE_BYTES) return { error: `This file is larger than ${MAX_FILE_LABEL}.` };

  return { kind };

}



// ---------------------------------------------------------------- history (this browser only)



const HISTORY_KEY = 'trustweave.riskAssessments.v1';

const HISTORY_LIMIT = 20;



function loadHistory() {

  try {

    const parsed = JSON.parse(window.localStorage.getItem(HISTORY_KEY) || '[]');

    if (!Array.isArray(parsed)) return [];

    return parsed

      .filter((entry) => entry && typeof entry.id === 'string' && typeof entry.savedAt === 'string' && isValidAssessment(entry.result))

      .slice(0, HISTORY_LIMIT);

  } catch {

    return [];

  }

}



function storeHistory(entries) {

  try {

    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(entries.slice(0, HISTORY_LIMIT)));

    return true;

  } catch {

    return false; // private window, blocked or full storage: the page still works without history*

  }

}



function newId() {

  return window.crypto && window.crypto.randomUUID ? window.crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;

}



// ---------------------------------------------------------------- small pieces



function Select({ id, value, onChange, options, disabled }) {

  return (

    <select id={id} className="risk__select" value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>

      {options.map(([optionValue, label]) => (

        <option key={optionValue} value={optionValue}>

          {label}

        </option>

      ))}

    </select>

  );

}



function Field({ label, hint, children, id }) {

  return (

    <div className="risk__field">

      <label className="verify__label" htmlFor={id}>

        {label}

      </label>

      {children}

      {hint && <p className="risk__hint">{hint}</p>}

    </div>

  );

}



const Badge = ({ level, children }) => <span className={`risk__badge risk__badge--${level}`}>{children}</span>;



function Meter({ score }) {

  return (

    <div className="risk__meter" role="img" aria-label={`Risk score ${score} out of 100`}>

      <div className="risk__meter-track">

        <span className="risk__zone risk__zone--low" />

        <span className="risk__zone risk__zone--medium" />

        <span className="risk__zone risk__zone--high" />

        <span className="risk__zone risk__zone--critical" />

        <span className="risk__needle" style={{ left: `${score}%` }} />

      </div>

      <div className="risk__meter-labels" aria-hidden="true">

        <span>Low 0–24</span>

        <span>Medium 25–49</span>

        <span>High 50–74</span>

        <span>Critical 75–100</span>

      </div>

    </div>

  );

}



function Result({ data, notice }) {

  const worst = data.risks.length ? data.risks.reduce((best, risk) => (risk.points > best.points ? risk : best), data.risks[0]) : null;

  const categories = Object.entries(data.category_points);

  const maxCategory = Math.max(1, ...categories.map(([, points]) => points));

  const savedTitle = data.title || CONTENT_LABEL[data.content_type] || 'Content';



  return (

    <section className="verify__panel risk__result" aria-label="Risk assessment result">

      {notice && <p className="verify__message verify__message--info">{notice}</p>}



      <div className={`risk__hero risk__hero--${data.level}`} role="status">

        <div>

          <p className="risk__kicker">Overall risk score</p>

          <p className="risk__score">

            {data.score}

            <span>/100</span>

          </p>

          <Badge level={data.level}>{data.level_label} risk</Badge>

        </div>

        <div className="risk__hero-text">

          <p className="risk__summary">{data.summary}</p>

          <p className="risk__muted">{data.level_description}</p>

          <p className="risk__muted">

            {savedTitle} &middot; {formatSavedDate(data.assessed_at)} &middot; method v{data.method_version}

            {data.capped ? ` · ${data.raw_points} points were capped at 100` : ''}

          </p>

        </div>

      </div>

      <Meter score={data.score} />



      <h2 className="risk__h">Summary</h2>

      <div className="risk__kpis">

  <div className="risk__kpi">
    <span className="risk__kpi-label">Gross risk points</span>
    <strong>{data.gross_risk_points ?? data.raw_points ?? data.score}</strong>
  </div>

  <div className="risk__kpi">
    <span className="risk__kpi-label">Positive deductions</span>
    <strong>−{data.deduction_points ?? 0}</strong>
  </div>

  <div className="risk__kpi">
    <span className="risk__kpi-label">Final risk score</span>
    <strong>{data.score}/100</strong>
  </div>

  <div className="risk__kpi">
    <span className="risk__kpi-label">Risks matched</span>
    <strong>{data.risks.length}</strong>
  </div>

  <div className="risk__kpi">
    <span className="risk__kpi-label">Highest severity</span>
    <strong>{worst ? worst.severity : 'none'}</strong>
  </div>

  <div className="risk__kpi">
    <span className="risk__kpi-label">Unknown, not scored</span>
    <strong>{data.unknowns.length}</strong>
  </div>

  <div className="risk__kpi">
    <span className="risk__kpi-label">Information coverage</span>
    <strong>{data.coverage.percent}%</strong>
    <span className="risk__kpi-sub">{data.coverage.confidence} confidence</span>
  </div>

</div>
      <p className="risk__muted">{data.coverage.note}</p>



      <h3 className="risk__h3">Gross risk points by category</h3>
      <p className="risk__muted">
  These are the points added by matched risk rules, before positive deductions.
</p>
      <ul className="risk__bars">

        {categories.map(([name, points]) => (

          <li key={name}>

            <span className="risk__bar-label">{CATEGORY_LABEL[name] || name}</span>

            <span className="risk__bar">

              <i style={{ width: `${(points / maxCategory) * 100}%` }} />

            </span>

            <span className="risk__bar-points">{points} pts</span>

          </li>

        ))}

      </ul>



      <h2 className="risk__h">Detected risks ({data.risks.length})</h2>

      <p className="risk__muted">These matched a scoring rule from the answers you gave. Each one added points to the score.</p>

      {data.risks.length === 0 ? (

        <p className="risk__empty">No risk rule matched the information given. That is not a guarantee of safety: see the unknowns below.</p>

      ) : (

        <ul className="risk__list">

          {data.risks.map((risk) => (

            <li key={risk.id} className={`risk__card risk__card--${risk.severity}`}>

              <div className="risk__card-head">

                <span className="risk__priority">P{risk.priority}</span>

                <Badge level={risk.severity}>{risk.severity}</Badge>

                <span className="risk__cat">{CATEGORY_LABEL[risk.category] || risk.category}</span>

                <span className="risk__pts">+{risk.points}</span>

              </div>

              <p className="risk__card-title">{risk.title}</p>

              <p className="risk__line">

                <strong>Based on:</strong> {risk.evidence}

              </p>

              <p className="risk__line">

                <strong>Why this matters:</strong> {risk.why}

              </p>

              <p className="risk__line">

                <strong>What to do:</strong>

              </p>

              <ul className="risk__bullets">

                {risk.mitigations.map((action) => (

                  <li key={action}>{action}</li>

                ))}

              </ul>

            </li>

          ))}

        </ul>

      )}



      <h2 className="risk__h">Unknown or not checked ({data.unknowns.length})</h2>

      <p className="risk__muted">These added no points. They are gaps in the information, not findings. An unknown can hide a real risk.</p>

      {data.unknowns.length === 0 ? (

        <p className="risk__empty">Every relevant factor was answered.</p>

      ) : (

        <ul className="risk__list">

          {data.unknowns.map((item) => (

            <li key={item.id} className="risk__card risk__card--unknown">

              <p className="risk__card-title">{item.title}</p>

              <p className="risk__line">

                <strong>Why it matters:</strong> {item.why_it_matters}

              </p>

              <p className="risk__line">

                <strong>How to find out:</strong> {item.how_to_find_out}

              </p>

            </li>

          ))}

        </ul>

      )}



      {data.positives.length > 0 && (

        <>

          <h2 className="risk__h">Reassuring signs ({data.positives.length})</h2>

          <p className="risk__muted">
  These findings provide limited positive evidence and may reduce low or medium risk points.
  Deductions are capped, and serious risks cannot be cancelled. They do not prove content is genuine.
</p>

          <ul className="risk__list">

            {data.positives.map((item) => (

              <li key={item.id} className="risk__card risk__card--positive">

                <p className="risk__card-title">{item.title}</p>

                <p className="risk__line">{item.note}</p>

              </li>

            ))}

          </ul>

        </>

      )}



      <h2 className="risk__h">Recommended actions ({data.recommendations.length})</h2>

      <p className="risk__muted">Suggestions, not findings. P1 is the most urgent.</p>

      {data.recommendations.length === 0 ? (

        <p className="risk__empty">No actions are suggested for the information given.</p>

      ) : (

        <ol className="risk__recs">

          {data.recommendations.map((item) => (

            <li key={`${item.kind}-${item.action}`}>

              <span className="risk__priority">P{item.priority}</span>

              <span className="risk__rec-text">{item.action}</span>

              <span className="risk__rec-kind">{item.kind === 'mitigation' ? 'Mitigation' : 'Find out'}</span>

            </li>

          ))}

        </ol>

      )}



      <h2 className="risk__h">Limitations</h2>

      <ul className="risk__limits">

        {data.limitations.map((line) => (

          <li key={line}>{line}</li>

        ))}

      </ul>

    </section>

  );

}



function MethodPanel() {

  const [state, setState] = useState({ status: 'idle', data: null });

  const controller = useRef(null);



  useEffect(() => () => {
    controller.current?.abort();
  }, []);



  const load = () => {

    if (state.status === 'loading' || state.status === 'ready') return;

    controller.current?.abort();

    const current = new AbortController();

    controller.current = current;

    setState({ status: 'loading', data: null });

    fetchRiskMethod(current.signal)

      .then((data) => setState({ status: 'ready', data }))

      .catch((error) => {

        if (error instanceof RiskApiError && error.kind === 'aborted') return;

        setState({ status: 'error', data: null });

      });

  };



  const retry = () => {

    setState({ status: 'idle', data: null });

    window.setTimeout(load, 0);

  };



  return (

    <details className="verify__panel risk__method" onToggle={(event) => event.currentTarget.open && load()}>

      <summary className="risk__summary-toggle">How the score is calculated</summary>

      {state.status === 'loading' && <p className="risk__muted">Loading the scoring table from the server…</p>}

      {state.status === 'error' && (

        <p className="verify__message verify__message--error" role="alert">

          The scoring table could not be loaded.{' '}

          <button type="button" className="risk__link" onClick={retry}>

            Try again

          </button>

        </p>

      )}

      {state.status === 'ready' && (

        <>

          <ul className="risk__bullets">

            {state.data.principles.map((line) => (

              <li key={line}>{line}</li>

            ))}

          </ul>

          <h3 className="risk__h3">Levels</h3>

          <ul className="risk__bullets">

            {state.data.levels.map((row) => (

              <li key={row.level}>

                {row.label}: {row.min}–{row.max}

              </li>

            ))}

          </ul>

          <h3 className="risk__h3">Rules ({state.data.rules.length})</h3>

          <div className="risk__tablewrap">

            <table className="risk__table">

              <thead>

                <tr>

                  <th scope="col">Rule</th>

                  <th scope="col">Group</th>

                  <th scope="col">Points</th>

                  <th scope="col">Severity</th>

                </tr>

              </thead>

              <tbody>

                {state.data.rules.map((rule) => (

                  <tr key={rule.id}>

                    <td>{rule.title}</td>

                    <td>{CATEGORY_LABEL[rule.category] || rule.category}</td>

                    <td>+{rule.points}</td>

                    <td>{rule.severity}</td>

                  </tr>

                ))}

              </tbody>

            </table>

          </div>

        </>

      )}

    </details>

  );

}



function FileThumb({ file, kind }) {

  // Preview state belongs to one file: a different file never shows the old picture or an old load failure.

  const [thumb, setThumb] = useState({ file: null, url: '', failed: false });

  const canPreview = kind === 'image' && typeof URL.createObjectURL === 'function';

  useEffect(() => {

    if (!canPreview) return undefined;

    const objectUrl = URL.createObjectURL(file); // a local preview only; nothing is uploaded

    setThumb({ file, url: objectUrl, failed: false }); // eslint-disable-line react-hooks/set-state-in-effect

    return () => URL.revokeObjectURL(objectUrl);

  }, [file, canPreview]);

  const current = canPreview && thumb.file === file;

  const url = current ? thumb.url : '';

  const failed = current && thumb.failed;



  return (

    <span className="risk__file-thumb" aria-hidden="true">

      {url && !failed ? (

        <img src={url} alt="" onError={() => setThumb((t) => (t.url === url ? { ...t, failed: true } : t))} />

      ) : (

        <svg viewBox="0 0 24 24" width="24" height="24" focusable="false">

          <path

            d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Zm0 0v5h5M9 13h6M9 17h6"

            fill="none"

            stroke="currentColor"

            strokeWidth="1.8"

            strokeLinecap="round"

            strokeLinejoin="round"

          />

        </svg>

      )}

    </span>

  );

}




function AutomaticImageResult({ state, result, error }) {
  if (state === 'analysing') {
    return <p className="verify__message verify__message--info" role="status">Uploading the image securely for automatic AI analysis. Please wait…</p>;
  }
  if (state === 'error') {
    return <p className="verify__message verify__message--warn" role="status">{error || 'Automatic image analysis could not be completed. You can still assess the content manually.'}</p>;
  }
  if (state !== 'done' || !result) return null;

  const label = result.label || (
    result.prediction === 'LIKELY_AI_GENERATED' ? 'Likely AI-Generated' :
    result.prediction === 'LIKELY_AUTHENTIC' ? 'Likely Authentic' : 'Inconclusive'
  );
  const aiPercent = Number.isFinite(result.ai_score) ? `${(result.ai_score * 100).toFixed(2)}%` : '—';
  const authenticPercent = Number.isFinite(result.authentic_score) ? `${(result.authentic_score * 100).toFixed(2)}%` : '—';

  return (
    <section className="risk__ai-result" aria-live="polite">
      <div className="risk__ai-result-head">
        <strong>Automatic AI image analysis</strong>
        <span className={`risk__ai-label risk__ai-label--${result.prediction === 'LIKELY_AI_GENERATED' ? 'warn' : result.prediction === 'LIKELY_AUTHENTIC' ? 'clear' : 'neutral'}`}>{label}</span>
      </div>
      <div className="risk__ai-scores">
        <span>AI score: <strong>{aiPercent}</strong></span>
        <span>Authentic score: <strong>{authenticPercent}</strong></span>
      </div>
      {result.model && <p className="risk__muted">Model: {result.model}</p>}
      <p className="risk__muted">This is a model prediction, not proof. It can be wrong, and its scores are not calibrated probabilities.</p>
    </section>
  );
}

function UploadSection({ inputId, attachment, error, note, mismatch, busy, analysisState, analysisResult, analysisError, onChoose, onRemove }) {

  const [dragging, setDragging] = useState(false);



  const allowDrop = (event) => {

    event.preventDefault(); // also stops the browser from opening a dropped file in this tab*

    if (!busy) setDragging(true);

  };



  return (

    <div className="risk__upload">

      <h3 className="risk__h3">Attach a file (optional)</h3>

      <p className="risk__muted">

        Attach an image for automatic AI analysis, or attach a document for reference. Images are sent to the TrustWeave AI image service; documents stay in your browser.

      </p>



      <div

        className={`risk__upload-zone${dragging ? ' is-dragging' : ''}${busy ? ' is-disabled' : ''}`}

        onDragEnter={allowDrop}

        onDragOver={allowDrop}

        onDragLeave={(event) => {

          if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false);

        }}

        onDrop={(event) => {

          event.preventDefault();

          setDragging(false);

          if (!busy) onChoose(Array.from(event.dataTransfer.files || []));

        }}

      >

        <div className="risk__upload-row">

          <input

            id={inputId}

            className="risk__file-input"

            type="file"

            accept={FILE_ACCEPT}

            disabled={busy}

            onChange={(event) => {

              const files = Array.from(event.target.files || []);

              event.target.value = ''; // lets the same file be chosen again after it was removed*

              onChoose(files);

            }}

          />

          <label htmlFor={inputId} className="risk__browse">

            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">

              <path

                d="M12 16V5m0 0-4 4m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"

                fill="none"

                stroke="currentColor"

                strokeWidth="2"

                strokeLinecap="round"

                strokeLinejoin="round"

              />

            </svg>

            {attachment ? 'Replace file' : 'Choose file'}

          </label>

          <span className="risk__upload-text">or drag and drop it here</span>

        </div>

        <p className="risk__upload-hint">

          Images: JPG, PNG, WebP. Documents: PDF, DOC, DOCX, TXT (attachment only). One file, up to {MAX_FILE_LABEL}.

        </p>

      </div>



      {error && (

        <p className="verify__message verify__message--error" role="alert">

          {error}

        </p>

      )}

      {note && <p className="risk__upload-note">{note}</p>}



      <div aria-live="polite">

        {attachment && (

          <div className="risk__file">

            <FileThumb file={attachment.file} kind={attachment.kind} />

            <div className="risk__file-text">

              <p className="risk__file-name">{attachment.file.name}</p>

              <p className="risk__file-meta">

                {KIND_LABEL[attachment.kind]} &middot; {extensionOf(attachment.file.name).slice(1).toUpperCase()} &middot;{' '}

                {formatBytes(attachment.file.size)}

              </p>

            </div>

            <button type="button" className="verify__btn verify__btn--small" onClick={onRemove} disabled={busy}>

              Remove

            </button>

          </div>

        )}

        {attachment && mismatch && <p className="verify__message verify__message--info">{mismatch}</p>}
        {attachment?.kind === 'image' && <AutomaticImageResult state={analysisState} result={analysisResult} error={analysisError} />}

      </div>

    </div>

  );

}



// ---------------------------------------------------------------- page



export default function RiskAssessment() {

  const { theme } = useTheme();

  const baseId = useId();

  const [form, setForm] = useState(EMPTY_FORM);

  const [run, setRun] = useState({ status: 'idle', data: null, error: '', notice: '' });

  const [formError, setFormError] = useState('');

  const [history, setHistory] = useState(() => loadHistory());

  const [historySaved, setHistorySaved] = useState(true);

  const [attachment, setAttachment] = useState(null); // { file, kind } or null; kept in this browser only*
  const [imageAnalysis, setImageAnalysis] = useState({ status: 'idle', data: null, error: '' });
  const imageAnalysisController = useRef(null);

  const [attachError, setAttachError] = useState('');

  const [attachNote, setAttachNote] = useState('');

  const controller = useRef(null);

  const resultRef = useRef(null);



  useEffect(() => () => {
    controller.current?.abort();
    imageAnalysisController.current?.abort();
  }, []);



  const busy = run.status === 'busy';

  const setField = (name) => (value) => {

    setForm((current) => {

      const next = { ...current, [name]: value };

      if (name === 'content_type') {

        // Checks that do not fit the new content type are cleared so they are never sent.

        Object.entries(CHECKS).forEach(([key, check]) => {

          if (!check.applies(value)) next[key] = 'not_run';

        });

      }

      return next;

    });

    setFormError('');

  };



  const scrollToResult = () => {

    window.setTimeout(() => resultRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }), 50);

  };



  const submit = async (event) => {

    event.preventDefault();

    if (busy) return;

    if (!form.content_type) {

      setFormError('Choose what kind of content you are assessing.');

      return;

    }

    const payload = {

      content_type: form.content_type,

      source: form.source,

      asks_for_money_or_credentials: form.asks_for_money_or_credentials,

      creates_urgency_or_pressure: form.creates_urgency_or_pressure,

      sender_identity_confirmed: form.sender_identity_confirmed,

      high_stakes: form.high_stakes,

    };

    if (form.title.trim()) payload.title = form.title.trim();

    Object.entries(CHECKS).forEach(([key, check]) => {

      if (check.applies(form.content_type)) payload[key] = form[key];

    });

   if (
  attachment?.kind === 'image' &&
  IMAGE_LIKE.includes(form.content_type) &&
  imageAnalysis.status === 'done' &&
  imageAnalysis.data
) {
  const automaticResult =
    imageAnalysis.data.prediction === 'LIKELY_AI_GENERATED'
      ? 'likely_ai_generated'
      : imageAnalysis.data.prediction === 'LIKELY_AUTHENTIC'
        ? 'likely_authentic'
        : 'inconclusive';

  if (form.ai_image_check === automaticResult) {
    payload.ai_image_source = 'automatic';
  } else {
    payload.ai_image_source = 'manual';
  }
}



    controller.current?.abort();

    const current = new AbortController();

    controller.current = current;

    setRun({ status: 'busy', data: null, error: '', notice: '' });

    try {

      const data = await assessRisk(payload, current.signal);

      const entries = [{ id: newId(), savedAt: new Date().toISOString(), result: data }, ...history].slice(0, HISTORY_LIMIT);

      setHistory(entries);

      setHistorySaved(storeHistory(entries));

      setRun({ status: 'done', data, error: '', notice: '' });

      scrollToResult();

    } catch (error) {

      if (error instanceof RiskApiError && error.kind === 'aborted') return;

      setRun({

        status: 'error',

        data: null,

        error: error instanceof RiskApiError ? error.message : 'Something went wrong. Please try again.',

        notice: '',

      });

    }

  };



  const chooseFiles = async (files) => {
    if (files.length === 0) return;
    const selectedFile = files[0];
    setAttachNote(files.length > 1 ? 'Only one file can be attached, so the first one was used.' : '');
    const checked = checkAttachment(selectedFile);
    if (checked.error) {
      setAttachError(checked.error);
      return;
    }

    imageAnalysisController.current?.abort();
    imageAnalysisController.current = null;
    setAttachError('');
    setAttachment({ file: selectedFile, kind: checked.kind });
    setImageAnalysis({ status: 'idle', data: null, error: '' });
    setForm((current) => {
      const next = current.content_type ? { ...current } : { ...current, content_type: checked.kind };
      if (IMAGE_LIKE.includes(next.content_type)) next.ai_image_check = 'not_run';
      return next;
    });
    setFormError('');

    // Documents are accepted as attachments only. The AI image endpoint analyses image files only.
    if (checked.kind !== 'image') return;

    const analysisController = new AbortController();
    imageAnalysisController.current = analysisController;
    setImageAnalysis({ status: 'analysing', data: null, error: '' });

    try {
      const result = await analyzeAiImage(selectedFile, analysisController.signal);
      if (imageAnalysisController.current !== analysisController) return;

      const mapped = result.prediction === 'LIKELY_AI_GENERATED'
        ? 'likely_ai_generated'
        : result.prediction === 'LIKELY_AUTHENTIC'
          ? 'likely_authentic'
          : 'inconclusive';

      setImageAnalysis({ status: 'done', data: result, error: '' });
      setForm((current) => ({
        ...current,
        ai_image_check: mapped,
      }));
    } catch (error) {
      if (error instanceof AiImageApiError && error.kind === 'aborted') return;
      if (imageAnalysisController.current !== analysisController) return;

      setImageAnalysis({
        status: 'error',
        data: null,
        error: error instanceof AiImageApiError ? error.message : 'Automatic image analysis failed. You can continue with a manual assessment.',
      });
      setForm((current) => ({ ...current, ai_image_check: 'not_run' }));
    } finally {
      if (imageAnalysisController.current === analysisController) {
        imageAnalysisController.current = null;
      }
    }
  };

  const removeFile = () => {
    imageAnalysisController.current?.abort();
    imageAnalysisController.current = null;
    setAttachment(null);
    setImageAnalysis({ status: 'idle', data: null, error: '' });
    setAttachError('');
    setAttachNote('');
    setForm((current) => ({ ...current, ai_image_check: 'not_run' }));
  };

  const reset = () => {

    controller.current?.abort();

    setForm(EMPTY_FORM);

    setFormError('');

    removeFile();

    setRun({ status: 'idle', data: null, error: '', notice: '' });

  };



  const viewEntry = (entry) => {

    controller.current?.abort();

    setRun({ status: 'done', data: entry.result, error: '', notice: `Showing a saved assessment from ${formatSavedDate(entry.savedAt)}. It was scored by method v${entry.result.method_version}.` });

    scrollToResult();

  };



  const removeEntry = (id) => {

    const entries = history.filter((entry) => entry.id !== id);

    setHistory(entries);

    setHistorySaved(storeHistory(entries));

  };



  const clearHistory = () => {

    setHistory([]);

    setHistorySaved(storeHistory([]));

  };



  const applicableChecks = Object.entries(CHECKS).filter(([, check]) => check.applies(form.content_type));

  const fileMismatch =

    attachment && form.content_type && !KIND_CONTENT_TYPES[attachment.kind].includes(form.content_type)

      ? `You chose "${CONTENT_LABEL[form.content_type]}", but the attached file is ${

          attachment.kind === 'image' ? 'an image' : 'a document'

        }. Check that the content type is what you intend.`

      : '';



  return (

    <div className="verify tw-page tw-page--feature" data-theme={theme}>

      <div className="verify__shell">

        <AppTopbar current="verify" />
        <FeatureIntro featureKey="risk" />



        <form className="verify__panel" onSubmit={submit} noValidate aria-labelledby={`${baseId}-title`}>

          <div className="verify__panel-head">

            <h2 id={`${baseId}-title`} className="verify__panel-title">About the content</h2>

            <span className="verify__chip">Answers stay in this assessment</span>

          </div>

          <p className="verify__privacy">

            <span>

              Your fixed-choice answers are sent to the TrustWeave backend for scoring. An attached image is sent to the AI image analysis endpoint; documents remain in this browser. Saved assessment history stays in this browser.

            </span>

          </p>



          <div className="risk__grid">

            <Field label="Label (optional)" id={`${baseId}-title-input`} hint="Shown in your history. Up to 80 characters.">

              <input

                id={`${baseId}-title-input`}

                className="risk__text"

                type="text"

                maxLength={80}

                value={form.title}

                onChange={(event) => setField('title')(event.target.value)}

                placeholder="For example: Taxi photo from chat"

                disabled={busy}

                autoComplete="off"

              />

            </Field>

            <Field label="What kind of content is it? (required)" id={`${baseId}-type`}>

              <Select

                id={`${baseId}-type`}

                value={form.content_type}

                onChange={setField('content_type')}

                disabled={busy}

                options={[['', 'Choose…'], ...CONTENT_TYPES]}

              />

            </Field>

            <Field label="Where did it come from?" id={`${baseId}-source`}>

              <Select id={`${baseId}-source`} value={form.source} onChange={setField('source')} options={SOURCES} disabled={busy} />

            </Field>

            {QUESTIONS.map(([name, label]) => (

              <Field key={name} label={label} id={`${baseId}-${name}`}>

                <Select id={`${baseId}-${name}`} value={form[name]} onChange={setField(name)} options={YES_NO} disabled={busy} />

              </Field>

            ))}

          </div>



          <UploadSection

            inputId={`${baseId}-file`}

            attachment={attachment}

            error={attachError}

            note={attachNote}

            mismatch={fileMismatch}

            busy={busy || imageAnalysis.status === 'analysing'}

            analysisState={imageAnalysis.status}

            analysisResult={imageAnalysis.data}

            analysisError={imageAnalysis.error}

            onChoose={chooseFiles}

            onRemove={removeFile}

          />



          <h3 className="risk__h3">Results from TrustWeave checks (optional)</h3>

          {form.content_type === '' ? (

            <p className="risk__muted">Choose the content type to see which checks apply.</p>

          ) : (

            <>

              <p className="risk__muted">

                Run a check first, then enter its result. Leave it as not checked if you have not run it. Detector results

                are only as reliable as the detectors.

              </p>

              <div className="risk__grid">

                {applicableChecks.map(([key, check]) => (

                  <Field key={key} label={check.label} id={`${baseId}-${key}`}>

                   <Select
  id={`${baseId}-${key}`}
  value={form[key]}
  onChange={setField(key)}
  options={check.options}
  disabled={busy}
/>
                    <Link className="risk__link" to={check.link[0]}>

                      {check.link[1]}

                    </Link>

                  </Field>

                ))}

              </div>

            </>

          )}



          {formError && (

            <p className="verify__message verify__message--error" role="alert">

              {formError}

            </p>

          )}

          <div className="risk__actions">

            <button type="submit" className="verify__btn verify__btn--primary" disabled={busy}>

              {busy ? 'Assessing…' : 'Assess risk'}

            </button>

            <button type="button" className="verify__btn" onClick={reset} disabled={busy}>

              Reset

            </button>

          </div>

          {run.status === 'error' && (

            <p className="verify__message verify__message--error" role="alert">

              {run.error}

            </p>

          )}

        </form>



        <div ref={resultRef} aria-live="polite">

          {run.status === 'idle' && (

            <section className="verify__panel risk__placeholder">

              <p className="risk__empty">

                No assessment yet. Choose the content type, answer what you know, and select <strong>Assess risk</strong>. The

                score, the risks that matched, the unknowns and the recommended actions will appear here.

              </p>

            </section>

          )}

          {run.status === 'busy' && (

            <section className="verify__panel risk__placeholder" role="status">

              <p className="risk__empty">Assessing…</p>

            </section>

          )}

          {run.status === 'done' && run.data && <Result data={run.data} notice={run.notice} />}

        </div>



        <section className="verify__panel" aria-labelledby={`${baseId}-history`}>

          <div className="verify__panel-head">

            <h2 id={`${baseId}-history`} className="verify__panel-title">Assessment history</h2>

            <span className="verify__chip">This browser only</span>

          </div>

          {!historySaved && (

            <p className="verify__message verify__message--warn" role="note">

              This browser blocked saving history, so recent assessments will be lost when you leave the page.

            </p>

          )}

          {history.length === 0 ? (

            <p className="risk__empty">No saved assessments yet. Each assessment you run is saved here, newest first (up to {HISTORY_LIMIT}).</p>

          ) : (

            <>

              <ul className="risk__history">

                {history.map((entry) => (

                  <li key={entry.id}>

                    <div className="risk__history-main">

                      <strong>{entry.result.title || CONTENT_LABEL[entry.result.content_type] || 'Content'}</strong>

                      <span className="risk__muted">{formatSavedDate(entry.savedAt)}</span>

                    </div>

                    <Badge level={entry.result.level}>

                      {entry.result.score} &middot; {entry.result.level_label}

                    </Badge>

                    <button type="button" className="verify__btn verify__btn--small" onClick={() => viewEntry(entry)}>

                      View

                    </button>

                    <button type="button" className="verify__btn verify__btn--small" onClick={() => removeEntry(entry.id)}>

                      Delete

                    </button>

                  </li>

                ))}

              </ul>

              <button type="button" className="verify__btn verify__btn--small" onClick={clearHistory}>

                Clear all history

              </button>

            </>

          )}

        </section>



        <MethodPanel />

        <RelatedTools featureKey="risk" />

      </div>

    </div>

  );

}