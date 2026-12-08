import { useId, useState } from 'react';
import { PAYMENT_MIME_TYPES, MAX_IMAGE_BYTES, analyzePaymentScreenshot } from '../api/verification';
import { formatBytes } from '../utils/formatters';
import { Progress, RequestError } from './ImageAnalysis';
import { useRequest } from '../hooks/useRequest.js';
import './ImageAnalysis.css';
import './PaymentCheck.css';

// Payment screenshot check. The screenshot is uploaded to the TrustWeave server for one analysis
// (rule-based, no trained model) and is not stored. The result can never confirm that a payment happened.
//
// The conclusion is chosen from the backend's `assessment.status`:
//   no_warnings_found -> "No obvious signs of manipulation detected."
//   warnings_found    -> "Potentially manipulated screenshot detected."
//   inconclusive      -> "Unable to determine screenshot authenticity."
// Anything else (or a missing field) is treated as inconclusive. For an inconclusive result the heuristic score, the
// risk level and the score meter are not shown at all, because a score of 0 there only means "nothing could be
// checked". No percentage of "real" or "fake" is ever shown.

const MAX_LABEL = `${MAX_IMAGE_BYTES / (1024 * 1024)} MB`;


const OUTCOMES = {
  no_warnings_found: {
    tone: 'clear',
    label: 'No rule warnings',
    sentence: 'No contradictions found by payment rules. Image authenticity has not been verified.',
    levelNote: 'The rules found no clear inconsistencies in the readable fields. This does not rule out image manipulation.',
  },

  warnings_found: {
    tone: 'warn',
    label: 'Payment-rule warnings found',
    sentence: 'The payment rules found inconsistencies that need verification.',
    levelNote: 'Verify the payment independently before acting.',
  },

  inconclusive: {
    tone: 'neutral',
    label: 'INCONCLUSIVE',
    sentence: 'There is not enough reliable information to assess the transaction.',
    levelNote: '',
  },
};


const SAFETY_NOTICE =
  'A screenshot cannot confirm that money was transferred. Confirm the payment in your own bank or UPI app.';

const REFERENCE_KINDS = {
  upi_reference: 'UPI reference',
  utr: 'UTR',
  transaction_id: 'Transaction ID',
  bank_reference: 'Bank reference',
  order_id: 'Order ID',
};

/* ------------------------------------------------------------------ helpers */

// The server response is checked before use, but every optional part is still read defensively.
const asArray = (value) => (Array.isArray(value) ? value : []);
const asText = (value) => (typeof value === 'string' ? value : '');

// The status key. Anything the backend sends that is not one of the three known values counts as inconclusive.
function statusOf(data) {
  const status = data && data.assessment ? data.assessment.status : '';
  return OUTCOMES[status] ? status : 'inconclusive';
}

// Why the conclusion was reached, using only what the backend returned.
function reasonsFor(data, status) {
  const lines = [];
  const explanation = asText(data.assessment && data.assessment.explanation);
  if (explanation) lines.push(explanation);
  if (status === 'warnings_found') {
    asArray(data.indicators).forEach((item) => item && item.title && lines.push(item.title));
  } else if (status === 'inconclusive') {
    asArray(data.unreadable)
      .slice(0, 4)
      .forEach((item) => item && item.title && lines.push(item.title));
  }
  if (lines.length === 0) lines.push('The server did not give a reason for this result.');
  return [...new Set(lines)];
}

function validate(file) {
  if (!file) return '';
  if (!PAYMENT_MIME_TYPES.includes(file.type)) return 'Use a JPEG, PNG or WebP screenshot.';
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_IMAGE_BYTES) return `This screenshot is larger than ${MAX_LABEL}.`;
  return '';
}

/* ------------------------------------------------------------------ result */

// Shown only for "no_warnings_found" and "warnings_found". Never rendered for an inconclusive result.
function Score({ risk, status }) {
  if (!risk || !Number.isFinite(risk.score)) return null;
  const score = Math.max(0, Math.min(100, risk.score));
  return (
    <div className="pay__scorebox">
      <p className="pay__scoreline">
        <span className="pay__scorelabel">Heuristic risk score</span>
        <strong className="pay__scorevalue">
          {score}
          <span className="pay__of"> / 100</span>
        </strong>
        {risk.level && <span className="pay__levelchip">Risk level: {risk.level}</span>}
      </p>
      <div
        className="pay__meter"
        role="meter"
        aria-label="Heuristic risk score"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={score}
      >
        <span style={{ width: `${score}%` }} />
      </div>
      <p className="pay__scorenote">A rule-based score, not a probability of fraud. {OUTCOMES[status].levelNote}</p>
    </div>
  );
}



function Conclusion({ data, status }) {
  const outcome = OUTCOMES[status];

  const detectorResults = [
    data?.detectra,
    data?.smaug,
    data?.univfd,
  ].filter((model) =>
    model && (model.available === true || model.status === 'success')
  );

  const aiCount = detectorResults.filter((model) =>
    String(model.prediction || '').toUpperCase() === 'LIKELY_AI_GENERATED'
  ).length;

  const authenticCount = detectorResults.filter((model) =>
    String(model.prediction || '').toUpperCase() === 'LIKELY_AUTHENTIC'
  ).length;

  const consensusAI = aiCount >= 2 && aiCount > authenticCount;
  const singleDetectorFlag = aiCount === 1;

  return (
    <>
      <div
        className={`pay__verdict pay__verdict--${
          consensusAI ? 'warning' : outcome.tone
        }`}
        role="status"
      >
        <p className="pay__kicker">
          {consensusAI
            ? 'AI DETECTOR WARNING'
            : status === 'no_warnings_found'
              ? singleDetectorFlag
  ? 'APPEARS CONSISTENT — AI WARNING'
  : 'NO OBVIOUS SIGNS OF MANIPULATION'
              : outcome.label}
        </p>

        <p className="pay__conclusion">
          {consensusAI
            ? 'Multiple AI detectors flagged AI-generated image patterns. Payment authenticity remains unverified.'
            : outcome.sentence}
        </p>

        <p className="pay__why-title">Main evidence</p>

        <ul className="pay__reasons">
          {reasonsFor(data, status).map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>

        <p className="pay__why-title">
          Payment-rule assessment
        </p>

        <p>{outcome.sentence}</p>

        {status !== 'inconclusive' && (
          <Score risk={data.risk} status={status} />
        )}
      </div>

      {consensusAI && (
        <div className="pay__ai-warning" role="alert">
          <strong>Multiple AI detectors flagged this screenshot</strong>
          <p>
            AI-generated image patterns were detected.
            This is not proof of a forged payment.
            Verify the transaction independently.
          </p>
        </div>
      )}

      {singleDetectorFlag && (
        <div className="pay__detector-disagreement" role="alert">
          <strong>Additional AI screening warning</strong>
          <p>
            One AI detector flagged AI-generated patterns.
            These models are not validated specifically for
            payment screenshots. Image authenticity remains
            unverified.
          </p>
        </div>
      )}

      <p className="pay__secondary" role="note">
        {SAFETY_NOTICE}
      </p>
    </>
  );
}

function Missing() {
  return <span className="pay__missing">Not read</span>;
}

function Detail({ label, items }) {
  const values = asArray(items).filter((value) => value !== null && value !== undefined && value !== '');
  return (
    <div className="imgan__row">
      <dt>{label}</dt>
      <dd>{values.length ? values.join(', ') : <Missing />}</dd>
    </div>
  );
}

function Fields({ fields, ocr }) {
  if (!fields) {
    return (
      <p className="imgan__note">
        {asText(ocr && ocr.reason) || 'No text could be read, so no transaction details were extracted.'}
      </p>
    );
  }
  const mentions = asArray(fields.payment_app_mentions);
  const references = asArray(fields.references);
  const confidence = ocr && Number.isFinite(ocr.mean_confidence) ? ` (average confidence ${ocr.mean_confidence}%)` : '';
  // Rows for newer details (parties, banks, account digits) appear only when the backend sends them, so an older
  // backend never shows a misleading "Not read" for something it does not look for.
  const has = (key) => Object.prototype.hasOwnProperty.call(fields, key);
  const parties = fields.parties || {};
  return (
    <>
      <dl className="imgan__facts">
        <Detail label="Amount" items={asArray(fields.amounts).map((a) => `\u20b9${a}`)} />
        {references.length > 0 ? (
          references.map((ref) => (
            <Detail key={`${ref.kind}-${ref.value}`} label={REFERENCE_KINDS[ref.kind] || ref.label} items={[ref.value]} />
          ))
        ) : (
          <Detail
            label={asText(fields.reference_label) || 'Reference number'}
            items={fields.reference_number ? [fields.reference_number] : []}
          />
        )}
        <Detail label="Date" items={fields.dates} />
        <Detail label="Time" items={fields.times} />
        {has('parties') && <Detail label="Paid to" items={parties.receiver ? [parties.receiver] : []} />}
        {has('parties') && <Detail label="Paid from / sender" items={parties.sender ? [parties.sender] : []} />}
        {has('banks') && <Detail label="Bank names seen" items={fields.banks} />}
        {has('account_hints') && <Detail label="Account (last digits)" items={fields.account_hints} />}
        <Detail label="UPI ID (partly hidden)" items={fields.upi_ids_masked} />
        <Detail label="Success wording" items={fields.success_words} />
        <Detail label="Failure wording" items={fields.failure_words} />
        {asArray(fields.failure_words_in_help_text).length > 0 && (
          <Detail label="Failure wording in help text" items={fields.failure_words_in_help_text} />
        )}
      </dl>

      <h4 className="pay__sub">Payment app names seen in the text</h4>
      {mentions.length === 0 ? (
        <p className="imgan__note">No payment app name was read.</p>
      ) : (
        <ul className="imgan__list">
          {mentions.map((mention) => (
            <li key={mention.name}>
              <strong>{mention.name}</strong> &ndash; {mention.certainty === 'likely' ? 'likely' : 'ambiguous'}
              {mention.reason ? `: ${mention.reason}` : ''}.
            </li>
          ))}
        </ul>
      )}
      <p className="imgan__note">
        App names are mentions in the text, not proof of which app made the screenshot. Values were read
        automatically from the image{confidence}. Digits and symbols can be misread, so compare each value with the
        screenshot yourself. Phone numbers are not extracted.
      </p>
    </>
  );
}


function IndependentDetectorResults({ data }) {
  const detectors = [
    { key: 'detectra', name: 'Detectra-OpenFake' },
    { key: 'smaug', name: 'Smaug' },
    { key: 'univfd', name: 'UnivFD' },
  ];

  const formatPercent = (value) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return 'Not available';
    }

    return `${(value <= 1 ? value * 100 : value).toFixed(2)}%`;
  };

  const getPrediction = (prediction) => {
    if (!prediction || prediction === 'UNAVAILABLE') return 'Inconclusive';

    const value = String(prediction).toUpperCase();

    if (value.includes('AUTHENTIC')) return 'Not flagged as AI-generated';
    if (value.includes('AI')) return 'AI-generated patterns detected';
    if (value.includes('INCONCLUSIVE')) return 'Inconclusive';

    return prediction;
  };

  return (
    <section className="aiimg__detectors">
      <h2>Independent AI detector results</h2>

      <div className="aiimg__detector-grid">
        {detectors.map(({ key, name }) => {
          const model = data?.[key];
          const available =
            model?.available === true || model?.status === 'success';

          return (
            <div className="aiimg__detector" key={key}>
              <h3>{name}</h3>

              {available ? (
                <>
                  <p><strong>{getPrediction(model.prediction)}</strong></p>
                  <p>AI-pattern score: {formatPercent(model.ai_score)}</p>
                  <p>Authentic-pattern score: {formatPercent(model.authentic_score)}</p>
                </>
              ) : (
                <p>{name} unavailable: {model?.reason || model?.error || 'Screening could not complete.'}</p>
              )}

              <p>
                This model screens for AI-generated image patterns only.
                It is not a validated detector of edited payment details
                or forged receipts.
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Result({ data }) {
  const status = statusOf(data);
  const indicators = asArray(data.indicators);
  const unreadable = asArray(data.unreadable);
  const evidence = asArray(data.evidence);
  const checks = asArray(data.checks);
  const limitations = asArray(data.limitations);
  const risk = data.risk || {};
  const confidence = data.confidence || null;
  const inconclusive = status === 'inconclusive';

  return (
    <section className="verify__panel imgan__result pay__result" aria-labelledby="pay-result-title">
      <div className="verify__panel-head">
        <h2 id="pay-result-title" className="verify__panel-title">
          Result for {asText(data.filename) || 'your screenshot'}
        </h2>
        {data.format && (
          <span className="imgan__chip">
            {data.format} &middot; {data.width}&times;{data.height}
            {Number.isFinite(data.file_size_bytes) ? ` \u00b7 ${formatBytes(data.file_size_bytes)}` : ''}
          </span>
        )}
      </div>

      <IndependentDetectorResults data={data} />
      <Conclusion data={data} status={status} />

      <div className="imgan__block">
        <h3 className="imgan__h">Warnings found</h3>
        {indicators.length === 0 ? (
          <p className="imgan__note">
            No clear contradictions were found in what could be read. A careful edit can still pass these checks.
          </p>
        ) : (
          <ul className="pay__warnings">
            {indicators.map((item, index) => (
              <li key={`${item.code}-${index}`} className={`pay__warning pay__warning--${item.strength || 'weak'}`}>
                <p className="pay__warning-title">
                  {item.title}{' '}
                  {item.strength && (
                    <span className="imgan__chip">
                      {item.strength}
                      {Number.isFinite(item.weight) ? ` \u00b7 +${item.weight}` : ''}
                    </span>
                  )}
                </p>
                <p className="imgan__note">{item.detail}</p>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="imgan__block">
        <h3 className="imgan__h">Information that could not be read</h3>
        {unreadable.length === 0 ? (
          <p className="imgan__note">Nothing important was missing.</p>
        ) : (
          <ul className="imgan__list">
            {unreadable.map((item, index) => (
              <li key={`${item.code}-${index}`}>
                <strong>{item.title}.</strong> {item.detail}
              </li>
            ))}
          </ul>
        )}
        <p className="imgan__note">Missing information is not suspicious by itself and is never added to the score.</p>
      </div>

      <div className="imgan__block">
        <h3 className="imgan__h">Transaction details read from the image</h3>
        <Fields fields={data.extracted_fields} ocr={data.ocr} />
      </div>

      <div className="imgan__block">
        <h3 className="imgan__h">Evidence detected</h3>
        {evidence.length === 0 ? (
          <p className="imgan__note">No additional evidence was reported.</p>
        ) : (
          <ul className="imgan__list">
            {evidence.map((item, index) => (
              <li key={`${item.code}-${index}`}>
                <strong>{item.title}.</strong> {item.detail}
              </li>
            ))}
          </ul>
        )}
        <p className="imgan__note">Evidence listed here is shown for information and is not scored.</p>
      </div>

      <div className="imgan__block">
        <h3 className="imgan__h">Checks performed</h3>
        {checks.length === 0 ? (
          <p className="imgan__note">The server did not report which checks ran.</p>
        ) : (
          <ul className="imgan__list">
            {checks.map((check, index) => (
              <li key={`${check.name}-${index}`}>
                <strong>{check.name}:</strong> {asText(check.status).replace(/_/g, ' ')}
                {check.note ? ` \u2013 ${check.note}` : ''}
              </li>
            ))}
          </ul>
        )}
        {confidence && confidence.explanation && (
          <p className="imgan__note">
            <strong>How reliable is this check?</strong> {confidence.level ? `${confidence.level}. ` : ''}
            {confidence.explanation}
          </p>
        )}
      </div>

      <details className="imgan__block pay__more">
        <summary className="imgan__summary">
          {inconclusive ? 'What this cannot tell you' : 'How the score works and what this cannot tell you'}
        </summary>
        {/* The score explanation and its Low/Medium/High scale are left out of an inconclusive result. */}
        {!inconclusive && risk.meaning && <p className="imgan__note">{risk.meaning}</p>}
        {!inconclusive && asArray(risk.scale).length > 0 && (
          <ul className="imgan__list">
            {asArray(risk.scale).map((row) => (
              <li key={row.level}>
                <strong>{row.level}</strong> ({row.range}): {row.meaning}
              </li>
            ))}
          </ul>
        )}
        {limitations.length > 0 && (
          <ul className="imgan__list imgan__list--muted">
            {limitations.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        {data.verification_notice && <p className="imgan__note">{data.verification_notice}</p>}
      </details>

      {data.save_message && <p className="imgan__note">{data.save_message}</p>}
    </section>
  );
}

/* -------------------------------------------------------------------- page */

export default function PaymentCheck() {
  const inputId = useId();
  const [file, setFile] = useState(null);
  const req = useRequest();
  const problem = validate(file);
  const busy = req.status === 'busy';

  return (
    <div className="imgan">
      <section className="verify__panel" aria-labelledby="pay-title">
        <div className="verify__panel-head">
          <h2 id="pay-title" className="verify__panel-title">
            Payment screenshot check
          </h2>
        </div>
        <p className="imgan__note">
          Looks for warning signs in a payment screenshot (UPI, banking or wallet apps): metadata, size, text that
          contradicts itself, impossible dates and times. It uses rules, not a trained AI model.
        </p>
        <p className="verify__privacy">
          <span>
            The screenshot is uploaded to the TrustWeave server for this one analysis. It is not stored, and neither
            the text read from it nor the result is saved to your history.
          </span>
        </p>

        <p className="verify__label" id={`${inputId}-label`}>
          Payment screenshot
        </p>
        <div className={`pay__picker${file && !problem ? ' pay__picker--filled' : ''}`}>
          <input
            id={inputId}
            className="pay__file-input"
            type="file"
            name="payment_screenshot"
            accept={PAYMENT_MIME_TYPES.join(',')}
            disabled={busy}
            aria-labelledby={`${inputId}-label`}
            onChange={(event) => {
              setFile(event.target.files && event.target.files[0] ? event.target.files[0] : null);
              req.reset();
            }}
          />
          <label htmlFor={inputId} className="pay__browse">
            <svg className="pay__browse-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">
              <path
                d="M12 16V5m0 0-4 4m4-4 4 4M5 15v3a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            {file ? 'Change screenshot' : 'Choose screenshot'}
          </label>
          <span className="pay__file-name">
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
        <p className="imgan__hint">JPEG, PNG or WebP, up to {MAX_LABEL}.</p>

        <button
          type="button"
          className="verify__btn verify__btn--primary"
          disabled={!file || Boolean(problem) || busy}
          onClick={() => req.run((options) => analyzePaymentScreenshot(file, options))}
        >
          {busy ? 'Analysing\u2026' : 'Analyse screenshot'}
        </button>
        {busy && <Progress progress={req.progress} />}
        {req.status === 'error' && <RequestError message={req.error} />}
      </section>

      {req.status === 'done' && req.data && <Result data={req.data} />}
    </div>
  );
}