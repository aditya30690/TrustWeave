import AmbientBackground from '../components/AmbientBackground.jsx';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import BrandMark from '../components/BrandMark.jsx';
import EyeIcon from '../components/EyeIcon.jsx';
import { resetPassword } from '../api/auth';
import { passwordProblem } from '../features/passwordRules.js';
import './Login.css';

export default function ResetPassword() {
  const [searchParams, setSearchParams] = useSearchParams();
  // Read the single-use token once, then remove it from the address bar so it is not left in history or shared.
  const [token] = useState(() => searchParams.get('token') || '');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    if (searchParams.has('token')) setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  async function handleSubmit(event) {
    event.preventDefault();
    const problem = passwordProblem(password, confirmation);
    if (problem) {
      setNotice({ tone: 'error', text: problem });
      return;
    }

    setSubmitting(true);
    setNotice(null);
    const result = await resetPassword(token, password);
    setSubmitting(false);

    if (result.ok) {
      setDone(true);
      setPassword('');
      setConfirmation('');
      return;
    }
    const fieldMessage = result.fieldErrors?.new_password;
    setNotice({ tone: 'error', text: fieldMessage || result.message });
  }

  let body;
  if (!token) {
    body = (
      <>
        <p className="gw__lead" role="alert">This reset link is missing or incomplete. Ask for a new one.</p>
        <Link className="gw__cta gw__cta--primary" to="/forgot-password">Request a New Link</Link>
      </>
    );
  } else if (done) {
    body = (
      <>
        <p className="gw__lead" role="status" aria-live="polite">
          Your passphrase has been changed. For your security you have been signed out on every device; log in
          with your new passphrase.
        </p>
        <Link className="gw__cta gw__cta--primary" to="/login">Continue to Login</Link>
      </>
    );
  } else {
    body = (
      <form className="gw__form" onSubmit={handleSubmit} noValidate>
        <div className="gw__field">
          <label htmlFor="gw-new-password">New passphrase</label>
          <div className="gw__password-wrap">
            <input
              id="gw-new-password"
              name="new-password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-describedby="gw-new-password-help"
            />
            <button
              className="gw__password-toggle"
              type="button"
              onClick={() => setShowPassword((current) => !current)}
              aria-label={showPassword ? 'Hide passphrase' : 'Show passphrase'}
              aria-pressed={showPassword}
            >
              <EyeIcon visible={showPassword} />
            </button>
          </div>
          <p id="gw-new-password-help" className="gw__notice" style={{ margin: '0.4rem 0 0', textAlign: 'left' }}>
            At least 10 characters, with letters and numbers.
          </p>
        </div>

        <div className="gw__field">
          <label htmlFor="gw-confirm-password">Confirm passphrase</label>
          <input
            id="gw-confirm-password"
            name="confirm-password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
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
          {submitting ? 'Saving...' : 'Set New Passphrase'}
        </button>

        <div className="gw__links">
          <Link className="gw__link" to="/forgot-password">Request a new link</Link>
          <Link className="gw__link" to="/login">Back to Login</Link>
        </div>
      </form>
    );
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
          <h1 className="gw__title gw__title--small">{done ? 'Passphrase Updated' : 'Choose a New Passphrase'}</h1>
          {body}
        </section>
      </div>

      <footer className="gw__bar gw__bar--foot">
        <Link className="gw__label gw__label--link" to="/">Return to TrustWeave</Link>
        <span className="gw__label gw__label--ready">TrustWeave Security</span>
      </footer>
    </main>
  );
}
