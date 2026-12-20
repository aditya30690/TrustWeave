
import AmbientBackground from '../components/AmbientBackground.jsx';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import BrandMark from '../components/BrandMark.jsx';
import { verifyEmail } from '../api/auth';
import './Login.css';

export default function VerifyEmail() {
  const [searchParams] = useSearchParams();
  const hasToken = Boolean(searchParams.get('token'));
  const [status, setStatus] = useState(hasToken ? 'loading' : 'error');
  const [message, setMessage] = useState(hasToken ? 'Verifying your email address...' : 'Verification link is missing or invalid.');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const token = searchParams.get('token');

    if (!token) return; // the initial state already shows the "missing link" message

    async function verify() {
      try {
        const result = await verifyEmail(token);

        if (result.ok) {
          setStatus('success');
          setMessage(
            result.data?.message || 'Your email address has been verified successfully.'
          );
        } else {
          setStatus('error');
          setMessage(
            result.message || 'This verification link is invalid or expired.'
          );
        }
      } catch {
        setStatus('error');
        setMessage('Unable to verify your email. Please try again.');
      }
    }

    verify();
  }, [searchParams]);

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
        <span className="gw__label gw__label--secure">Email Verification</span>
      </header>

      <div className="gw__main">
        <section className="gw__panel" data-active="true">
          <h1 className="gw__title gw__title--small">
            {status === 'loading'
              ? 'Verifying Identity'
              : status === 'success'
                ? 'Identity Verified'
                : 'Verification Failed'}
          </h1>

          <p className="gw__lead" role="status" aria-live="polite">
            {message}
          </p>

          {status === 'loading' && (
            <p className="gw__label gw__label--ready">
              Please wait...
            </p>
          )}

          {status === 'success' && (
            <>
              <p className="gw__label">
                Next: log in with your passphrase. The Dashboard then offers to set up a passkey so you can sign in with
                your fingerprint, face or PIN.
              </p>
              <Link className="gw__cta gw__cta--primary" to="/login">
                Continue to Login
              </Link>
            </>
          )}

          {status === 'error' && (
            <Link className="gw__cta gw__cta--primary" to="/login">
              Return to Login
            </Link>
          )}
        </section>
      </div>

      <footer className="gw__bar gw__bar--foot">
        <Link className="gw__label gw__label--link" to="/">
          Return to TrustWeave
        </Link>
        <span className="gw__label gw__label--ready">
          TrustWeave Security
        </span>
      </footer>
    </main>
  );
}
