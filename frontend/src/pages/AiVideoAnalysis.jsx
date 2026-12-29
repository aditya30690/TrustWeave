import { Link } from 'react-router-dom';
import { useEffect, useId, useRef, useState } from 'react';


import { useTheme } from '../theme/theme';

import { formatBytes } from '../utils/formatters';

import {
  AI_VIDEO_EXTENSIONS,
  AI_VIDEO_FRAMES,
  MAX_AI_VIDEO_BYTES,
  MAX_AI_VIDEO_SECONDS,
  AiVideoApiError,
  analyzeAiVideo,
  checkAiVideoDuration,
  checkAiVideoFile,
  fetchAiVideoHealth,
  isAiVideoReady,
  readFrameDetectors,
  readVideoDurationSeconds,
} from '../api/aiVideo';

import './Verify.css'; // shared page shell, tokens and buttons

import './AiImageAnalysis.css'; // the aiimg__* classes are reused here so both pages look the same

// AI video detection. The video is uploaded to the TrustWeave backend, which takes a few evenly spaced frames and
// checks each one with the same three image detectors as AI image detection. Everything shown comes from that
// response. The result is always a model estimate about a few still frames, never proof about the video, and it is
// shown together with its limits. The page never says that a video is authentic.

const MAX_LABEL = `${MAX_AI_VIDEO_BYTES / (1024 * 1024)} MB`;
import AppTopbar from '../features/AppTopbar.jsx';
import FeatureIntro from '../features/FeatureIntro.jsx';
import RelatedTools from '../features/RelatedTools.jsx';
import './Verify.css';
import '../features/features.css';
const ACCEPT = [...AI_VIDEO_EXTENSIONS, 'video/mp4', 'video/webm'].join(',');

const FRAME_LABELS = {
  LIKELY_AI_GENERATED: 'Flagged as likely AI-generated',
  LIKELY_AUTHENTIC: 'Not flagged',
  INCONCLUSIVE: 'Inconclusive',
  UNAVAILABLE: 'No detector result',
};

const DETECTOR_LABELS = {
  LIKELY_AI_GENERATED: 'AI-generated patterns detected',
  LIKELY_AUTHENTIC: 'Not flagged as AI-generated',
};

const AGREEMENT_LABELS = {
  AGREE: 'All usable detectors agree',
  DISAGREE: 'Detectors disagree',
  PARTIAL: 'Only two detectors gave a result',
  INSUFFICIENT_DATA: 'Fewer than two detectors gave a result',
};

const score = (value) => value.toFixed(4);

// 83.4 -> "1:23", used for how long a request has been running and for lengths of video.
function clock(totalSeconds) {
  const whole = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

// 1.3 -> "0:01.3": the position of a frame in the video.
function frameTime(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return 'time unknown';
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${(seconds - minutes * 60).toFixed(1).padStart(4, '0')}`;
}

function ServerStatus({ health, onRetry }) {
  if (health.state === 'checking') {
    return <p className="aiimg__status aiimg__status--neutral">Checking the video analysis service…</p>;
  }
  if (health.state === 'offline') {
    return (
      <p className="aiimg__status aiimg__status--bad" role="alert">
        {health.message}{' '}
        <button type="button" className="aiimg__link" onClick={onRetry}>
          Check again
        </button>
      </p>
    );
  }

  const info = health.data;
  if (!isAiVideoReady(info)) {
    return (
      <p className="aiimg__status aiimg__status--bad" role="alert">
        The image models used for video analysis are not installed on this server yet.
        {info.message ? ` ${info.message}` : ''}{' '}
        <button type="button" className="aiimg__link" onClick={onRetry}>
          Check again
        </button>
      </p>
    );
  }
  return (
    <p className="aiimg__status aiimg__status--ok">
      Video analysis ready
      {info.busy ? ' · another video is being analysed right now, so a new request may have to wait' : ''}
    </p>
  );
}

function FrameCard({ frame }) {
  
  const tone =
  frame.prediction === 'LIKELY_AI_GENERATED'
    ? 'warn'
    : frame.mixed_signals
      ? 'caution'
      : frame.prediction === 'LIKELY_AUTHENTIC'
        ? 'safe'
        : 'neutral';
  const detectors = readFrameDetectors(frame);
  const agreement = typeof frame.detector_agreement === 'string' ? frame.detector_agreement : null;

  return (
    <li className={`aiimg__detector aiimg__detector--${tone}`}>
      <p className="aiimg__detector-name">
        Frame {frame.position} · {frameTime(frame.timestamp_seconds)}
      </p>
      <p className="aiimg__detector-prediction">
  {frame.prediction === 'LIKELY_AI_GENERATED'
    ? '🔴 AI-GENERATED PATTERNS DETECTED'
    : frame.mixed_signals
      ? '🟡 SUSPICIOUS — DETECTORS DISAGREE'
      : frame.prediction === 'LIKELY_AUTHENTIC'
        ? '🟢 NO AI PATTERNS FLAGGED'
        : FRAME_LABELS[frame.prediction]}
</p>
      <ul className="aiimg__views">
        {detectors.map((detector) => (
          <li key={detector.key} className="aiimg__view">
            <span className="aiimg__view-name">{detector.name}</span>
            <span className="aiimg__view-score">
              {detector.available ? `AI score ${score(detector.aiScore)}` : 'Not available'}
            </span>
            <span className="aiimg__view-role">
              {detector.available ? DETECTOR_LABELS[detector.prediction] : detector.reason || 'No result'}
            </span>
          </li>
        ))}
      </ul>
      {frame.mixed_signals && (
        <p className="aiimg__detector-reason" style={{ fontWeight: 600 }}>
          Individual detector warning: {detectors.filter((d) => d.available && d.prediction === 'LIKELY_AI_GENERATED').map((d) => d.name).join(', ') || 'No detector'} flagged this frame; other available detectors did not agree. This is not proof of manipulation.
        </p>
      )}
      <p className="aiimg__detector-reason">
        Video frame number {frame.frame_index}
        {agreement ? ` · ${AGREEMENT_LABELS[agreement] || agreement}` : ''}
      </p>
    </li>
  );
}


function Result({ data, fileName }) {
  const { video, sampling, assessment, frames } = data;

  const counts = assessment.counts;

  const tone =
    counts.analysed < 3 ||
    counts.inconclusive > 0 ||
    counts.no_result > 0
      ? 'neutral'
      : counts.flagged_ai / counts.analysed >= 0.6
        ? 'warn'
        : counts.flagged_ai > 0
  ? 'possible'
  : assessment.detector_signals?.frames_with_any_ai_flag > 0
    ? 'caution'
    : 'safe';

  const limits = data.limitations.filter(
    (item) => typeof item === 'string'
  );
  return (
    <section className="verify__panel aiimg__result" aria-label="AI video analysis result">
      

      

      {(sampling.partial || sampling.notes.length > 0) && (
        <div className="aiimg__status aiimg__status--bad" role="status" style={{ marginTop: '1rem' }}>
          <strong>
            {sampling.partial ? 'Partial analysis.' : 'Please note.'} {sampling.frames_analysed} of{' '}
            {sampling.frames_requested} chosen frames produced a detector result.
          </strong>
          {sampling.notes.length > 0 && (
            <ul className="aiimg__limits">
              {sampling.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
        </div>
      )}



{/* Final video conclusion */}
<section aria-labelledby="video-conclusion-title" style={{ marginTop: '1.5rem' }}>
  <h2 id="video-conclusion-title" className="aiimg__h">
    Final Conclusion
  </h2>

  <div className={`aiimg__verdict aiimg__verdict--${tone}`}>
    <p className="aiimg__kicker">
      TrustWeave · Video Analysis Summary
    </p>

    <p className="aiimg__prediction">
      {video.duration_seconds < 2 ||
 counts.analysed < 3 ||
 counts.inconclusive > 0 ||
 counts.no_result > 0
        ? 'Uncertain — Video Too Short'
        : counts.flagged_ai / counts.analysed >= 0.6
          ? 'Likely AI-Generated Visual Content'
          : counts.flagged_ai > 0
            ? 'Possible AI-Generated Content'
            : assessment.detector_signals?.frames_with_any_ai_flag > 0
              ? 'Possibly Original — Some AI Warning Signs'
              : 'No Strong AI-Generated Patterns Detected'}
    </p>

    <p className="aiimg__message">
  {video.duration_seconds < 2
    ? 'This video is too short for a reliable conclusion. Some AI warning signs may be present, but the available evidence cannot confirm whether the video is AI-generated or manipulated.'
    : counts.flagged_ai > 0
      ? 'Some sampled frames show AI-generated patterns. This may indicate AI-generated or edited content, but the type of manipulation cannot be determined.'
      : assessment.detector_signals?.frames_with_any_ai_flag > 0
        ? 'Most detectors did not flag the sampled frames, but some suspicious patterns were found. AI editing cannot be ruled out.'
        : 'No strong AI-generation signals were found in the sampled frames. This does not confirm that the video is fully original.'}
</p>

    <p className="aiimg__sentence">
      {counts.analysed} frames analysed · {counts.flagged_ai} majority AI flags.
    </p>

    <p className="aiimg__hint">
      This result is an AI-based estimate, not proof of authenticity or manipulation.
    </p>
  </div>


   <h3 className="aiimg__h">Independent Detector Summary</h3>
  <dl className="aiimg__facts">
    {[
      ['Detectra-OpenFake', 'detectra'],
      ['Smaug', 'smaug'],
      ['UnivFD', 'univfd']
    ].map(([name, key]) => (
      <div key={key}>
        <dt>{name}</dt>
        <dd>
          {assessment.detector_signals?.per_detector_flagged?.[key] ?? 'Unavailable'}
          {' '}individual AI flags
        </dd>
      </div>
    ))}
  </dl>

  <h3 className="aiimg__h">Detector Agreement</h3>

  <p className="aiimg__hint">
    {assessment.detector_signals
      ? `${assessment.detector_signals.frames_with_disagreement} of ${frames.length} sampled frames showed detector disagreement.`
      : 'Detailed detector disagreement counts are unavailable.'}
    {' '}Individual detector scores are not combined into a
    single AI probability.
  </p>

  <h3 className="aiimg__h">Final Interpretation</h3>

  <p className="aiimg__hint">
    {counts.flagged_ai > 0
      ? 'Some sampled frames contain visual patterns that multiple detectors associate with AI-generated images. This warrants further review but does not establish that the entire video is synthetic or manipulated.'
      : assessment.detector_signals?.frames_with_any_ai_flag > 0
        ? 'At least one detector identified suspicious visual patterns, but no sampled frame received a majority AI flag. The evidence is mixed and further review is recommended.'
        : 'No sampled frame received a majority AI flag. This does not establish that the video is authentic or free from manipulation.'}
  </p>

  <p className="aiimg__hint">
    This analysis cannot reliably identify face swaps, voice
    cloning, lip-sync manipulation or edits occurring between
    sampled frames. Independent verification is recommended
    when authenticity matters.
  </p>

  {video.duration_seconds < 2 && (
    <p className="aiimg__status aiimg__status--neutral" role="status">
      Very short video — limited evidence. The available frames
      cover only a brief moment and may not represent the
      video's overall content.
    </p>
  )}
</section>


{data.deepguard && (
  <section aria-labelledby="deepguard-title" style={{ marginTop: '1.5rem' }}>
    <h2 id="deepguard-title" className="aiimg__h">
      DeepGuard Face Analysis
    </h2>

    <p className="aiimg__hint">
      Independent face-deepfake analysis. This result does not change
      the existing three-detector majority vote.
    </p>

    <dl className="aiimg__facts">
      <div>
        <dt>Status</dt>
        <dd>{data.deepguard.label}</dd>
      </div>

      <div>
        <dt>Usable face frames</dt>
        <dd>
          {data.deepguard.faces_analyzed ?? 0} of{' '}
          {data.deepguard.frames_requested ?? 'unknown'}
        </dd>
      </div>

      {typeof data.deepguard.fake_score === 'number' && (
        <div>
          <dt>DeepGuard fake score</dt>
          <dd>{data.deepguard.fake_score.toFixed(4)}</dd>
        </div>
      )}

      {typeof data.deepguard.frames_flagged === 'number' && (
        <div>
          <dt>Face frames flagged</dt>
          <dd>{data.deepguard.frames_flagged}</dd>
        </div>
      )}
    </dl>

    <p className="aiimg__hint">{data.deepguard.message}</p>
    <p className="aiimg__hint">
      A low model score does not establish that a video is authentic.
      Face detection may fail on small, blurred or partially visible faces.
    </p>
  </section>
)}


      <h2 className="aiimg__h">Frame counts</h2>
      <dl className="aiimg__facts">
        <div>
          <dt>Frames analysed</dt>
          <dd>
            {counts.analysed} of {sampling.frames_requested} chosen
          </dd>
        </div>
        <div>
          <dt>Flagged as likely AI-generated</dt>
          <dd>{counts.flagged_ai}</dd>
        </div>
        <div>
          <dt>Not flagged</dt>
          <dd>{counts.not_flagged}</dd>
        </div>
        <div>
          <dt>Inconclusive</dt>
          <dd>{counts.inconclusive}</dd>
        </div>
        {counts.no_result > 0 && (
          <div>
            <dt>No detector result</dt>
            <dd>{counts.no_result}</dd>
          </div>
        )}
      </dl>

      <details className="aiimg__c2pa-info">
        <summary>How the assessment is worked out</summary>
        <p>{assessment.method}</p>
      </details>

      <h2 className="aiimg__h">Frame by frame</h2>
      <p className="aiimg__hint">
        Each frame is checked on its own by three independent detectors. Scores are model outputs, not calibrated
        probabilities, and are not combined. A frame is flagged only when at least two detectors agree.
      </p>
      <ul
        className="aiimg__detector-grid"
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 22rem), 1fr))' }}
      >
        {frames.map((frame) => (
          <FrameCard key={frame.position} frame={frame} />
        ))}
      </ul>

      <h2 className="aiimg__h">Video</h2>
      <dl className="aiimg__facts">
        <div>
          <dt>File</dt>
          <dd>{data.filename || fileName}</dd>
        </div>
        <div>
          <dt>Format and picture</dt>
          <dd>
            {video.container.toUpperCase()} · {video.width} × {video.height} px
          </dd>
        </div>
        <div>
          <dt>Length</dt>
          <dd>
            {video.duration_seconds} s
            {video.fps ? ` · ${video.fps} frames per second` : ''}
          </dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{formatBytes(video.file_size_bytes)}</dd>
        </div>
        {typeof data.elapsed_seconds === 'number' && (
          <div>
            <dt>Server analysis time</dt>
            <dd>{clock(data.elapsed_seconds)}</dd>
          </div>
        )}
        {typeof video.sha256 === 'string' && (
          <div>
            <dt>SHA-256 of the uploaded file</dt>
            <dd>
              <code>{video.sha256}</code>
            </dd>
          </div>
        )}
      </dl>
      {typeof data.save_message === 'string' && data.save_message && (
        <p className="aiimg__hint" role="status">
          {data.save_message}{' '}
          {data.saved_to_history ? (
            <Link to="/dashboard#recent-verifications">View history</Link>
          ) : (
            data.save_status === 'not_logged_in' && <Link to="/login">Log in</Link>
          )}
        </p>
      )}

      {limits.length > 0 && (
        <>
          <h2 className="aiimg__h">Please keep in mind</h2>
          <ul className="aiimg__limits">
            {limits.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default function AiVideoAnalysis() {
  const { theme } = useTheme();
  const inputId = useId();

  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState({ file: null, url: '' });
  // seconds as the browser reports them for `file`, or null when unknown (a result for an older file is ignored)
  const [durationFor, setDurationFor] = useState({ file: null, seconds: null });
  const duration = durationFor.file === file ? durationFor.seconds : null;
  const [health, setHealth] = useState({ state: 'checking' });
  const [run, setRun] = useState({ status: 'idle', data: null, error: '', fileName: '', cancelled: false });
  const [phase, setPhase] = useState({ name: 'uploading', percent: 0 });
  const [elapsed, setElapsed] = useState(0);
  const [useDeepGuard, setUseDeepGuard] = useState(false);

  const controller = useRef(null);
  const startedAt = useRef(0);

  const fileProblem = checkAiVideoFile(file);
  const problem = fileProblem || (file ? checkAiVideoDuration(duration) : '');
  const busy = run.status === 'busy';
  const serverReady = health.state === 'online' && isAiVideoReady(health.data);

  const requestHealth = () =>
    fetchAiVideoHealth()
      .then((data) => setHealth({ state: 'online', data }))
      .catch((error) =>
        setHealth({
          state: 'offline',
          message: error instanceof AiVideoApiError ? error.message : 'The video analysis service could not be checked.',
        }),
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

  // A preview made in the browser from the chosen file. It is never uploaded separately.
  // The object URL is an external resource, created and released with the chosen file.
  useEffect(() => {
    if (!file || fileProblem) return undefined;
    const url = URL.createObjectURL(file);
    setPreview({ file, url }); // eslint-disable-line react-hooks/set-state-in-effect
    return () => URL.revokeObjectURL(url);
  }, [file, fileProblem]);
  const previewUrl = preview.file === file && !fileProblem ? preview.url : '';

  // Asks the browser how long the video is, so one that is too long is refused before it is uploaded. When the
  // browser cannot tell, nothing is assumed: the server checks the length itself.
  useEffect(() => {
    if (!file || fileProblem) return undefined;
    let current = true;
    readVideoDurationSeconds(file).then((seconds) => {
      if (current) setDurationFor({ file, seconds });
    });
    return () => {
      current = false;
    };
  }, [file, fileProblem]);

  // Real elapsed time while a request is running. It is a clock, not a progress estimate.
  useEffect(() => {
    if (!busy) return undefined;
    const timer = setInterval(() => setElapsed((Date.now() - startedAt.current) / 1000), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const analyse = async () => {
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    startedAt.current = Date.now();
    setElapsed(0);
    setPhase({ name: 'uploading', percent: 0 });
    setRun({ status: 'busy', data: null, error: '', fileName: '', cancelled: false });

    try {
      const data = await analyzeAiVideo(file, {
        deepguard: useDeepGuard,
        signal: current.signal,
        onProgress: ({ phase: name, percent }) => {
          if (controller.current === current) setPhase({ name, percent });
        },
      });
      if (controller.current !== current) return;
      setRun({ status: 'done', data, error: '', fileName: file.name, cancelled: false });
    } catch (error) {
      if (controller.current !== current) return; // cancelled, cleared or replaced meanwhile
      if (error instanceof AiVideoApiError && error.kind === 'aborted') return;
      if (error instanceof AiVideoApiError && error.kind === 'offline') checkServer();
      setRun({
        status: 'error',
        data: null,
        error: error instanceof AiVideoApiError ? error.message : 'Something went wrong. Please try again.',
        fileName: '',
        cancelled: false,
      });
    }
  };

  const cancel = () => {
    const wasProcessing = phase.name === 'processing';
    controller.current?.abort();
    controller.current = null;
    setRun({ status: 'idle', data: null, error: '', fileName: '', cancelled: wasProcessing ? 'processing' : 'upload' });
    checkServer();
  };

  const clear = () => {
    controller.current?.abort();
    controller.current = null;
    setFile(null);
    setRun({ status: 'idle', data: null, error: '', fileName: '', cancelled: false });
  };

  return (
    <div className="verify tw-page tw-page--feature" data-theme={theme}>
      <div className="verify__shell">
        <AppTopbar current="verify" />
        <FeatureIntro featureKey="ai-video" />

        <section className="verify__panel" aria-labelledby="aivid-title">
          <div className="verify__panel-head">
            <h2 id="aivid-title" className="verify__panel-title">
              Video to analyse
            </h2>
            <span className="verify__chip">
              Max {MAX_LABEL} · {MAX_AI_VIDEO_SECONDS} s
            </span>
          </div>

          <p className="verify__privacy">
            <span>
              The video is sent to the TrustWeave backend for one analysis, using models that run on that server. It is
              not sent to any outside AI service. The video is deleted from the server when the analysis ends, and the
              result is not added to your history.
            </span>
          </p>

          <ServerStatus health={health} onRetry={checkServer} />

          <p className="verify__label" id={`${inputId}-label`}>
            Video file
          </p>
          <div className={`aiimg__picker${file && !problem ? ' aiimg__picker--filled' : ''}`}>
            <input
              id={inputId}
              className="aiimg__file-input"
              type="file"
              name="ai_video"
              accept={ACCEPT}
              disabled={busy}
              aria-labelledby={`${inputId}-label`}
              onChange={(event) => {
                controller.current?.abort();
                controller.current = null;
                setFile(event.target.files && event.target.files[0] ? event.target.files[0] : null);
                setRun({ status: 'idle', data: null, error: '', fileName: '', cancelled: false });
                event.target.value = ''; // allows choosing the same file again after clearing
              }}
            />
            <label htmlFor={inputId} className="aiimg__browse">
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
              {file ? 'Change video' : 'Choose video'}
            </label>
            <span className="aiimg__file-name">
              {file ? (
                <>
                  <strong>{file.name}</strong> &middot; {formatBytes(file.size)}
                  {duration ? ` · ${clock(duration)} long` : ''}
                </>
              ) : (
                'No file chosen'
              )}
            </span>
          </div>

          {previewUrl && file && (
            <video
              className="aiimg__preview"
              src={previewUrl}
              controls
              preload="metadata"
              aria-label={`Preview of ${file.name}`}
            />
          )}

          {problem && (
            <p className="verify__message verify__message--error" role="alert">
              {problem}
            </p>
          )}
          <p className="aiimg__hint">
            MP4 and WebM, up to {MAX_LABEL} and {MAX_AI_VIDEO_SECONDS} seconds. H.264 MP4 and VP8/VP9 WebM files work
            best.
          </p>


<div style={{ marginTop: '1rem', marginBottom: '1rem' }}>
  <label className="aiimg__hint">
    <input
      type="checkbox"
      checked={useDeepGuard}
      disabled={busy}
      onChange={(event) => setUseDeepGuard(event.target.checked)}
      style={{ marginRight: '0.5rem' }}
    />
    Enable DeepGuard face-deepfake analysis (optional)
  </label>
  <p className="aiimg__hint">
    DeepGuard checks sampled faces separately from Detectra, Smaug and UnivFD.
    It may increase processing time and can return an inconclusive result.
  </p>
</div>


          <div className="aiimg__actions">
            <button
              type="button"
              className="verify__btn verify__btn--primary"
              disabled={!file || Boolean(problem) || busy || !serverReady}
              onClick={analyse}
            >
              {busy ? 'Analysing…' : 'Analyse video'}
            </button>
            {busy ? (
              <button type="button" className="verify__btn" onClick={cancel}>
                Cancel
              </button>
            ) : (
              <button type="button" className="verify__btn" onClick={clear} disabled={!file && run.status === 'idle'}>
                Clear
              </button>
            )}
          </div>

          {busy && (
            <div className="aiimg__busy">
              <p role="status" aria-live="polite">
                {phase.name === 'uploading'
                  ? `Uploading the video… ${phase.percent}%`
                  : `Upload complete. The server is checking ${AI_VIDEO_FRAMES} frames with three detectors.`}
              </p>
              <p>
                Time elapsed: <strong>{clock(elapsed)}</strong>
              </p>
              <p className="aiimg__hint">
                This usually takes around two minutes and sometimes longer. There is no percentage for this part
                because the server reports nothing until it has finished. The first analysis after the backend starts
                can take longer while the models load.
              </p>
            </div>
          )}

          {run.cancelled && !busy && (
            <p className="aiimg__status aiimg__status--neutral" role="status" style={{ marginTop: '1rem' }}>
              {run.cancelled === 'processing'
                ? 'Cancelled. The server may keep working on the video it already received for up to a couple of minutes, so a new analysis started straight away may be told the server is busy.'
                : 'Upload cancelled before it finished.'}
            </p>
          )}

          {run.status === 'error' && (
            <p className="verify__message verify__message--error" role="alert">
              {run.error}
            </p>
          )}
        </section>

        {run.status === 'done' && run.data && <Result data={run.data} fileName={run.fileName} />}

        <RelatedTools featureKey="ai-video" />
      </div>
    </div>
  );
}
