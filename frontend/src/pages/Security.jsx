import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import AppFrame from '../features/AppFrame.jsx';
import { FeatureIcon } from '../features/FeatureIcon.jsx';
import { useAuth } from '../auth/authContextValue.js';
import { apiDisplayUrl } from '../api/config.js';
import { deviceCanCreatePasskey, registerPasskey } from '../api/passkeys';
import {
  confirmTwoFactorSetup,
  deleteAccount,
  disableTwoFactor,
  exportAccountData,
  getSecurityStatus,
  listPasskeys,
  listSecurityEvents,
  listSessions,
  regenerateRecoveryCodes,
  removePasskey,
  revokeAllSessions,
  revokeOtherSessions,
  revokeSession,
  startTwoFactorSetup,
} from '../api/security';
import './Security.css';

// Security Center (/security). Every value shown comes from the server (GET /api/auth/security/status and friends);
// nothing is estimated, and there is no "security score". Sensitive actions ask for the password again (and a 2FA code
// when two-factor authentication is on); the server enforces that and rate-limits attempts.

const STATE_LABEL = {
  implemented: { text: 'Active', tone: 'ok' },
  enabled: { text: 'On', tone: 'ok' },
  disabled: { text: 'Off', tone: 'muted' },
  requires_https: { text: 'Needs HTTPS', tone: 'warn' },
  unavailable: { text: 'Unavailable', tone: 'warn' },
};

function when(iso) {
  if (!iso) return '—';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
}

function Badge({ tone, children }) {
  return <span className={`sc-badge sc-badge--${tone}`}>{children}</span>;
}

function Section({ id, icon, title, description, actions, children }) {
  return (
    <section className="sc-section" id={id} aria-labelledby={`${id}-title`}>
      <div className="sc-section__head">
        <span className="sc-section__icon" aria-hidden="true">
          <FeatureIcon name={icon} size={20} />
        </span>
        <div className="sc-section__text">
          <h2 id={`${id}-title`} className="sc-section__title">
            {title}
          </h2>
          {description && <p className="sc-section__desc">{description}</p>}
        </div>
        {actions && <div className="sc-section__actions">{actions}</div>}
      </div>
      <div className="sc-section__body">{children}</div>
    </section>
  );
}

function Message({ tone = 'info', children }) {
  if (!children) return null;
  return (
    <p className={`sc-msg sc-msg--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </p>
  );
}

// ------------------------------------------------------------------------------------------- confirmation dialog
// Native <dialog>: focus is trapped and Escape closes it. Asks for the password, a 2FA code when needed, and an
// optional confirmation word.
function ReauthDialog({ open, title, description, confirmLabel, danger, needCode, confirmWord, onSubmit, onClose }) {
  const ref = useRef(null);
  const base = useId();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [word, setWord] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setPassword('');
      setCode('');
      setWord('');
      setError('');
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    if (confirmWord && word !== confirmWord) {
      setError(`Type ${confirmWord} to confirm.`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSubmit({ password, code, confirm: word });
    } catch (err) {
      setError(err.message || 'The request failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog ref={ref} className="sc-dialog" aria-labelledby={`${base}-t`} onClose={onClose} onCancel={onClose}>
      <form method="dialog" onSubmit={submit} className="sc-dialog__form">
        <h2 id={`${base}-t`} className="sc-dialog__title">
          {title}
        </h2>
        {description && <div className="sc-dialog__desc">{description}</div>}
        <label className="sc-field" htmlFor={`${base}-pw`}>
          <span>Current password</span>
          <input id={`${base}-pw`} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required disabled={busy} />
        </label>
        {needCode && (
          <label className="sc-field" htmlFor={`${base}-code`}>
            <span>Authenticator code or recovery code</span>
            <input id={`${base}-code`} inputMode="text" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required disabled={busy} placeholder="123456" />
          </label>
        )}
        {confirmWord && (
          <label className="sc-field" htmlFor={`${base}-w`}>
            <span>
              Type <strong>{confirmWord}</strong> to confirm
            </span>
            <input id={`${base}-w`} value={word} onChange={(e) => setWord(e.target.value)} autoComplete="off" required disabled={busy} />
          </label>
        )}
        <Message tone="error">{error}</Message>
        <div className="sc-dialog__actions">
          <button type="button" className="sc-btn" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className={`sc-btn ${danger ? 'sc-btn--danger' : 'sc-btn--primary'}`} disabled={busy || !password}>
            {busy ? 'Please wait…' : confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

// ------------------------------------------------------------------------------------------- recovery codes
function RecoveryCodes({ codes, onDone }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  const download = () => {
    const blob = new Blob([`TrustWeave recovery codes\nEach code works once.\n\n${text}\n`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'trustweave-recovery-codes.txt';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="sc-codes" role="region" aria-label="Recovery codes">
      <p className="sc-codes__lead">
        <strong>Save these recovery codes now.</strong> They are shown only once. Each code signs you in once if you lose
        your authenticator.
      </p>
      <ol className="sc-codes__list">
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ol>
      <div className="sc-row">
        <button
          type="button"
          className="sc-btn"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(text);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          <FeatureIcon name="file" size={16} /> {copied ? 'Copied' : 'Copy codes'}
        </button>
        <button type="button" className="sc-btn" onClick={download}>
          <FeatureIcon name="report" size={16} /> Download .txt
        </button>
        <button type="button" className="sc-btn sc-btn--primary" onClick={onDone}>
          I have saved them
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------- page
export default function Security() {
  const navigate = useNavigate();
  const { status: authStatus, refresh } = useAuth();
  const [status, setStatus] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [sessions, setSessions] = useState([]);
  const [events, setEvents] = useState({ available: true, events: [] });
  const [passkeys, setPasskeys] = useState([]);
  const [notice, setNotice] = useState({ tone: 'info', text: '' });
  const [dialog, setDialog] = useState(null); // which confirmation dialog is open
  const [setup, setSetup] = useState(null); // { qr, secret } during 2FA setup
  const [setupCode, setSetupCode] = useState('');
  const [codes, setCodes] = useState(null); // recovery codes to show once
  const [busy, setBusy] = useState('');
  // null = still checking; true/false = whether this device has Windows Hello / Touch ID / Face ID / Android lock set up.
  const [deviceReady, setDeviceReady] = useState(null);
  useEffect(() => {
    let alive = true;
    deviceCanCreatePasskey().then((ok) => { if (alive) setDeviceReady(ok); });
    return () => { alive = false; };
  }, []);

  const load = useCallback(async () => {
    try {
      const [s, ss, ev, pk] = await Promise.all([
        getSecurityStatus(),
        listSessions(),
        listSecurityEvents(),
        listPasskeys().catch(() => ({ passkeys: [] })),
      ]);
      setStatus(s);
      setSessions(ss.sessions || []);
      setEvents(ev || { available: false, events: [] });
      setPasskeys(pk.passkeys || []);
      setLoadError('');
    } catch (error) {
      setLoadError(error.message);
    }
  }, []);

  useEffect(() => {
    // Fetching from the server: every state update in load() happens after the requests resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (authStatus === 'authenticated') load();
  }, [authStatus, load]);

  // Links such as /security#sc-passkeys (from Profile, Settings, Help and Weave AI) open the right section once the
  // page has its content. A single-page app does not do this by itself.
  const { hash } = useLocation();
  const loaded = Boolean(status);
  useEffect(() => {
    if (!hash || !loaded) return;
    const target = document.getElementById(decodeURIComponent(hash.slice(1)));
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hash, loaded]);

  const say = (text, tone = 'ok') => setNotice({ tone, text });
  const twoFactorOn = Boolean(status?.account?.two_factor_enabled);
  const features = status?.features || {};

  // ---- actions
  async function run(key, fn, success) {
    if (busy) return;
    setBusy(key);
    setNotice({ tone: 'info', text: '' });
    try {
      await fn();
      if (success) say(success);
      await load();
    } catch (error) {
      say(error.message, 'error');
    } finally {
      setBusy('');
    }
  }

  async function beginSetup() {
    await run('2fa-setup', async () => {
      const data = await startTwoFactorSetup();
      setSetup({ qr: data.qr_code, secret: data.secret });
      setSetupCode('');
    });
  }

  async function finishSetup(event) {
    event.preventDefault();
    if (!/^\d{6}$/.test(setupCode.trim())) {
      say('Enter the 6-digit code shown in your authenticator app.', 'error');
      return;
    }
    await run('2fa-verify', async () => {
      const result = await confirmTwoFactorSetup(setupCode);
      setSetup(null);
      if (result?.recovery_codes) setCodes(result.recovery_codes);
    }, 'Two-factor authentication is on. From now on, sign-in asks for a code from your authenticator app.');
  }

  // where: 'device' (Windows Hello fingerprint / face / PIN, Touch ID, Face ID, Android) or 'external' (phone QR / key).
  async function addPasskey(where = 'device') {
    await run(`passkey-${where}`, async () => {
      await registerPasskey(where);
    }, where === 'device'
      ? 'Passkey added on this device. Next time, choose “Sign in with passkey” on the login page and use your fingerprint, face or PIN.'
      : 'Passkey added. Next time, choose “Sign in with passkey” on the login page.');
  }

  const passkeyBusy = busy === 'passkey-device' || busy === 'passkey-external';
  const passkeyButtons = (
    <>
      <button type="button" className="sc-btn sc-btn--primary" onClick={() => addPasskey('device')} disabled={passkeyBusy}>
        {busy === 'passkey-device' ? 'Waiting for your device…' : 'Use this device (fingerprint, face or PIN)'}
      </button>
      <button type="button" className="sc-btn" onClick={() => addPasskey('external')} disabled={passkeyBusy}>
        {busy === 'passkey-external' ? 'Waiting for your phone or key…' : 'Use a phone or security key'}
      </button>
    </>
  );

  const dialogs = {
    disable2fa: {
      title: 'Turn off two-factor authentication',
      description: <p>Your account will be protected by your password only. Your recovery codes stop working.</p>,
      confirmLabel: 'Turn off',
      danger: true,
      needCode: true,
      submit: async ({ password, code }) => {
        await disableTwoFactor(password, code);
        setDialog(null);
        say('Two-factor authentication is off.');
        await load();
      },
    },
    newCodes: {
      title: 'Create new recovery codes',
      description: <p>Your current recovery codes will stop working.</p>,
      confirmLabel: 'Create new codes',
      needCode: true,
      submit: async ({ password, code }) => {
        const result = await regenerateRecoveryCodes(password, code);
        setDialog(null);
        setCodes(result?.recovery_codes || null);
        await load();
      },
    },
    signOutAll: {
      title: 'Sign out everywhere',
      description: <p>Every session ends, including this one. You will need to sign in again.</p>,
      confirmLabel: 'Sign out everywhere',
      danger: true,
      needCode: twoFactorOn,
      submit: async ({ password, code }) => {
        await revokeAllSessions(password, code);
        setDialog(null);
        await refresh();
        navigate('/login', { replace: true });
      },
    },
    export: {
      title: 'Export your data',
      description: (
        <p>
          Downloads a JSON file with your account details, saved fingerprints, comparisons, image reports, signatures,
          passkey names, sessions and security activity. It never contains passwords, tokens or secret keys.
        </p>
      ),
      confirmLabel: 'Download export',
      needCode: twoFactorOn,
      submit: async ({ password, code }) => {
        await exportAccountData(password, code);
        setDialog(null);
        say('Your data export was downloaded.');
        await load();
      },
    },
    deleteAccount: {
      title: 'Delete your account permanently',
      description: (
        <>
          <p>This cannot be undone. The following are deleted immediately:</p>
          <ul className="sc-list">
            <li>your account, profile picture and settings</li>
            <li>saved fingerprints, comparisons, image reports and their signatures</li>
            <li>passkeys, two-factor settings, recovery codes, sessions and security activity</li>
          </ul>
          <p>Consider exporting your data first.</p>
        </>
      ),
      confirmLabel: 'Delete my account',
      danger: true,
      needCode: twoFactorOn,
      confirmWord: 'DELETE',
      submit: async ({ password, code, confirm }) => {
        await deleteAccount(password, code, confirm);
        setDialog(null);
        await refresh();
        navigate('/', { replace: true });
      },
    },
  };
  const active = dialog ? dialogs[dialog] : null;

  if (authStatus === 'anonymous') {
    return (
      <AppFrame current="security" className="tw-page--security">
        <main className="sc">
          <div className="sc-hero">
            <p className="tw-eyebrow">
              <FeatureIcon name="lock" size={15} /> Security Center
            </p>
            <h1 className="sc-hero__title">Account security</h1>
            <p className="sc-hero__lede">Log in to manage two-factor authentication, passkeys, sessions and your data.</p>
            <Link className="sc-btn sc-btn--primary" to="/login">
              Log in
            </Link>
          </div>
        </main>
      </AppFrame>
    );
  }

  const connectionSecure = window.location.protocol === 'https:';
  const account = status?.account;

  return (
    <AppFrame current="security" className="tw-page--security">
      <main className="sc">
        <header className="sc-hero">
          <p className="tw-eyebrow">
            <FeatureIcon name="lock" size={15} /> Security Center
          </p>
          <h1 className="sc-hero__title">Account security</h1>
          <p className="sc-hero__lede">
            Manage how you sign in, see where your account is signed in, review recent security activity and control your
            data. Everything shown here is read from the server for your account.
          </p>
          <nav className="sc-jump" aria-label="Sections">
            {[
              ['sc-overview', 'Overview'],
              ['sc-passkeys', 'Passkeys'],
              ['sc-2fa', 'Two-factor'],
              ['sc-sessions', 'Sessions'],
              ['sc-activity', 'Activity'],
              ['sc-data', 'Your data'],
            ].map(([id, label]) => (
              <a key={id} href={`#${id}`}>
                {label}
              </a>
            ))}
          </nav>
        </header>

        <Message tone={notice.tone}>{notice.text}</Message>
        {loadError && (
          <div className="sc-msg sc-msg--error" role="alert">
            {loadError}{' '}
            <button type="button" className="sc-btn sc-btn--small" onClick={load}>
              Try again
            </button>
          </div>
        )}
        {status && !features.activity_log && (
          <p className="sc-msg sc-msg--warn" role="status">
            Session details, the activity log and recovery codes become available after database migration 013 is applied
            (see backend/sql/013_security_center.sql). Everything else on this page already works.
          </p>
        )}

        {/* 1. overview */}
        <Section id="sc-overview" icon="shield" title="Security overview" description="Your account right now.">
          <div className="sc-tiles">
            <div className="sc-tile">
              <span className="sc-tile__label">Session</span>
              <span className="sc-tile__value">{authStatus === 'authenticated' ? 'Signed in' : 'Checking…'}</span>
            </div>
            <div className="sc-tile">
              <span className="sc-tile__label">E-mail</span>
              <span className="sc-tile__value">{account ? (account.email_verified ? 'Verified' : 'Not verified') : '—'}</span>
            </div>
            <div className="sc-tile">
              <span className="sc-tile__label">Two-factor</span>
              <span className="sc-tile__value">{account ? (twoFactorOn ? 'On' : 'Off') : '—'}</span>
            </div>
            <div className="sc-tile">
              <span className="sc-tile__label">Passkeys</span>
              <span className="sc-tile__value">{account ? account.passkeys : '—'}</span>
            </div>
            <div className="sc-tile">
              <span className="sc-tile__label">Active sessions</span>
              <span className="sc-tile__value">{account ? account.active_sessions : '—'}</span>
            </div>
            <div className="sc-tile">
              <span className="sc-tile__label">This connection</span>
              <span className="sc-tile__value">{connectionSecure ? 'HTTPS' : 'HTTP (local)'}</span>
            </div>
          </div>
          {account && account.passkeys === 0 && (
            <div className="sc-callout">
              <p className="sc-small">
                <strong>Sign in faster with a passkey.</strong> Use Windows Hello (fingerprint, face or PIN), your Android
                phone or your iPhone instead of typing your passphrase.
              </p>
              <div className="sc-callout__actions">{passkeyButtons}</div>
            </div>
          )}
        </Section>

        {/* 2. passkeys (near the top: the most requested sign-in setting) */}
        <Section
          id="sc-passkeys"
          icon="lock"
          title="Passkeys"
          description="Sign in with your device's fingerprint, face, PIN or a security key instead of a password."
        >
          <div className="sc-passkey-add">{passkeyButtons}</div>
          <ol className="sc-steps">
            <li>
              <strong>Use this device</strong> saves the passkey in Windows Hello on this laptop (or Touch ID / Face ID on
              a Mac, iPhone or iPad, or the screen lock on Android). Approve with your fingerprint, face or PIN.
            </li>
            <li>
              <strong>Use a phone or security key</strong> shows a QR code: scan it with your phone, or insert a key.
            </li>
            <li>Then sign out and choose <strong>Sign in with passkey</strong> on the login page.</li>
          </ol>
          {deviceReady === false && (
            <p className="sc-small sc-note" role="note">
              This browser reports no fingerprint, face or PIN sign-in on this device. On a Windows laptop, set up
              Windows Hello first (Windows Settings → Accounts → Sign-in options → Fingerprint or PIN), then reload this
              page. Until then you can use a phone or a security key.
            </p>
          )}
          <p className="sc-small">
            A passkey only works on the website where it was created. Passkeys made on a local test copy of TrustWeave
            (localhost) cannot sign in here, so add a new one on this page. Your password sign-in always keeps working.
          </p>
          {passkeys.length === 0 ? (
            <p className="sc-small">No passkeys yet.</p>
          ) : (
            <ul className="sc-items">
              {passkeys.map((p) => (
                <li key={p.id}>
                  <div>
                    <p className="sc-item__name">{p.name}</p>
                    <p className="sc-small">
                      Added {when(p.created_at)} · last used {when(p.last_used_at)}
                      {p.backed_up ? ' · synced' : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="sc-btn sc-btn--small"
                    onClick={() => {
                      if (window.confirm(`Remove the passkey "${p.name}"? You can add it again later.`)) {
                        run(`pk-${p.id}`, () => removePasskey(p.id), 'Passkey removed.');
                      }
                    }}
                    disabled={busy === `pk-${p.id}`}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* 3. two-factor */}
        <Section
          id="sc-2fa"
          icon="fingerprint"
          title="Two-factor authentication"
          description="After your password, sign-in also asks for a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password, ...)."
          actions={account && <Badge tone={twoFactorOn ? 'ok' : 'muted'}>{twoFactorOn ? 'On' : 'Off'}</Badge>}
        >
          {codes ? (
            <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
          ) : setup ? (
            <form className="sc-setup" onSubmit={finishSetup}>
              <ol className="sc-steps">
                <li>Scan this QR code with your authenticator app.</li>
                <li>Enter the 6-digit code the app shows.</li>
              </ol>
              <div className="sc-setup__grid">
                <img className="sc-qr" src={setup.qr} alt="QR code for your authenticator app" width="180" height="180" />
                <div>
                  <p className="sc-small">Cannot scan? Enter this key in the app:</p>
                  <code className="sc-secret">{setup.secret.match(/.{1,4}/g)?.join(' ')}</code>
                  <label className="sc-field" htmlFor="sc-setup-code">
                    <span>Code from the app</span>
                    <input
                      id="sc-setup-code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={setupCode}
                      onChange={(e) => setSetupCode(e.target.value.replace(/\D/g, ''))}
                      placeholder="123456"
                    />
                  </label>
                  <div className="sc-row">
                    <button type="submit" className="sc-btn sc-btn--primary" disabled={busy === '2fa-verify'}>
                      {busy === '2fa-verify' ? 'Checking…' : 'Turn on'}
                    </button>
                    <button type="button" className="sc-btn" onClick={() => setSetup(null)}>
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
            </form>
          ) : twoFactorOn ? (
            <div className="sc-row">
              <span className="sc-small">
                {account?.recovery_codes_remaining == null
                  ? 'Recovery codes are not available yet.'
                  : `${account.recovery_codes_remaining} unused recovery codes.`}
              </span>
              <button type="button" className="sc-btn" onClick={() => setDialog('newCodes')}>
                New recovery codes
              </button>
              <button type="button" className="sc-btn sc-btn--danger" onClick={() => setDialog('disable2fa')}>
                Turn off
              </button>
            </div>
          ) : (
            <button type="button" className="sc-btn sc-btn--primary" onClick={beginSetup} disabled={busy === '2fa-setup'}>
              {busy === '2fa-setup' ? 'Preparing…' : 'Set up two-factor authentication'}
            </button>
          )}
        </Section>

        {/* 4. protections */}
        <Section
          id="sc-protection"
          icon="hub"
          title="Account protection"
          description="Protections built into TrustWeave. Items marked “tested” are checked by the automated test suite."
        >
          <ul className="sc-protect">
            {(status?.protections || []).map((p) => {
              const state = STATE_LABEL[p.state] || { text: p.state, tone: 'muted' };
              return (
                <li key={p.key}>
                  <div>
                    <p className="sc-protect__name">{p.label}</p>
                    <p className="sc-protect__detail">{p.detail}</p>
                  </div>
                  <div className="sc-protect__badges">
                    <Badge tone={state.tone}>{state.text}</Badge>
                    {p.verified_by_tests && <Badge tone="muted">Tested</Badge>}
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>

        {/* 5. password */}
        <Section
          id="sc-password"
          icon="integrity"
          title="Password and sign-in"
          description="Changing your password signs you out everywhere. Forgotten passwords are reset with a single-use e-mail link that expires after 15 minutes."
          actions={
            <Link className="sc-btn" to="/profile">
              Change password
            </Link>
          }
        />

        {/* 6. sessions */}
        <Section
          id="sc-sessions"
          icon="dashboard"
          title="Active sessions"
          description="Where your account is signed in. Sessions end automatically after 7 days."
          actions={
            <>
              <button type="button" className="sc-btn" onClick={() => run('others', revokeOtherSessions, 'All other sessions were signed out.')} disabled={sessions.length < 2 || busy === 'others'}>
                Sign out other sessions
              </button>
              <button type="button" className="sc-btn sc-btn--danger" onClick={() => setDialog('signOutAll')}>
                Sign out everywhere
              </button>
            </>
          }
        >
          <ul className="sc-items">
            {sessions.map((s) => (
              <li key={s.id}>
                <div>
                  <p className="sc-item__name">
                    {s.device} {s.current && <Badge tone="ok">This device</Badge>}
                  </p>
                  <p className="sc-small">
                    Signed in {when(s.created_at)} · last active {when(s.last_active_at)} · expires {when(s.expires_at)}
                  </p>
                </div>
                {!s.current && (
                  <button type="button" className="sc-btn sc-btn--small" onClick={() => run(`s-${s.id}`, () => revokeSession(s.id), 'Session signed out.')} disabled={busy === `s-${s.id}`}>
                    Sign out
                  </button>
                )}
              </li>
            ))}
          </ul>
        </Section>

        {/* 7. activity */}
        <Section id="sc-activity" icon="history" title="Recent security activity" description="The last 50 events on your account, kept for 180 days.">
          {!events.available ? (
            <p className="sc-small">The activity log becomes available after database migration 013 is applied.</p>
          ) : events.events.length === 0 ? (
            <p className="sc-small">No activity recorded yet.</p>
          ) : (
            <ul className="sc-items sc-items--compact">
              {events.events.map((e) => (
                <li key={e.id}>
                  <div>
                    <p className={`sc-item__name${e.type === 'login_failed' ? ' sc-warn-text' : ''}`}>{e.label}</p>
                    <p className="sc-small">
                      {when(e.created_at)} · {e.device}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* 8. cookie */}
        <Section id="sc-cookie" icon="shield" title="Session and cookie protection" description="How your sign-in is kept safe in the browser.">
          <dl className="sc-facts">
            <div>
              <dt>Session cookie</dt>
              <dd>HttpOnly (not readable by scripts){status?.cookie?.secure ? ', Secure (HTTPS only)' : ''}</dd>
            </div>
            <div>
              <dt>Cross-site protection</dt>
              <dd>SameSite=Lax and an origin check on every change</dd>
            </div>
            <div>
              <dt>Session lifetime</dt>
              <dd>{status?.cookie?.lifetime_days ?? 7} days, enforced by the server</dd>
            </div>
            <div>
              <dt>Server address</dt>
              <dd>
                <code>{apiDisplayUrl()}</code>
              </dd>
            </div>
          </dl>
          {!status?.cookie?.secure && (
            <p className="sc-small">
              The Secure cookie flag needs HTTPS. It is switched on automatically when TrustWeave runs in production.
            </p>
          )}
        </Section>

        {/* 9. data */}
        <Section
          id="sc-data"
          icon="report"
          title="Privacy and your data"
          description="Download a copy of everything TrustWeave stores about you, as a JSON file."
          actions={
            <button type="button" className="sc-btn sc-btn--primary" onClick={() => setDialog('export')}>
              Export my data
            </button>
          }
        />

        {/* 10. deletion */}
        <Section
          id="sc-delete"
          icon="alert"
          title="Delete account"
          description="Permanently deletes your account and all your saved records. This cannot be undone."
          actions={
            <button type="button" className="sc-btn sc-btn--danger" onClick={() => setDialog('deleteAccount')}>
              Delete my account
            </button>
          }
        />
      </main>

      <ReauthDialog
        open={Boolean(active)}
        title={active?.title}
        description={active?.description}
        confirmLabel={active?.confirmLabel}
        danger={active?.danger}
        needCode={active?.needCode}
        confirmWord={active?.confirmWord}
        onSubmit={active ? active.submit : async () => {}}
        onClose={() => setDialog(null)}
      />
    </AppFrame>
  );
}
