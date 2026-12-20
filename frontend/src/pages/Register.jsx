import AmbientBackground from '../components/AmbientBackground.jsx';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import BrandMark from '../components/BrandMark.jsx';
import { registerUser } from '../api/auth';
import './Register.css';

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMPTY_VALUES = { name: '', email: '', password: '', confirm: '' };
const FIELD_ORDER = ['name', 'email', 'password', 'confirm'];
const STEPS = ['IDENTITY', 'SECURITY', 'ESTABLISHED'];
const STRENGTH_LABELS = ['', 'Weak', 'Fair', 'Good', 'Strong'];

/* ---------- validation (frontend only) ---------- */

function validate(values) {
  const errors = {};
  const name = values.name.trim();

  if (name.length < 2) errors.name = 'Enter your name (at least 2 characters).';
  else if (name.length > 80) errors.name = 'Name must be 80 characters or fewer.';

  const email = values.email.trim();
  if (!email) errors.email = 'Enter your email address.';
  else if (email.length > 254 || !EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address.';

  const pw = values.password;
  if (pw.length < 10) errors.password = 'Use at least 10 characters.';
  else if (pw.length > 128) errors.password = 'Password must be 128 characters or fewer.';
  else if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) errors.password = 'Include both letters and numbers.';

  if (!values.confirm) errors.confirm = 'Confirm your password.';
  else if (values.confirm !== pw) errors.confirm = 'Passwords do not match.';

  return errors;
}

// Indicative only: the hard rules are in validate().
function passwordStrength(pw) {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= 10) score += 1;
  if (pw.length >= 14) score += 1;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw) && /\d/.test(pw)) score += 1;
  if (/[^A-Za-z0-9]/.test(pw)) score += 1;
  return Math.max(score, 1);
}

/* ---------- rising embers (canvas) ---------- */

function RisingMotes({ reduced, phase, energy, targetRef }) {
  const canvasRef = useRef(null);
  const stateRef = useRef({ phase, energy });

  useEffect(() => {
    stateRef.current = { phase, energy };
  }, [phase, energy]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return undefined;

    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    let W = 0;
    let H = 0;
    let raf = 0;
    let last = performance.now();
    let motes = [];

    function spawn(anywhere) {
      return {
        x: Math.random() * W,
        y: anywhere ? Math.random() * H : H + 10,
        vy: 10 + Math.random() * 36,
        size: 0.5 + Math.random() * 1.5,
        sway: 6 + Math.random() * 16,
        freq: 0.3 + Math.random() * 0.9,
        ph: Math.random() * Math.PI * 2,
        tw: 0.8 + Math.random() * 2,
        a: 0.25 + Math.random() * 0.5,
      };
    }

    function drawFrame(t, dt) {
      const { phase: ph, energy: en } = stateRef.current;
      const speed = 1 + en * 0.8 + (ph === 'building' ? 1.6 : 0) + (ph === 'established' ? 2.2 : 0);
      const attract = ph === 'building' ? 1.3 : ph === 'established' ? 0 : en * 0.12;

      let cx = W * 0.3;
      const el = targetRef.current;
      if (el) {
        const rect = el.getBoundingClientRect();
        cx = rect.left + rect.width / 2;
      }

      ctx.clearRect(0, 0, W, H);
      motes.forEach((m) => {
        m.y -= m.vy * speed * dt;
        m.x += Math.sin(t * m.freq + m.ph) * m.sway * dt + (cx - m.x) * attract * dt * 0.5;
        if (m.y < -12) {
          m.y = H + 10;
          m.x = Math.random() * W;
        }

        const fadeTop = Math.min(1, Math.max(0, m.y / (H * 0.3)));
        const fadeIn = Math.min(1, Math.max(0, (H + 10 - m.y) / 60));
        const alpha = m.a * (0.55 + 0.45 * Math.sin(t * m.tw + m.ph)) * fadeTop * fadeIn;

        if (m.size > 1.2) {
          ctx.strokeStyle = `rgba(63, 214, 196, ${alpha * 0.45})`;
          ctx.lineWidth = m.size * 0.7;
          ctx.beginPath();
          ctx.moveTo(m.x, m.y);
          ctx.lineTo(m.x, m.y + m.vy * speed * 0.45);
          ctx.stroke();
        }
        ctx.fillStyle = `rgba(150, 240, 228, ${alpha})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.size, 0, Math.PI * 2);
        ctx.fill();
      });
    }

    function resize() {
      W = window.innerWidth;
      H = window.innerHeight;
      canvas.width = W * dpr;
      canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.round(Math.min(110, Math.max(40, (W * H) / 16000)));
      motes = Array.from({ length: count }, () => spawn(true));
      if (reduced) drawFrame(0, 0);
    }

    function frame(now) {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      drawFrame(now / 1000, dt);
      raf = requestAnimationFrame(frame);
    }

    resize();
    window.addEventListener('resize', resize);
    if (!reduced) raf = requestAnimationFrame(frame);

    return () => {
      window.removeEventListener('resize', resize);
      cancelAnimationFrame(raf);
    };
  }, [reduced, targetRef]);

  return <canvas ref={canvasRef} className="rg__motes" aria-hidden="true" />;
}

/* ---------- the identity structure (isometric SVG) ---------- */

const HY = 41.6; // half-height of the flattened hexagon
const SLAB = 12; // slab thickness
const PLATE_GAP = 160;
const CY = [490, 330, 170]; // bottom (identity) -> top (established)
const SEED_Y = 98;

function hexPoints(cy, scale = 1) {
  return [
    [120, 0],
    [60, HY],
    [-60, HY],
    [-120, 0],
    [-60, -HY],
    [60, -HY],
  ]
    .map(([x, y]) => `${200 + x * scale},${cy + y * scale}`)
    .join(' ');
}

function Plate({ index, cy, lit }) {
  const front = cy + HY;
  return (
    <g className={`rg__plate rg__plate--${index}`} style={{ '--lit': lit, '--d': `${index * 170}ms` }}>
      <path className="rg__side rg__side--l" d={`M80 ${cy} L140 ${front} L140 ${front + SLAB} L80 ${cy + SLAB} Z`} />
      <path className="rg__side rg__side--f" d={`M140 ${front} L260 ${front} L260 ${front + SLAB} L140 ${front + SLAB} Z`} />
      <path className="rg__side rg__side--r" d={`M260 ${front} L320 ${cy} L320 ${cy + SLAB} L260 ${front + SLAB} Z`} />
      <polygon className="rg__face" points={hexPoints(cy)} />
      <polygon className="rg__glow" points={hexPoints(cy)} />
      <polygon className="rg__inner" points={hexPoints(cy, 0.58)} pathLength="1" />
      <path className="rg__rim" d={`M80 ${cy} L140 ${front} L260 ${front} L320 ${cy}`} />
      <g className="rg__wave-wrap">
        <polygon className="rg__wave" points={hexPoints(cy)} />
      </g>
      {[[320, cy], [260, front], [140, front], [80, cy], [140, cy - HY], [260, cy - HY]].map(([x, y]) => (
        <circle className="rg__vertex" key={`${x}-${y}`} cx={x} cy={y} r="2.2" />
      ))}
      <circle className="rg__heart" cx="200" cy={cy} r="4.5" />
    </g>
  );
}

function Pillars({ lower, on }) {
  const vertices = [[320, lower], [260, lower + HY], [140, lower + HY], [80, lower], [140, lower - HY], [260, lower - HY]];
  return (
    <g className="rg__pillars" data-on={on}>
      {vertices.map(([x, y], i) => (
        <path
          className="rg__pillar"
          key={`${x}-${y}`}
          d={`M${x} ${y} L${x} ${y - PLATE_GAP + SLAB}`}
          pathLength="1"
          style={{ '--i': i }}
        />
      ))}
    </g>
  );
}

function IdentityStructure({ lit1, lit2, lit3 }) {
  return (
    <svg
      className="rg__svg"
      viewBox="0 0 400 600"
      role="img"
      aria-label="Identity structure that assembles as each stage is completed"
    >
      <defs>
        <linearGradient id="rg-face" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#14383a" stopOpacity="0.9" />
          <stop offset="1" stopColor="#081a1c" stopOpacity="0.95" />
        </linearGradient>
        <radialGradient id="rg-lit" cx="50%" cy="50%" r="55%">
          <stop offset="0" stopColor="#8ff3e6" stopOpacity="0.8" />
          <stop offset="0.55" stopColor="#3fd6c4" stopOpacity="0.3" />
          <stop offset="1" stopColor="#3fd6c4" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="rg-floor" cx="50%" cy="50%" r="50%">
          <stop offset="0" stopColor="#3fd6c4" stopOpacity="0.32" />
          <stop offset="1" stopColor="#3fd6c4" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="rg-beam" x1="0" y1="1" x2="0" y2="0">
          <stop offset="0" stopColor="#8ff3e6" stopOpacity="0.55" />
          <stop offset="1" stopColor="#3fd6c4" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="rg-seed" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#d9fffa" />
          <stop offset="0.5" stopColor="#3fd6c4" />
          <stop offset="1" stopColor="#0f6a66" />
        </linearGradient>
      </defs>

      {/* floor */}
      <ellipse cx="200" cy="535" rx="190" ry="44" fill="url(#rg-floor)" />
      {[0, 1, 2].map((i) => (
        <ellipse className="rg__ripple" key={i} cx="200" cy="535" rx="170" ry="38" style={{ '--i': i }} />
      ))}

      <g className="rg__float">
        <Plate index={0} cy={CY[0]} lit={lit1} />
        <Pillars lower={CY[0]} on={lit1 === 1} />
        <Plate index={1} cy={CY[1]} lit={lit2} />
        <Pillars lower={CY[1]} on={lit2 === 1} />
        <Plate index={2} cy={CY[2]} lit={lit3} />

        {/* seed + beam */}
        <rect className="rg__beam" x="188" y="0" width="24" height={SEED_Y - 44} fill="url(#rg-beam)" />
        <g className="rg__seed" style={{ '--lit': lit3 }}>
          <path className="rg__seed-line" d={`M200 ${SEED_Y + 44} L200 ${CY[2]}`} />
          <g className="rg__seed-body">
            <polygon points={`200,${SEED_Y - 44} 228,${SEED_Y} 200,${SEED_Y + 44} 172,${SEED_Y}`} fill="url(#rg-seed)" />
            <polygon points={`200,${SEED_Y - 44} 228,${SEED_Y} 200,${SEED_Y}`} fill="rgba(255,255,255,0.35)" />
            <path d={`M172 ${SEED_Y} L228 ${SEED_Y} M200 ${SEED_Y - 44} L200 ${SEED_Y + 44}`} className="rg__seed-facet" />
          </g>
        </g>
      </g>
    </svg>
  );
}

/* ---------- form field ---------- */

function Field({ id, label, index, value, onChange, onBlur, error, ok, hint, trailing, inputRef, ...inputProps }) {
  const describedBy = error ? `${id}-msg` : hint ? `${id}-hint` : undefined;
  return (
    <div className={`rg__field${error ? ' rg__field--error' : ''}${ok ? ' rg__field--ok' : ''}`}>
      <label className="rg__label" htmlFor={id}>
        <span className="rg__label-index">{index}</span>
        {label}
      </label>
      <div className="rg__control">
        <input
          ref={inputRef}
          id={id}
          name={id}
          value={value}
          onChange={onChange}
          onBlur={onBlur}
          aria-invalid={error ? 'true' : 'false'}
          aria-describedby={describedBy}
          {...inputProps}
        />
        {ok && (
          <span className="rg__tick" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </span>
        )}
        {trailing}
      </div>
      {error ? (
        <p id={`${id}-msg`} className="rg__msg" role="alert">
          {error}
        </p>
      ) : (
        hint
      )}
    </div>
  );
}

/* ---------- page ---------- */

export default function Register() {
  const navigate = useNavigate();
  const [reduced] = useState(() => window.matchMedia(REDUCED_MOTION_QUERY).matches);
  const [values, setValues] = useState(EMPTY_VALUES);
  const [touched, setTouched] = useState({});
  const [showPasswords, setShowPasswords] = useState(false);
  const [status, setStatus] = useState('editing'); // editing | building | established

  const stageRef = useRef(null);
  const doneRef = useRef(null);
  const timerRef = useRef(0);
  const nameRef = useRef(null);
  const emailRef = useRef(null);
  const passwordRef = useRef(null);
  const confirmRef = useRef(null);
  const fieldRefs = { name: nameRef, email: emailRef, password: passwordRef, confirm: confirmRef };

  useEffect(() => () => clearTimeout(timerRef.current), []);

  // Server-side problem with the last attempt (shown inline instead of a browser alert), and a guard against a
  // second submission starting before React has re-rendered.
  const [formError, setFormError] = useState('');
  const submittingRef = useRef(false);

  useEffect(() => {
    if (status === 'established') doneRef.current?.focus({ preventScroll: true });
  }, [status]);

  const errors = validate(values);
  const lit1 = (errors.name ? 0 : 0.5) + (errors.email ? 0 : 0.5);
  const lit2 = (errors.password ? 0 : 0.5) + (errors.confirm ? 0 : 0.5);
  const lit3 = status === 'established' ? 1 : status === 'building' ? 0.65 : 0;
  const energy = (lit1 + lit2) / 2;
  const locked = status !== 'editing';
  const strength = passwordStrength(values.password);

  const done = [lit1 === 1, lit2 === 1, status === 'established'];
  let active = done.findIndex((d) => !d);
  if (status === 'building' || active === -1) active = 2;
  const stepState = (i) => (done[i] ? 'done' : i === active ? 'active' : 'todo');

  const readout = [
    { label: 'Identity', value: `${Math.round(lit1 * 100)}%`, on: lit1 > 0 },
    { label: 'Security', value: `${Math.round(lit2 * 100)}%`, on: lit2 > 0 },
    {
      label: 'Established',
      value: status === 'established' ? 'Online' : status === 'building' ? 'Building' : 'Locked',
      on: status !== 'editing',
    },
  ];

  const handleChange = (field) => (event) => {
    const { value } = event.target;
    setValues((current) => ({ ...current, [field]: value }));
  };
  const handleBlur = (field) => () => setTouched((current) => ({ ...current, [field]: true }));
  const shownError = (field) => (touched[field] ? errors[field] : undefined);

  async function handleSubmit(event) {
  event.preventDefault();

  if (status !== 'editing' || submittingRef.current) return;

  setTouched({
    name: true,
    email: true,
    password: true,
    confirm: true,
  });

  const firstInvalid = FIELD_ORDER.find((field) => errors[field]);

  if (firstInvalid) {
    fieldRefs[firstInvalid].current?.focus();
    return;
  }

  setStatus('building');
  setFormError('');
  submittingRef.current = true;

  try {
    const result = await registerUser({
      name: values.name.trim(),
      email: values.email.trim().toLowerCase(),
      password: values.password,
    });

    if (!result.ok) {
      setStatus('editing');
      const fieldMessage = result.fieldErrors && Object.values(result.fieldErrors)[0];
      setFormError(
        result.kind === 'validation' && fieldMessage
          ? fieldMessage
          : result.message || 'Registration failed. Please try again.',
      );
      return;
    }

    // The backend has successfully created the account.
    setValues(EMPTY_VALUES);
    setTouched({});
    setShowPasswords(false);
    navigate('/login', { replace: true, state: { registered: true } });
  } catch {
    setStatus('editing');
    setFormError('Could not complete registration. Check your connection and try again.');
  } finally {
    submittingRef.current = false;
  }
}

  function handlePointerMove(event) {
    if (reduced || !stageRef.current) return;
    const x = (event.clientX / window.innerWidth - 0.5) * 2;
    const y = (event.clientY / window.innerHeight - 0.5) * 2;
    stageRef.current.style.setProperty('--px', x.toFixed(3));
    stageRef.current.style.setProperty('--py', y.toFixed(3));
  }

  function handlePointerLeave() {
    stageRef.current?.style.setProperty('--px', '0');
    stageRef.current?.style.setProperty('--py', '0');
  }

  const passwordType = showPasswords ? 'text' : 'password';
  const toggle = (
  <button
    type="button"
    className="rg__toggle"
    onClick={() => setShowPasswords((current) => !current)}
    aria-label={showPasswords ? 'Hide password' : 'Show password'}
    aria-pressed={showPasswords}
  >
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
      {showPasswords ? (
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
  </button>
);
  return (
    <main
      className="rg"
      data-phase={status}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div className="rg__atmos" aria-hidden="true">
        <AmbientBackground contained />
        <div className="rg__shaft" />
        <div className="rg__vignette" />
      </div>
      <RisingMotes reduced={reduced} phase={status} energy={energy} targetRef={stageRef} />

      <header className="rg__top">
        <Link className="rg__brand" to="/">
          <BrandMark size={26} />
          TRUSTWEAVE
        </Link>
        <span className="rg__tag">Identity Construction</span>
      </header>

      <p className="rg__sr" role="status">
        {status === 'building' ? 'Constructing your identity.' : ''}
      </p>

      <div className="rg__layout">
        <div className="rg__structure" ref={stageRef}>
          <div className="rg__svgwrap">
            <IdentityStructure lit1={lit1} lit2={lit2} lit3={lit3} />
          </div>
          <ul className="rg__readout" aria-label="Construction progress">
            {readout.map((row, i) => (
              <li key={row.label} data-on={row.on}>
                <span>L0{i + 1} {row.label}</span>
                <b>{row.value}</b>
              </li>
            ))}
          </ul>
        </div>

        {status !== 'established' ? (
          <>
            <section className="rg__intro">
              <h1 className="rg__title" aria-label="Create Trust Identity">
                <span className="rg__line" aria-hidden="true">
                  <span style={{ '--i': 0 }}>CREATE</span>
                </span>
                <span className="rg__line rg__line--accent" aria-hidden="true">
                  <span style={{ '--i': 1 }}>TRUST IDENTITY</span>
                </span>
              </h1>
              <p className="rg__lead">Establish your secure identity within the Trust Layer.</p>
            </section>

            <section className="rg__console" aria-label="Registration">
              <ol className="rg__steps" aria-label="Progress">
                {STEPS.map((label, i) => (
                  <li
                    key={label}
                    className="rg__step"
                    data-state={stepState(i)}
                    aria-current={stepState(i) === 'active' ? 'step' : undefined}
                  >
                    <span className="rg__step-node" aria-hidden="true" />
                    <span className="rg__step-num">0{i + 1}</span>
                    <span className="rg__step-label">{label}</span>
                  </li>
                ))}
              </ol>

              <form className="rg__form" onSubmit={handleSubmit} noValidate>
                <div className="rg__thread" aria-hidden="true">
                  <span style={{ height: `${((lit1 + lit2) / 2) * 100}%` }} />
                </div>

                <fieldset className="rg__fieldset" disabled={locked}>
                  <div className="rg__group" role="group" aria-labelledby="rg-g1" data-done={lit1 === 1}>
                    <h2 id="rg-g1" className="rg__group-title">
                      <span className="rg__node" aria-hidden="true" />
                      Layer 01 &middot; Identity
                    </h2>
                    <Field
                      id="rg-name"
                      label="Name"
                      index="01"
                      type="text"
                      value={values.name}
                      onChange={handleChange('name')}
                      onBlur={handleBlur('name')}
                      error={shownError('name')}
                      ok={!errors.name}
                      inputRef={nameRef}
                      autoComplete="name"
                      maxLength={80}
                    />
                    <Field
                      id="rg-email"
                      label="Email"
                      index="02"
                      type="email"
                      inputMode="email"
                      value={values.email}
                      onChange={handleChange('email')}
                      onBlur={handleBlur('email')}
                      error={shownError('email')}
                      ok={!errors.email}
                      inputRef={emailRef}
                      autoComplete="username"
                      spellCheck={false}
                      maxLength={254}
                    />
                  </div>

                  <div className="rg__group" role="group" aria-labelledby="rg-g2" data-done={lit2 === 1}>
                    <h2 id="rg-g2" className="rg__group-title">
                      <span className="rg__node" aria-hidden="true" />
                      Layer 02 &middot; Security
                    </h2>
                    <Field
                      id="rg-password"
                      label="Password"
                      index="03"
                      type={passwordType}
                      value={values.password}
                      onChange={handleChange('password')}
                      onBlur={handleBlur('password')}
                      error={shownError('password')}
                      ok={!errors.password}
                      inputRef={passwordRef}
                      autoComplete="new-password"
                      maxLength={128}
                      trailing={toggle}
                      hint={
                        <div id="rg-password-hint" className="rg__hint" data-level={strength}>
                          <span className="rg__meter" aria-hidden="true">
                            <i /><i /><i /><i />
                          </span>
                          <span>
                            {values.password
                              ? `Strength: ${STRENGTH_LABELS[strength]}`
                              : 'Use 10+ characters with letters and numbers.'}
                          </span>
                        </div>
                      }
                    />
                    <Field
                      id="rg-confirm"
                      label="Confirm Password"
                      index="04"
                      type={passwordType}
                      value={values.confirm}
                      onChange={handleChange('confirm')}
                      onBlur={handleBlur('confirm')}
                      error={shownError('confirm')}
                      ok={!errors.confirm}
                      inputRef={confirmRef}
                      autoComplete="new-password"
                      maxLength={128}
                    />
                  </div>

                  {formError && (
                    <p className="rg__form-error" role="alert">
                      {formError}
                    </p>
                  )}

                  <div className="rg__actions">
                    <div className="rg__btnwrap">
                      <button type="submit" className="rg__button" disabled={locked}>
                        {status === 'building' && <span className="rg__spinner" aria-hidden="true" />}
                        <span>{status === 'building' ? 'Constructing...' : 'Create Trust Identity'}</span>
                        {status !== 'building' && (
                          <span className="rg__arrow" aria-hidden="true">&rarr;</span>
                        )}
                      </button>
                    </div>
                    <p className="rg__signin">
                      Already have an identity? <Link to="/login">Sign in</Link>
                    </p>
                  </div>
                </fieldset>
              </form>
            </section>
          </>
        ) : (
          <section className="rg__done" aria-labelledby="rg-done-title">
            <h1
              id="rg-done-title"
              className="rg__title rg__title--done"
              ref={doneRef}
              tabIndex={-1}
              aria-label="Identity established"
            >
              <span className="rg__line" aria-hidden="true">
                <span style={{ '--i': 0 }}>IDENTITY</span>
              </span>
              <span className="rg__line rg__line--accent" aria-hidden="true">
                <span style={{ '--i': 1 }}>ESTABLISHED</span>
              </span>
            </h1>
            <p className="rg__ready">
              <span className="rg__pulse" aria-hidden="true" />
              TRUST GATEWAY READY
            </p>
            <div className="rg__btnwrap">
              <Link className="rg__button" to="/login">
                  <span>Go to Login</span>
                <span className="rg__arrow" aria-hidden="true">&rarr;</span>
              </Link>
            </div>
            <p className="rg__note">
              Your account has been created successfully. Sign in with your registered
              email and password to continue.
            </p>
          </section>
        )}
      </div>
    </main>
  );
}