import { useEffect, useId, useRef, useState } from 'react';


import { useTheme } from '../theme/theme';

import { formatBytes } from '../utils/formatters';

import {

  AI_IMAGE_EXTENSIONS,

  MAX_AI_IMAGE_BYTES,

  AiImageApiError,

  analyzeAiImage,
  readDetectorResults,

  checkAiImageFile,

  fetchAiImageHealth,

  isAiImageReady,

} from '../api/aiImage';

import './Verify.css'; // shared page shell, tokens and buttons

import './AiImageAnalysis.css';
import AppTopbar from '../features/AppTopbar.jsx';
import FeatureIntro from '../features/FeatureIntro.jsx';
import RelatedTools from '../features/RelatedTools.jsx';
import ForensicsReportButton from '../features/forensics/ForensicsReportButton.jsx';
import './Verify.css';
import '../features/features.css';



// AI image analysis. The image is uploaded to the TrustWeave backend, which scores it with a pretrained model that

// runs on the server. Everything shown comes from that response. The prediction is the model's score comparison,

// never proof, and it is always shown with the limits.



const MAX_LABEL = `${MAX_AI_IMAGE_BYTES / (1024 * 1024)} MB`;

const ACCEPT = [

  ...AI_IMAGE_EXTENSIONS,

  'image/*',

  '.heic',

  '.heif',

  '.avif',

  '.gif',

  '.bmp',

  '.tif',

  '.tiff'

].join(',');



const TONES = {

  LIKELY_AI_GENERATED: 'warn',

  LIKELY_AUTHENTIC: 'clear',

  INCONCLUSIVE: 'neutral',

};



const score = (value) => value.toFixed(4);



function ServerStatus({ health, onRetry }) {

  if (health.state === 'checking') {

    return <p className="aiimg__status aiimg__status--neutral">Checking the image analysis service…</p>;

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

  if (!isAiImageReady(info)) {

    return (

      <p className="aiimg__status aiimg__status--bad" role="alert">

        The image model is not installed on this server yet.

        {info.message ? ` ${info.message}` : ''}{' '}

        <button type="button" className="aiimg__link" onClick={onRetry}>

          Check again

        </button>

      </p>

    );

  }

  return <p className="aiimg__status aiimg__status--ok">Image analysis ready{info.model ? ` · ${info.model}` : ''}</p>;

}



function DetectorComparison({ data }) {
  const comparison = readDetectorResults(data);
  if (!comparison.returned) return null;

  const agreement = comparison.agreement || 'UNKNOWN';
  const agreementClass = ['AGREE', 'DISAGREE', 'PARTIAL', 'INSUFFICIENT_DATA'].includes(agreement)
    ? agreement.toLowerCase()
    : 'unknown';
  const agreementDescriptions = {
    AGREE: 'All three available detectors returned the same prediction.',
    DISAGREE: 'The three detectors returned differing predictions.',
    PARTIAL: 'Only two detectors returned usable results. The backend marked this comparison as partial.',
    INSUFFICIENT_DATA: 'Fewer than two detectors returned usable results.',
  };

  return (
    <section className="aiimg__detectors" aria-label="Independent detector comparison">
      <h2 className="aiimg__h">Independent detector results</h2>
      <p className="aiimg__hint">Each model is shown independently. Scores are model outputs, not calibrated probabilities.</p>
      <ul className="aiimg__detector-grid">
        {comparison.detectors.map((detector) => {
          const tone = !detector.available
            ? 'na'
            : detector.prediction === 'LIKELY_AI_GENERATED'
              ? 'warn'
              : detector.prediction === 'LIKELY_AUTHENTIC'
                ? 'clear'
                : 'neutral';
          const predictionLabel = !detector.available
  ? null
  : detector.key === 'univfd'
    ? detector.prediction === 'LIKELY_AI_GENERATED'
      ? 'AI-generated patterns detected'
      : detector.prediction === 'LIKELY_AUTHENTIC'
        ? 'Not flagged as AI-generated'
        : 'Inconclusive'
    : detector.prediction
      ? detector.prediction.replaceAll('_', ' ')
      : null;
          return (
            <li key={detector.key} className={`aiimg__detector aiimg__detector--${tone}`}>
              <p className="aiimg__detector-name">{detector.name}</p>
              {detector.available ? (
                <>
                  <p className="aiimg__detector-prediction">{predictionLabel}</p>
                  <p className="aiimg__detector-score-label">AI score</p>
                  <p className="aiimg__detector-score">{score(detector.aiScore)}</p>
                  {detector.key === 'univfd' && (
  <p className="aiimg__detector-reason">
    UnivFD screens for AI-generated image patterns. It does not verify
    authenticity or reliably detect edited payment screenshots,
    local alterations or composites.
  </p>
)}
                </>
              ) : (
                <>
                  <p className="aiimg__detector-na">Not available</p>
                  {detector.reason && <p className="aiimg__detector-reason">{detector.reason}</p>}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className={`aiimg__agreement aiimg__agreement--${agreementClass}`}>
        <p className="aiimg__agreement-kicker">Detector agreement</p>
        <p className="aiimg__agreement-value">{agreement}</p>
        <p className="aiimg__agreement-text">
          {agreementDescriptions[agreement] || 'Agreement information was not provided by the backend.'}
        </p>
        <p className="aiimg__agreement-note">The backend compares all three independent detector results and uses majority voting for the final prediction. Individual model scores are not combined.</p>
      </div>
    </section>
  );
}

function Result({ data, fileName, file }) {
  

  const comparison = readDetectorResults(data);

const aiVotes = comparison.detectors.filter(
  (detector) =>
    detector.available &&
    detector.prediction === 'LIKELY_AI_GENERATED'
).length;

const hasMixedSignals =
  comparison.returned &&
  comparison.agreement === 'DISAGREE' &&
  aiVotes === 1 &&
  data.prediction === 'LIKELY_AUTHENTIC';

const tone = hasMixedSignals
  ? 'caution'
  : TONES[data.prediction];

  const views = Array.isArray(data.views) ? data.views : [];

  const limits = Array.isArray(data.limitations) ? data.limitations.filter((item) => typeof item === 'string') : [];

  const image = data.image && typeof data.image === 'object' ? data.image : null;

  const c2pa = data.c2pa_verification && typeof data.c2pa_verification === 'object'

  ? data.c2pa_verification

  : null;

  const imageFacts = image

    ? [

        image.format,

        Number.isFinite(image.width) && Number.isFinite(image.height) ? `${image.width} × ${image.height} px` : null,

        formatBytes(image.file_size_bytes),

      ].filter(Boolean)

    : [];



  return (

    <section className="verify__panel aiimg__result" aria-label="AI image analysis result">

      <div className={`aiimg__verdict aiimg__verdict--${tone}`} role="status">

        <p className="aiimg__kicker">Model prediction</p>

        <p className="aiimg__prediction">
  {hasMixedSignals
    ? 'MIXED SIGNALS — POSSIBLE AI MODIFICATION'
    : data.label.toUpperCase()}
</p>

        <p className="aiimg__sentence">This is a model prediction, not absolute proof. It can be wrong.</p>

        <p className="aiimg__message">
  {hasMixedSignals
    ? 'The AI detectors disagree. At least one detector identified AI-generated patterns, but the others did not agree. Partial AI editing cannot be ruled out. This result does not confirm manipulation.'
    : data.message}
</p>
      </div>



      <div className="aiimg__scores">

        <div className="aiimg__score">

          <span className="aiimg__score-label">Detectra AI score</span>

          <strong className="aiimg__score-value">{score(data.ai_score)}</strong>

          <div className="aiimg__bar aiimg__bar--ai" aria-hidden="true">

            <span style={{ width: `${data.ai_score * 100}%` }} />

          </div>

        </div>

        <div className="aiimg__score">

          <span className="aiimg__score-label">Detectra authentic score</span>

          <strong className="aiimg__score-value">{score(data.authentic_score)}</strong>

          <div className="aiimg__bar" aria-hidden="true">

            <span style={{ width: `${data.authentic_score * 100}%` }} />

          </div>

        </div>

      </div>

      <p className="aiimg__scorenote">

        The two scores add up to 1. They compare the two classes inside the model; they are not a probability that the

        image is real or AI-generated.

      </p>

      {data.confidence_note && <p className="aiimg__note">{data.confidence_note}</p>}
      <DetectorComparison data={data} />

      <section className="aiimg__c2pa">



  <h2 className="aiimg__h">Image Origin & History</h2>



  <details className="aiimg__c2pa-info">

    <summary>What is this and why is it useful?</summary>



    <p>

      Digital Content Credentials (C2PA) work like a digital history card

      for an image. They can record information about where an image came

      from and how it was created or edited.

    </p>



    <p>

      <strong>Why is it useful?</strong> It helps users examine an image's

      recorded origin and check whether its digital credentials can be verified.

    </p>



    <p>

      <strong>Important:</strong> Valid credentials do not guarantee that

      an image is genuine, unedited or human-created. They provide

      verifiable information about its recorded history.

    </p>

  </details>



  {!c2pa ? (

    <p className="aiimg__hint">

      Image origin verification information was not returned by the backend.

    </p>

  ) : c2pa.status === 'found' ? (

    <>

      {(() => {

        const results = c2pa.validation_results || {};

        const active = results.activeManifest || {};

        const success = active.success || [];

        const informational = active.informational || [];

        const failures = active.failure || [];

        const ingredientDeltas = results.ingredientDeltas || [];

        const ingredientSuccess = ingredientDeltas.flatMap(

          (item) => item.validationDeltas?.success || []

        );

        const ingredientFailures = ingredientDeltas.flatMap(

          (item) => item.validationDeltas?.failure || []

        );



        const allFailures = [...failures, ...ingredientFailures];

        const isTrusted = allFailures.length === 0 &&

          String(c2pa.validation_state || '').toLowerCase() === 'valid';



        const explainCheck = (code) => {

          const explanations = {

            'claimSignature.insideValidity': 'The digital signature is within its validity period.',

            'claimSignature.validated': 'The digital signature passed verification.',

            'assertion.hashedURI.match': 'A recorded content reference matched successfully.',

            'assertion.dataHash.match': 'The image data matches its recorded integrity hash.',

            'ingredient.manifest.validated': 'The recorded ingredient history passed its integrity check.',

            'signingCredential.untrusted': 'The signing certificate could not be established as trusted.',

            'signingCredential.ocsp.skipped': 'An additional certificate-status check was skipped.'

          };



          return explanations[code] || code;

        };



        return (

          <>

            <p>

              <strong>Result:</strong> Digital credentials were found in this image.

            </p>



            <p>

              <strong>Verification status:</strong>{' '}

              {isTrusted

                ? 'The available credentials passed verification.'

                : 'Some verification checks need attention.'}

            </p>



            {!isTrusted && (

              <p className="aiimg__hint">

                A certificate trust issue or another validation failure was detected.

                The credentials should not be treated as fully trusted.

              </p>

            )}



            <p>

              <strong>Validation state:</strong>{' '}

              {c2pa.validation_state || 'Not provided'}

            </p>



            {c2pa.claim_generator && (

              <p>

                <strong>Created or processed using:</strong>{' '}

                {c2pa.claim_generator}

              </p>

            )}



            {c2pa.message && <p>{c2pa.message}</p>}



            <div className="aiimg__c2pa-checks">

              <strong>Verification checks</strong>



              {success.map((item, index) => (

                <p key={`success-${index}`}>

                  <span>✓</span> {explainCheck(item.code)}

                </p>

              ))}



              {ingredientSuccess.map((item, index) => (

                <p key={`ingredient-${index}`}>

                  <span>✓</span> {explainCheck(item.code)}

                </p>

              ))}



              {allFailures.map((item, index) => (

                <p key={`failure-${index}`}>

                  <span>⚠</span> {explainCheck(item.code)}

                </p>

              ))}



              {informational.map((item, index) => (

                <p key={`info-${index}`}>

                  <span>ⓘ</span> {explainCheck(item.code)}

                </p>

              ))}

            </div>



            <details>

              <summary>View advanced technical details</summary>

              <p>

                This section contains the original technical verification

                report for developers and security professionals.

              </p>

              <pre>

                {JSON.stringify(c2pa.validation_results, null, 2)}

              </pre>

            </details>

          </>

        );

      })()}

    </>

  ) : c2pa.status === 'not_found' ? (

    <>

      <p>

        <strong>Result:</strong> No digital content credentials were found

        in this image.

      </p>



      <p>

        We could not verify its recorded origin or editing history using

        digital credentials.

      </p>



      <p>

        This does not mean the image is fake or AI-generated.

        Many genuine images do not contain these credentials.

      </p>

    </>

  ) : (

    <>

      <p><strong>Result:</strong> Verification could not be completed.</p>

      <p>

        {c2pa.message || 'An error occurred while checking the image credentials.'}

      </p>

    </>

  )}



  <p className="aiimg__hint">

    Remember: Image origin verification and AI-image detection are two

    separate checks. Neither result alone proves whether an image is genuine.

  </p>

</section>



      {views.length > 0 && (

        <>

          <h2 className="aiimg__h">Consistency checks</h2>

          <p className="aiimg__hint">

            The same image is scored in a few ways. A reliable result should not flip between them.

          </p>

          <ul className="aiimg__views">

            {views.map((view) => (

              <li key={view.key} className="aiimg__view">

                <span className="aiimg__view-name">{view.description}</span>

                <span className="aiimg__view-score">AI score {Number.isFinite(view.ai_score) ? score(view.ai_score) : '—'}</span>

                <span className="aiimg__view-role">{view.used_for_decision ? 'Used for the decision' : 'Extra check only'}</span>

              </li>

            ))}

          </ul>

        </>

      )}



      <dl className="aiimg__facts">

        <div>

          <dt>Image</dt>

          <dd>{data.filename || fileName}</dd>

        </div>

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

        {imageFacts.length > 0 && (

          <div>

            <dt>Format and size</dt>

            <dd>{imageFacts.join(' · ')}</dd>

          </div>

        )}

      </dl>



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

      <ForensicsReportButton data={data} comparison={comparison} file={file} fileName={fileName} />

    </section>

  );

}



export default function AiImageAnalysis() {

  const { theme } = useTheme();

  const inputId = useId();

  const [file, setFile] = useState(null);

  const [preview, setPreview] = useState({ file: null, url: '' });

  const [health, setHealth] = useState({ state: 'checking' });

  const [run, setRun] = useState({ status: 'idle', data: null, error: '', fileName: '' });

  const controller = useRef(null);



  const problem = checkAiImageFile(file);

  const busy = run.status === 'busy';

  const serverReady = health.state === 'online' && isAiImageReady(health.data);



  const requestHealth = () =>

    fetchAiImageHealth()

      .then((data) => setHealth({ state: 'online', data }))

      .catch((error) =>

        setHealth({

          state: 'offline',

          message: error instanceof AiImageApiError ? error.message : 'The image analysis service could not be checked.',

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



  // A small preview made in the browser from the chosen file. It is never uploaded separately.

  // The object URL is an external resource, created and released with the chosen file.

  useEffect(() => {

    if (!file || problem) return undefined;

    const url = URL.createObjectURL(file);

    setPreview({ file, url }); // eslint-disable-line react-hooks/set-state-in-effect

    return () => URL.revokeObjectURL(url);

  }, [file, problem]);

  const previewUrl = preview.file === file && !problem ? preview.url : '';



  const analyse = async () => {

    controller.current?.abort();

    const current = new AbortController();

    controller.current = current;

    setRun({ status: 'busy', data: null, error: '', fileName: '' });

    try {

      const data = await analyzeAiImage(file, current.signal);

      setRun({ status: 'done', data, error: '', fileName: file.name, file }); // the analysed file, for the forensics report

    } catch (error) {

      if (error instanceof AiImageApiError && error.kind === 'aborted') return;

      if (error instanceof AiImageApiError && error.kind === 'offline') checkServer();

      setRun({

        status: 'error',

        data: null,

        error: error instanceof AiImageApiError ? error.message : 'Something went wrong. Please try again.',

        fileName: '',

      });

    }

  };



  const clear = () => {

    controller.current?.abort();

    setFile(null);


    setRun({ status: 'idle', data: null, error: '', fileName: '' });

  };



  return (

    <div className="verify tw-page tw-page--feature" data-theme={theme}>

      <div className="verify__shell">

        <AppTopbar current="verify" />
        <FeatureIntro featureKey="ai-image" />



        <section className="verify__panel" aria-labelledby="aiimg-title">

          <div className="verify__panel-head">

            <h2 id="aiimg-title" className="verify__panel-title">

              Image to analyse

            </h2>

            <span className="verify__chip">Max {MAX_LABEL}</span>

          </div>

          <p className="verify__privacy">

            <span>

              The image is sent to the TrustWeave backend for one analysis, using a model that runs on that server. It is

              not sent to any outside AI service and is not added to your history.

            </span>

          </p>



          <ServerStatus health={health} onRetry={checkServer} />



          <p className="verify__label" id={`${inputId}-label`}>

            Image file

          </p>

          <div className={`aiimg__picker${file && !problem ? ' aiimg__picker--filled' : ''}`}>

            <input

              id={inputId}

              className="aiimg__file-input"

              type="file"

              name="ai_image"

              accept={ACCEPT}

              disabled={busy}

              aria-labelledby={`${inputId}-label`}

              onChange={(event) => {

                controller.current?.abort();

                setFile(event.target.files && event.target.files[0] ? event.target.files[0] : null);

                setRun({ status: 'idle', data: null, error: '', fileName: '' });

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

              {file ? 'Change image' : 'Choose image'}

            </label>

            <span className="aiimg__file-name">

              {file ? (

                <>

                  <strong>{file.name}</strong> &middot; {formatBytes(file.size)}

                </>

              ) : (

                'No file chosen'

              )}

            </span>

          </div>

          {previewUrl && file && (

            <img className="aiimg__preview" src={previewUrl} alt={`Preview of ${file.name}`} />

          )}

          {problem && (

            <p className="verify__message verify__message--error" role="alert">

              {problem}

            </p>

          )}

          <p className="aiimg__hint">JPG, JPEG, PNG, WebP, HEIC, HEIF, AVIF, GIF, BMP and TIFF, up to {MAX_LABEL}.</p>



          <div className="aiimg__actions">

            <button

              type="button"

              className="verify__btn verify__btn--primary"

              disabled={!file || Boolean(problem) || busy || !serverReady}

              onClick={analyse}

            >

              {busy ? 'Analysing…' : 'Analyse image'}

            </button>

            <button type="button" className="verify__btn" onClick={clear} disabled={busy || (!file && run.status === 'idle')}>

              Clear

            </button>

          </div>

          {busy && (

            <p className="aiimg__busy" role="status" aria-live="polite">

              Uploading and analysing. The first analysis after the backend starts can take longer while the model loads.

            </p>

          )}

          {run.status === 'error' && (

            <p className="verify__message verify__message--error" role="alert">

              {run.error}

            </p>

          )}

        </section>



        {run.status === 'done' && run.data && <Result data={run.data} fileName={run.fileName} file={run.file} />}

        <RelatedTools featureKey="ai-image" />

      </div>

    </div>

  );

}