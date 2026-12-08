import { useEffect, useRef, useState } from 'react';
import { useTheme } from '../theme/theme';
import { ApiError } from '../api/verification';
import { MAX_EMAIL_CHARS, MAX_HEADER_CHARS, analyzeEmail } from '../api/emailAnalysis';
import './Verify.css'; // shared page shell, tokens and buttons
import './EmailAnalyzer.css';
import AppTopbar from '../features/AppTopbar.jsx';
import FeatureIntro from '../features/FeatureIntro.jsx';
import RelatedTools from '../features/RelatedTools.jsx';
import './Verify.css';
import '../features/features.css';

const LEVEL_LABEL = {
  low: 'Few indicators found',
  medium: 'Some indicators found',
  high: 'Many strong indicators found',
};

const CATEGORY_LABEL = {
  urgency: 'Urgency',
  threat: 'Threat',
  credentials: 'Credentials',
  financial: 'Money',
  lure: 'Lure',
  social_engineering: 'Social engineering',
  attachment: 'Attachment',
  link_lure: 'Link prompt',
  link: 'Link',
  header: 'Sender / header',
  impersonation: 'Impersonation',
  style: 'Style',
};

function Evidence({ item }) {
  return (
    <li className={`email__ev email__ev--${item.severity}`}>
      <div className="email__ev-head">
        <span className="email__sev">{item.severity}</span>
        <span className="email__cat">{CATEGORY_LABEL[item.category] || item.category}</span>
        <span className="email__pts">+{item.points}</span>
      </div>
      <p className="email__ev-title">{item.title}</p>
      <p className="email__ev-detail">{item.detail}</p>
      {item.examples.length > 0 && (
        <ul className="email__examples" aria-label="Where this was found">
          {item.examples.map((example) => (
            <li key={example}>
              <code>{example}</code>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function HeaderRow({ label, value }) {
  return (
    <div className="email__hrow">
      <dt>{label}</dt>
      <dd>{value || <span className="email__none">not found</span>}</dd>
    </div>
  );
}

export default function EmailAnalyzer() {
  const { theme } = useTheme();
  const [text, setText] = useState('');
  const [headers, setHeaders] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const controllerRef = useRef(null);

  // Cancel an in-flight request if the page is left.
  useEffect(() => () => controllerRef.current?.abort(), []);

  const canSubmit = text.trim().length > 0 && !loading;

  async function handleSubmit(event) {
    event.preventDefault();
    if (!canSubmit) return;

    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;

    setLoading(true);
    setError('');
    setResult(null);
    try {
      setResult(await analyzeEmail({ text, headers }, controller.signal));
    } catch (err) {
      if (err instanceof ApiError && err.kind === 'aborted') return;
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      if (controllerRef.current === controller) setLoading(false);
    }
  }

  function handleClear() {
    controllerRef.current?.abort();
    setText('');
    setHeaders('');
    setResult(null);
    setError('');
    setLoading(false);
  }

  return (
    <div className="verify tw-page tw-page--feature" data-theme={theme}>
      <div className="verify__shell">
        <AppTopbar current="verify" />
        <FeatureIntro featureKey="email" />

        <form className="verify__panel email__form" onSubmit={handleSubmit} noValidate>
          <label className="verify__label" htmlFor="email-text">Email text (required)</label>
          <textarea
            id="email-text"
            className="email__textarea"
            rows={10}
            value={text}
            maxLength={MAX_EMAIL_CHARS}
            onChange={(e) => setText(e.target.value)}
            placeholder="Paste the subject and body of the email here."
            disabled={loading}
          />
          <p className="email__count">{text.length.toLocaleString()} / {MAX_EMAIL_CHARS.toLocaleString()}</p>

          <label className="verify__label" htmlFor="email-headers">Full headers (optional)</label>
          <textarea
            id="email-headers"
            className="email__textarea email__textarea--mono"
            rows={6}
            value={headers}
            maxLength={MAX_HEADER_CHARS}
            onChange={(e) => setHeaders(e.target.value)}
            placeholder={'From: "Name" <address@example.com>\nReply-To: ...\nAuthentication-Results: ...'}
            disabled={loading}
          />
          <p className="email__hint">
            Adding headers enables sender, Reply-To and SPF/DKIM/DMARC checks. Use your mail app&apos;s “show original”
            or “view source” option.
          </p>

          <div className="email__actions">
            <button type="submit" className="verify__btn verify__btn--primary" disabled={!canSubmit}>
              {loading ? 'Analysing…' : 'Analyse email'}
            </button>
            <button type="button" className="verify__btn" onClick={handleClear} disabled={loading && !text}>
              Clear
            </button>
          </div>
        </form>

        <div aria-live="polite">
          {error && <p className="email__error" role="alert">{error}</p>}
        </div>

        {result && (
          <section className="verify__panel email__result" aria-label="Analysis result">
            <div className={`email__level email__level--${result.risk_level}`}>
              <p className="email__level-name">{LEVEL_LABEL[result.risk_level]}</p>
              <p className="email__score">
                Indicator score <strong>{result.risk_score}</strong> / 100
              </p>
            </div>
            <p className="email__summary">{result.summary}</p>
            <p className="email__method">
              Method: {result.analyzer.method} rules v{result.analyzer.version}
              {result.analyzer.ml_model ? '' : ' (no machine-learning model)'}. {result.analyzer.score_note}
            </p>

            <h2 className="email__h">Evidence ({result.evidence.length})</h2>
            {result.evidence.length === 0 ? (
              <p className="email__empty">No indicators matched any rule.</p>
            ) : (
              <ul className="email__evlist">
                {result.evidence.map((item) => <Evidence key={item.rule_id} item={item} />)}
              </ul>
            )}

            <h2 className="email__h">Links found ({result.links.length})</h2>
            {result.links.length === 0 ? (
              <p className="email__empty">No links were found in the pasted text.</p>
            ) : (
              <>
                <p className="email__hint">Shown in a safe form (hxxp, [.]); they are text only and cannot be clicked.</p>
                <ul className="email__links">
                  {result.links.map((link, index) => (
                    <li key={`${link.display}-${index}`}>
                      <code>{link.display}</code>
                      {link.flags.length > 0 && (
                        <span className="email__flags">{link.flags.join(' · ')}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}

            <h2 className="email__h">Header details</h2>
            {!result.header_analysis.provided ? (
              <p className="email__empty">No headers were provided.</p>
            ) : (
              <dl className="email__headers">
                <HeaderRow label="From name" value={result.header_analysis.from_display_name} />
                <HeaderRow label="From address" value={result.header_analysis.from_address} />
                <HeaderRow label="Reply-To" value={result.header_analysis.reply_to} />
                <HeaderRow label="Return-Path" value={result.header_analysis.return_path} />
                <HeaderRow label="SPF (as reported)" value={result.header_analysis.spf} />
                <HeaderRow label="DKIM (as reported)" value={result.header_analysis.dkim} />
                <HeaderRow label="DMARC (as reported)" value={result.header_analysis.dmarc} />
              </dl>
            )}

            <h2 className="email__h">Limitations</h2>
            <ul className="email__limits">
              {result.limitations.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </section>
        )}

        <RelatedTools featureKey="email" />
      </div>
    </div>
  );
}
