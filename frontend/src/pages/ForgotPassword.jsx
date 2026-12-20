import AmbientBackground from '../components/AmbientBackground.jsx';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import BrandMark from '../components/BrandMark.jsx';
import { requestPasswordReset } from '../api/auth';
import './Login.css';

// The server answers the same way whether or not an account exists, so this page never reveals that either.
const SENT_MESSAGE =
  'If an account exists for that email address, a password reset link is on its way. ' +
  'The link works once and expires after 15 minutes. Check your spam folder if it does not arrive.';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [notice, setNotice] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    const address = email.trim();
    if (!address || !address.includes('@')) {
      setNotice({ tone: 'error', text: 'Enter the email address of your TrustWeave account.' });
      return;
    }

    setSubmitting(true);
    setNotice(null);
    const result = await requestPasswordReset(address);
    setSubmitting(false);

    if (result.ok) {
      setSent(true);
      return;
    }
    setNotice({
      tone: 'error',
      text: result.kind === 'validation' ? 'Please enter a valid email address.' : result.message,
    });
  }

  return (
    <main className="gw">
      <div className="gw__atmos" aria-hidden="true">
        <AmbientBackground contained />
        <div className="gw__haze gw__haze--a" />
        <div className="gw__haze gw__haze--b" />
        <div className="gw__haze gw__haze--c" />
        <div className="gw__grain" />
        <div className="gw__vignette" />
      </div>

      <header className="gw__bar">
        <Link className="gw__brand" to="/" aria-label="TrustWeave home">
          <BrandMark size={26} />
          <span className="gw__label gw__label--brand">Trust Gateway</span>
        </Link>
        <span className="gw__label gw__label--secure">Account Recovery</span>
      </header>

      <div className="gw__main">
        <section className="gw__panel" data-active="true">
          <h1 className="gw__title gw__title--small">{sent ? 'Check Your Email' : 'Reset Your Passphrase'}</h1>

          {sent ? (
            <>
              <p className="gw__lead" role="status" aria-live="polite">{SENT_MESSAGE}</p>
              <Link className="gw__cta gw__cta--primary" to="/login">Return to Login</Link>
            </>
          ) : (
            <form className="gw__form" onSubmit={handleSubmit} noValidate>
              <p className="gw__lead">Enter your account email and we will send you a single-use reset link.</p>

              <div className="gw__field">
                <label htmlFor="gw-forgot-email">Identity (email)</label>
                <input
                  id="gw-forgot-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>

              <p
                className={`gw__notice${notice?.tone === 'error' ? ' gw__notice--error' : ''}`}
                role="status"
                aria-live="polite"
              >
                {notice?.text || ''}
              </p>

              <button type="submit" className="gw__cta gw__cta--primary" disabled={submitting} aria-busy={submitting}>
                {submitting ? 'Sending...' : 'Send Reset Link'}
              </button>

              <div className="gw__links">
                <Link className="gw__link" to="/login">&larr; Back to Login</Link>
              </div>
            </form>
          )}
        </section>
      </div>

      <footer className="gw__bar gw__bar--foot">
        <Link className="gw__label gw__label--link" to="/">Return to TrustWeave</Link>
        <span className="gw__label gw__label--ready">TrustWeave Security</span>
      </footer>
    </main>
  );
}
