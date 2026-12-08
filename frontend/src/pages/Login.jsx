import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import BrandMark from '../components/BrandMark.jsx';
import { loginUser, verifyRecoveryLogin, verifyTwoFactorLogin } from '../api/auth';
import { authenticatePasskey } from '../api/passkeys';
import { useAuth } from '../auth/authContextValue.js';
import './Login.css';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const TITLE_WORDS = ['ENTER', 'THE', 'TRUST', 'LAYER'];
const STRAND_ANGLES = [0, 36, 72, 108, 144];

function mulberry32(seed) {
  let s = seed;
  return () => {
    s += 0x6d2b79f5;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeParticles(count) {
  const rand = mulberry32(7);
  return Array.from({ length: count }, () => {
    const r = 0.6 + rand() * 1.3;
    const direction = rand() < 0.5 ? -1 : 1;
    return {
      r,
      ky: 0.18 + rand() * 0.75,
      rot: rand() * Math.PI,
      a0: rand() * Math.PI * 2,
      speed: (direction * (0.05 + rand() * 0.2)) / (0.6 + r * 0.5),
      size: 0.5 + rand() * 1.4,
      tail: 0.6 + rand() * 1.0,
    };
  });
}

const PARTICLES = makeParticles(72);
const TRAIL_SEGMENTS = 10;

function OrbitParticles({ layer, reduced }) {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return undefined;

    const wantFront = layer === 'front';
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let size = 0;
    let raf = 0;

    function project(p, angle, R, c) {
      const x0 = p.r * R * Math.cos(angle);
      const y0 = p.r * R * p.ky * Math.sin(angle);
      const cr = Math.cos(p.rot);
      const sr = Math.sin(p.rot);
      return [c + x0 * cr - y0 * sr, c + x0 * sr + y0 * cr];
    }

    function draw(time) {
      ctx.clearRect(0, 0, size, size);
      const c = size / 2;
      const R = size / 4;

      PARTICLES.forEach((p) => {
        const angle = p.a0 + p.speed * time;
        const dir = Math.sign(p.speed);
        const step = 0.035 * p.tail;

        for (let k = 0; k < TRAIL_SEGMENTS; k += 1) {
          const a1 = angle - dir * k * step;
          const a2 = angle - dir * (k + 1) * step;
          const depth = Math.sin((a1 + a2) / 2);
          if ((depth >= 0) !== wantFront) continue;

          const fade = 1 - k / TRAIL_SEGMENTS;
          const [x1, y1] = project(p, a1, R, c);
          const [x2, y2] = project(p, a2, R, c);
          ctx.strokeStyle = `rgba(63, 214, 196, ${fade * 0.45 * (0.45 + 0.45 * ((depth + 1) / 2))})`;
          ctx.lineWidth = Math.max(0.4, p.size * fade * 0.8);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }

        const depth = Math.sin(angle);
        if ((depth >= 0) === wantFront) {
          const [x, y] = project(p, angle, R, c);
          const bright = 0.45 + 0.45 * ((depth + 1) / 2);
          ctx.fillStyle = `rgba(150, 240, 228, ${bright})`;
          ctx.beginPath();
          ctx.arc(x, y, p.size * (0.8 + 0.4 * ((depth + 1) / 2)), 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }

    function resize() {
      size = canvas.clientWidth;
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (reduced) draw(0);
    }

    function frame(now) {
      draw(now / 1000);
      raf = requestAnimationFrame(frame);
    }

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    if (!reduced) raf = requestAnimationFrame(frame);

    return () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [layer, reduced]);

  return (
    <canvas
      ref={canvasRef}
      className={`gw__particles gw__particles--${layer}`}
      aria-hidden="true"
    />
  );
}

function TrustCore({ reduced }) {
  return (
    <div className="gw__core" aria-hidden="true">
      <div className="gw__rays" />
      <div className="gw__halo" />
      <OrbitParticles layer="back" reduced={reduced} />

      <div className="gw__scene">
        <div className="gw__tilt">
          <div className="gw__sway">
            <div className="gw__ring gw__ring--d"><span className="gw__orbit gw__orbit--slow" /></div>
            <div className="gw__ring gw__ring--b"><span className="gw__orbit" /></div>

            <svg className="gw__weave" viewBox="-100 -100 200 200">
              <defs>
                <linearGradient id="gw-strand" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#3fd6c4" stopOpacity="0" />
                  <stop offset="0.5" stopColor="#8ff3e6" stopOpacity="0.85" />
                  <stop offset="1" stopColor="#3fd6c4" stopOpacity="0" />
                </linearGradient>
              </defs>
              <g className="gw__weave-spin">
                {STRAND_ANGLES.map((deg) => (
                  <g key={deg} transform={`rotate(${deg})`}>
                    <ellipse rx="94" ry="32" fill="none" stroke="url(#gw-strand)" strokeWidth="0.35" />
                    <circle cx="94" cy="0" r="0.9" fill="#bff8f0" className="gw__node" />
                    <circle cx="-94" cy="0" r="0.9" fill="#bff8f0" className="gw__node gw__node--b" />
                  </g>
                ))}
              </g>
            </svg>

            <div className="gw__orb">
              <span className="gw__orb-swirl" />
              <span className="gw__orb-swirl gw__orb-swirl--b" />
              <span className="gw__orb-heart" />
            </div>

            <div className="gw__ring gw__ring--a"><span className="gw__orbit" /></div>
            <div className="gw__ring gw__ring--c"><span className="gw__orbit gw__orbit--fast" /></div>
          </div>
        </div>
      </div>

      <OrbitParticles layer="front" reduced={reduced} />
    </div>
  );
}

function EyeIcon({ visible }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {visible ? (
        <>
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </>
      ) : (
        <>
          <path d="m3 3 18 18" />
          <path d="M10.6 5.1A10.9 10.9 0 0 1 12 5c6.4 0 10 7 10 7a16 16 0 0 1-3.1 3.7" />
          <path d="M6.2 6.2C3.5 8 2 12 2 12s3.6 7 10 7c1.3 0 2.5-.3 3.5-.8" />
        </>
      )}
    </svg>
  );
}

// Second sign-in step for accounts with two-factor authentication: a 6-digit code from the authenticator app, or a
// single-use recovery code. The password step already succeeded; no session exists until this step succeeds.
function TwoFactorStep({ challengeToken, onSuccess, onCancel }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const inputRef = useRef(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, [useRecovery]);

  async function submit(event) {
    event.preventDefault();
    if (busyRef.current) return;
    const value = code.trim();
    if (useRecovery ? value.replace(/[^a-z0-9]/gi, '').length !== 12 : !/^\d{6}$/.test(value)) {
      setError(useRecovery ? 'Enter one of your recovery codes, for example abcd-efgh-jkmn.' : 'Enter the 6-digit code from your authenticator app.');
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const result = useRecovery
        ? await verifyRecoveryLogin(challengeToken, value)
        : await verifyTwoFactorLogin(challengeToken, value);
      if (result.ok) {
        await onSuccess();
        return;
      }
      if (result.kind === 'credentials') {
        setError(
          useRecovery
            ? 'That recovery code is not valid or was already used. If this keeps failing, sign in again.'
            : 'That code is not valid or has expired. Wait for a new code and try again. After several wrong codes, sign in again.',
        );
      } else {
        setError(result.message || 'Verification failed. Please try again.');
      }
      setCode('');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <form className="gw__form" onSubmit={submit} noValidate>
      <div className="gw__field">
        <label htmlFor="gw-2fa">{useRecovery ? 'Recovery code' : 'Authenticator code'}</label>
        <input
          ref={inputRef}
          id="gw-2fa"
          name={useRecovery ? 'recovery-code' : 'one-time-code'}
          inputMode={useRecovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={useRecovery ? 20 : 6}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          placeholder={useRecovery ? 'abcd-efgh-jkmn' : '123456'}
          aria-describedby="gw-2fa-help"
          disabled={busy}
        />
        <p id="gw-2fa-help" className="gw__notice" style={{ margin: '0.4rem 0 0', textAlign: 'left' }}>
          {useRecovery
            ? 'Each recovery code works once.'
            : 'Two-factor authentication is on for this account. Open your authenticator app for the current code.'}
        </p>
      </div>
      <p className="gw__notice gw__notice--error" role="alert">{error}</p>
      <button type="submit" className="gw__cta gw__cta--primary" disabled={busy} aria-busy={busy}>
        {busy ? 'Verifying...' : 'Verify and sign in'}
      </button>
      <div className="gw__links">
        <button
          type="button"
          className="gw__link"
          onClick={() => {
            setUseRecovery((current) => !current);
            setCode('');
            setError('');
          }}
          disabled={busy}
        >
          {useRecovery ? 'Use an authenticator code instead' : 'Use a recovery code instead'}
        </button>
        <button type="button" className="gw__link" onClick={onCancel} disabled={busy}>
          Back to password
        </button>
      </div>
    </form>
  );
}

export default function Login() {
  const [reduced] = useState(() => window.matchMedia(REDUCED_MOTION_QUERY).matches);
  const [mode, setMode] = useState('login');
  const location = useLocation();
  // After registration the register page passes { registered: true }: tell the user what to do next.
  const [notice, setNotice] = useState(() =>
    location.state && location.state.registered
      ? { tone: 'info', text: 'Account created. Open the verification link we e-mailed you, then log in here.' }
      : null,
  );
  // Set when the password was right but the account also needs a second factor.
  const [challengeToken, setChallengeToken] = useState(null);
  // A ref, not only state: two quick submits (double click, Enter twice) can both start before React re-renders.
  const submittingRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const tiltRef = useRef(null);
  const emailRef = useRef(null);
  const passwordRef = useRef(null);
  const revealRef = useRef(null);
  const prevModeRef = useRef('gateway');
  const navigate = useNavigate();
  const { refresh } = useAuth();

  useEffect(() => {
    if (mode === prevModeRef.current) return;
    prevModeRef.current = mode;
    if (mode === 'login') emailRef.current?.focus({ preventScroll: true });
    else revealRef.current?.focus({ preventScroll: true });
  }, [mode]);

  useEffect(() => {
    if (mode !== 'login') return undefined;

    function onKeyDown(event) {
      if (event.key === 'Escape') {
        setMode('gateway');
        setNotice(null);
        setShowPassword(false);
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode]);

  function handlePointerMove(event) {
    if (reduced || !tiltRef.current) return;
    const x = (event.clientX / window.innerWidth - 0.5) * 2;
    const y = (event.clientY / window.innerHeight - 0.5) * 2;
    tiltRef.current.style.setProperty('--px', x.toFixed(3));
    tiltRef.current.style.setProperty('--py', y.toFixed(3));
  }

  function handlePointerLeave() {
    tiltRef.current?.style.setProperty('--px', '0');
    tiltRef.current?.style.setProperty('--py', '0');
  }

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting || submittingRef.current) return;
    submittingRef.current = true;

    const data = new FormData(event.currentTarget);
    const email = String(data.get('email') ?? '').trim();
    const password = String(data.get('password') ?? '');

    setSubmitting(true);
    setNotice(null);

    try {
      const result = await loginUser({ email, password });

      if (!result.ok && result.kind === 'two_factor') {
        setChallengeToken(result.challengeToken);
        return;
      }

      if (!result.ok) {
        if (result.kind === 'credentials' && passwordRef.current) {
          passwordRef.current.value = '';
          passwordRef.current.focus();
        }

        const message =
          result.kind === 'validation' && result.fieldErrors?.email
            ? 'Please enter a valid email address.'
            : result.message;

        setNotice({ tone: 'error', text: message });
        return;
      }

      // Refresh the shared authentication state after successful login.
      await refresh();
      // The backend currently verifies credentials but does not create a
      // persistent session. Navigate to the dashboard as requested.
      
      navigate('/dashboard', { replace: true });
    } catch {
      setNotice({
        tone: 'error',
        text: 'An unexpected error occurred. Please try again.',
      });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

    async function handlePasskeyLogin() {
    if (submitting || submittingRef.current) return;

    submittingRef.current = true;
    setSubmitting(true);
    setNotice(null);

    try {
      await authenticatePasskey();
      await refresh();
      navigate('/dashboard', { replace: true });
    } catch (error) {
      setNotice({
        tone: 'error',
        text:
          error && /failed to fetch|networkerror|load failed/i.test(error.message || '')
            ? 'Cannot reach the TrustWeave server. Check that the backend is running, then try again.'
            : error.message || 'Passkey login failed. Please try again.',
      });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  return (
    <main
      className="gw"
      data-mode={mode}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div className="gw__atmos" aria-hidden="true">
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
        <span className="gw__label gw__label--secure">Secure Access</span>
      </header>

      <div className="gw__main">
        <div className="gw__corewrap" ref={tiltRef}>
          <TrustCore reduced={reduced} />
        </div>

        <div className="gw__panels">
          <section
            className="gw__panel"
            data-active={mode === 'gateway'}
            inert={mode !== 'gateway'}
            aria-label="Trust Gateway"
          >
            <h1 className="gw__title">
              {TITLE_WORDS.map((word, i) => (
                <span className="gw__word" key={word} style={{ '--i': i }}>
                  {word}
                </span>
              ))}
            </h1>

            <p className="gw__lead gw__enter" style={{ '--i': 5 }}>
              Your content deserves more than a visual guess.
            </p>

            <div className="gw__actions gw__enter" style={{ '--i': 7 }}>
              <Link className="gw__cta gw__cta--primary" to="/register">
                Create Trust Identity <span className="gw__arrow" aria-hidden="true">&rarr;</span>
              </Link>

              <button
                ref={revealRef}
                type="button"
                className="gw__cta gw__cta--secondary"
                onClick={() => setMode('login')}
              >
                I Already Have an Identity <span className="gw__arrow" aria-hidden="true">&rarr;</span>
              </button>
            </div>
          </section>

          <section
            className="gw__panel gw__panel--login"
            data-active={mode === 'login'}
            inert={mode !== 'login'}
            aria-label="Identity access"
          >
            <h1 className="gw__title gw__title--small gw__reveal" style={{ '--i': 0 }}>
              Return to the Trust Layer
            </h1>

            {challengeToken ? (
              <TwoFactorStep
                challengeToken={challengeToken}
                onSuccess={async () => {
                  await refresh();
                  navigate('/dashboard', { replace: true });
                }}
                onCancel={() => {
                  setChallengeToken(null);
                  setNotice(null);
                }}
              />
            ) : (
            <form className="gw__form" onSubmit={handleSubmit}>
              <div className="gw__field gw__reveal" style={{ '--i': 1 }}>
                <label htmlFor="gw-email">Identity (email)</label>
                <input
                  ref={emailRef}
                  id="gw-email"
                  name="email"
                  type="email"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                />
              </div>

              <div className="gw__field gw__reveal" style={{ '--i': 2 }}>
                <label htmlFor="gw-password">Passphrase</label>
                <div className="gw__password-wrap">
                  <input
                    ref={passwordRef}
                    id="gw-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                  />
                  <button
                    className="gw__password-toggle"
                    type="button"
                    onClick={() => setShowPassword((current) => !current)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    aria-pressed={showPassword}
                  >
                    <EyeIcon visible={showPassword} />
                  </button>
                </div>
              </div>

              <p
                className={`gw__notice${notice?.tone === 'error' ? ' gw__notice--error' : ''}`}
                style={{ '--i': 3 }}
                role="status"
                aria-live="polite"
              >
                {notice?.text || ''}
              </p>

              <div className="gw__reveal" style={{ '--i': 3 }}>
                <button
                  type="submit"
                  className="gw__cta gw__cta--primary"
                  disabled={submitting}
                  aria-busy={submitting}
                >
                  {submitting ? 'Verifying...' : (
                    <>Enter <span className="gw__arrow" aria-hidden="true">&rarr;</span></>
                  )}
                </button>
              </div>
                            <div className="gw__reveal" style={{ '--i': 4 }}>
                <button
                  type="button"
                  className="gw__cta gw__cta--secondary"
                  onClick={handlePasskeyLogin}
                  disabled={submitting}
                >
                  Sign in with Passkey
                </button>
              </div>

              <div className="gw__links gw__reveal" style={{ '--i': 4 }}>
                <button
                  type="button"
                  className="gw__link"
                  onClick={() => {
                    setMode('gateway');
                    setNotice(null);
                    setShowPassword(false);
                  }}
                >
                  &larr; Back
                </button>
                <Link className="gw__link" to="/register">
                  Create a Trust Identity
                </Link>
              </div>
            </form>
            )}
          </section>
        </div>
      </div>

      <footer className="gw__bar gw__bar--foot">
        <Link className="gw__label gw__label--link" to="/">
          Return to TrustWeave
        </Link>
        <span className="gw__label gw__label--ready">
          <span className="gw__pulse" aria-hidden="true" />
          System Ready
        </span>
      </footer>
    </main>
  );
}
