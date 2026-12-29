import { Link } from 'react-router-dom';
import { useEffect, useId, useRef, useState } from 'react';
import {
  VoiceApiError,
  VOICE_EXTENSIONS,
  MAX_VOICE_BYTES,
  analyzeVoice,
  checkVoiceFile,
  fetchVoiceHealth,
  isVoiceReady,
} from '../api/voice';
import { formatBytes } from '../utils/formatters';
import './VoiceCheck.css';

// VoiceGuard voice check. The audio is uploaded to the TrustWeave backend, which analyses it with the AASIST model.
// Everything shown comes from that server's response.
//
// The prediction is the model's score comparison, never a verdict on who is speaking. The headline is a LIKELY
// conclusion (SPOOF -> likely AI-generated / synthetic, BONAFIDE -> likely original / genuine human voice), always
// shown with the statement that it is a model prediction and not absolute proof, and with the limits.

const MAX_LABEL = `${MAX_VOICE_BYTES / (1024 * 1024)} MB`;
const ACCEPT = [
  ...VOICE_EXTENSIONS,
  'audio/*',
  'video/mp4',
  'video/webm',
  '.mkv',
  '.3gp'
].join(',');

const OUTCOMES = {
  BONAFIDE: { tone: 'clear', label: 'BONAFIDE', conclusion: 'LIKELY ORIGINAL / GENUINE HUMAN VOICE' },
  SPOOF: { tone: 'warn', label: 'SPOOF', conclusion: 'LIKELY AI-GENERATED / SYNTHETIC VOICE' },
};

const percent = (score) => `${(score * 100).toFixed(2)}%`;
const seconds = (value) => (Number.isFinite(value) ? `${value.toFixed(2)} s` : null);

const FALLBACK_MESSAGES = {
  BONAFIDE: 'The model scored this clip as more likely bona fide, meaning genuine human speech. This is a model score, not proof that the recording is genuine.',
  SPOOF: 'The model scored this clip as more likely spoofed, meaning synthetic or manipulated speech. This is a model score, not proof that the recording is fake.',
};

function ServerStatus({ health, onRetry }) {
  if (health.state === 'checking') {
    return <p className="voice__status voice__status--neutral">Checking the voice analysis service…</p>;
  }
  if (health.state === 'offline') {
    return (
      <p className="voice__status voice__status--bad" role="alert">
        {health.message}{' '}
        <button type="button" className="voice__link" onClick={onRetry}>
          Check again
        </button>
      </p>
    );
  }
  const info = health.data;
  if (!isVoiceReady(info)) {
    const starting = String(info.status).toLowerCase() === 'starting';
    const reason = info.reason || info.message;
    return (
      <p className="voice__status voice__status--bad" role="alert">
        {starting ? 'The voice model is still starting.' : 'The voice model is not available.'}
        {reason ? ` ${reason}` : ''}{' '}
        <button type="button" className="voice__link" onClick={onRetry}>
          Check again
        </button>
      </p>
    );
  }
  const parts = [info.model, info.device_name || info.device].filter(Boolean);
  return (
    <p className="voice__status voice__status--ok">
      VoiceGuard online{parts.length > 0 ? ` · ${parts.join(' · ')}` : ''}
    </p>
  );
}

function Result({ data, fileName }) {
  const outcome = OUTCOMES[data.prediction];
  const limits = Array.isArray(data.limitations) ? data.limitations.filter((item) => typeof item === 'string') : [];
  return (
    <section className="verify__panel voice__result" aria-label="VoiceGuard result">
      <div className={`voice__verdict voice__verdict--${outcome.tone}`} role="status">
        <p className="voice__kicker">
          Model prediction: <strong>{outcome.label}</strong>
        </p>
        <p className="voice__prediction">{outcome.conclusion}</p>
        <p className="voice__sentence">This is a model prediction, not absolute proof. It can be wrong.</p>
        <p className="voice__message">{data.message || FALLBACK_MESSAGES[data.prediction]}</p>
      </div>
      {typeof data.save_message === 'string' && data.save_message && (
        <p className={`verify__message ${data.saved_to_history ? 'verify__message--info' : 'imgan__notsaved'}`} role="status">
          {data.save_message}{' '}
          {data.saved_to_history ? (
            <Link to="/dashboard#recent-verifications">View history</Link>
          ) : (
            data.save_status === 'not_logged_in' && <Link to="/login">Log in</Link>
          )}
        </p>
      )}

      <div className="voice__scores">
        <div className="voice__score">
          <span className="voice__score-label">Bona fide score</span>
          <strong className="voice__score-value">{data.bonafide_score.toFixed(4)}</strong>
          <span className="voice__score-sub">
  {percent(data.bonafide_score)}
</span>

<p className="voice__score-explanation">
  This score represents how strongly the model matches genuine human speech.
  A higher score means the model favours the genuine-voice class.
</p>
          <div className="voice__bar" aria-hidden="true">
            <span style={{ width: `${data.bonafide_score * 100}%` }} />
          </div>
        </div>
        <div className="voice__score">
          <span className="voice__score-label">Spoof score</span>
          <strong className="voice__score-value">{data.spoof_score.toFixed(4)}</strong>
          <span className="voice__score-sub">
  {percent(data.spoof_score)}
</span>

<p className="voice__score-explanation">
  This score represents how strongly the model matches synthetic or manipulated
  speech. A higher score means the model favours the spoof class.
</p>
          <div className="voice__bar voice__bar--spoof" aria-hidden="true">
            <span style={{ width: `${data.spoof_score * 100}%` }} />
          </div>
        </div>
      </div>
      <p className="voice__scorenote">
        The two scores add up to 1. They compare the two classes inside the model; they are not a probability that the
        recording is real or fake.
      </p>

      <dl className="voice__facts">
        <div>
          <dt>Model</dt>
          <dd>{data.model || '—'}</dd>
        </div>
        <div>
          <dt>Device</dt>
          <dd>
            {data.device_name && data.device ? `${data.device_name} (${data.device})` : data.device_name || data.device || '—'}
          </dd>
        </div>
        <div>
          <dt>File</dt>
          <dd>{data.filename || fileName}</dd>
        </div>
        {seconds(data.duration_seconds) && (
          <div>
            <dt>Length</dt>
            <dd>{seconds(data.duration_seconds)}</dd>
          </div>
        )}
        {seconds(data.analysed_seconds) && (
          <div>
            <dt>Analysed</dt>
            <dd>
              {seconds(data.analysed_seconds)}
              {data.clip_was_repeated ? ' (the short clip was repeated to fill the model input)' : ' (first part of the file)'}
            </dd>
          </div>
        )}
      </dl>

      {limits.length > 0 && (
        <>
          <p className="voice__limits-title">Please keep in mind</p>
          <ul className="voice__limits">
            {limits.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default function VoiceCheck() {
  const inputId = useId();
  const [file, setFile] = useState(null);
  const [health, setHealth] = useState({ state: 'checking' });
  const [run, setRun] = useState({ status: 'idle', data: null, error: '' });
  const controller = useRef(null);

  const problem = checkVoiceFile(file);
  const busy = run.status === 'busy';
  const serverReady = health.state === 'online' && isVoiceReady(health.data);

  const requestHealth = () =>
    fetchVoiceHealth()
      .then((data) => setHealth({ state: 'online', data }))
      .catch((error) =>
        setHealth({ state: 'offline', message: error instanceof VoiceApiError ? error.message : 'The VoiceGuard server could not be checked.' }),
      );

  const checkServer = () => {
    setHealth({ state: 'checking' });
    requestHealth();
  };

  // The first check starts in the 'checking' state already, so only the request is needed here.
  useEffect(() => {
    requestHealth();
    return () => controller.current?.abort();
  }, []);

  const analyse = async () => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    setRun({ status: 'busy', data: null, error: '' });
    try {
      const data = await analyzeVoice(file, current.signal);
      setRun({ status: 'done', data, error: '', fileName: file.name });
    } catch (error) {
      if (error instanceof VoiceApiError && error.kind === 'aborted') return;
      if (error instanceof VoiceApiError && error.kind === 'offline') checkServer();
      setRun({
        status: 'error',
        data: null,
        error: error instanceof VoiceApiError ? error.message : 'Something went wrong. Please try again.',
      });
    }
  };

  return (
    <div className="imgan">
      <section className="verify__panel" aria-labelledby="voice-title">
        <div className="verify__panel-head">
          <h2 id="voice-title" className="verify__panel-title">
            VoiceGuard voice check
          </h2>
        </div>
        <p className="imgan__note">
          Checks whether a voice recording is more likely genuine speech or synthetic (deepfake) speech, using the AASIST
          model. It gives two scores and never a certain answer.
        </p>
        <p className="verify__privacy">
          <span>
            The recording is sent to the TrustWeave backend for one analysis. It is not added to your history.
          </span>
        </p>

        <ServerStatus health={health} onRetry={checkServer} />

        <p className="verify__label" id={`${inputId}-label`}>
          Audio file
        </p>
        <div className={`voice__picker${file && !problem ? ' voice__picker--filled' : ''}`}>
          <input
            id={inputId}
            className="voice__file-input"
            type="file"
            name="voice_audio"
            accept={ACCEPT}
            disabled={busy}
            aria-labelledby={`${inputId}-label`}
            onChange={(event) => {
              controller.current?.abort();
              setFile(event.target.files && event.target.files[0] ? event.target.files[0] : null);
              setRun({ status: 'idle', data: null, error: '' });
            }}
          />
          <label htmlFor={inputId} className="voice__browse">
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
            {file ? 'Change audio' : 'Choose audio'}
          </label>
          <span className="voice__file-name">
            {file ? (
              <>
                <strong>{file.name}</strong> &middot; {formatBytes(file.size)}
              </>
            ) : (
              'No file chosen'
            )}
          </span>
        </div>
        {problem && (
          <p className="verify__message verify__message--error" role="alert">
            {problem}
          </p>
        )}
        <p className="imgan__hint">
  WAV, MP3, OGG, OPUS, M4A, AAC, FLAC and other supported formats. Maximum
  {` ${MAX_LABEL}`}. Only approximately the first 4 seconds are analysed.
</p>

        <button
          type="button"
          className="verify__btn verify__btn--primary"
          disabled={!file || Boolean(problem) || busy || !serverReady}
          onClick={analyse}
        >
          {busy ? 'Analysing…' : 'Analyse voice'}
        </button>
        {busy && (
          <p className="voice__busy" role="status" aria-live="polite">
            Uploading and analysing. The first analysis after the server starts can take a little longer.
          </p>
        )}
        {run.status === 'error' && (
          <p className="verify__message verify__message--error" role="alert">
            {run.error}
          </p>
        )}
      </section>

      {run.status === 'done' && run.data && <Result data={run.data} fileName={run.fileName} />}
    </div>
  );
}