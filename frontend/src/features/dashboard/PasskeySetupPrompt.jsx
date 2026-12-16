import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { FeatureIcon } from '../FeatureIcon.jsx';
import { listPasskeys } from '../../api/security.js';
import { deviceCanCreatePasskey, registerPasskey } from '../../api/passkeys.js';

// Offers passkey (fingerprint / face / PIN) sign-in to a signed-in user who has no passkey yet: the step after
// "register → verify email → log in". "Not now" hides it on this browser for this account; the Security page always
// keeps the full Passkeys section. Nothing here changes how a passkey is verified (user verification is required).

const dismissKey = (userId) => `tw-passkey-prompt-dismissed:${userId}`;

function wasDismissed(userId) {
  try {
    return window.localStorage.getItem(dismissKey(userId)) === '1';
  } catch {
    return false;
  }
}

export default function PasskeySetupPrompt({ userId }) {
  // 'checking' | 'show' | 'busy' | 'done' | 'hidden'
  const [state, setState] = useState(() => (!userId || wasDismissed(userId) ? 'hidden' : 'checking'));
  const [deviceReady, setDeviceReady] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (state !== 'checking') return undefined;
    let alive = true;
    Promise.all([listPasskeys(), deviceCanCreatePasskey()])
      .then(([data, ready]) => {
        if (!alive) return;
        setDeviceReady(ready);
        setState((data?.passkeys || []).length === 0 ? 'show' : 'hidden');
      })
      .catch(() => alive && setState('hidden'));
    return () => {
      alive = false;
    };
    // Checked once per account (the component is keyed by user id).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (state === 'checking' || state === 'hidden') return null;

  const dismiss = () => {
    try {
      window.localStorage.setItem(dismissKey(userId), '1');
    } catch {
      /* private mode: hidden for this visit only */
    }
    setState('hidden');
  };

  const setUp = async () => {
    setError('');
    setState('busy');
    try {
      await registerPasskey('device');
      setState('done');
    } catch (problem) {
      setError(problem.message);
      setState('show');
    }
  };

  if (state === 'done') {
    return (
      <section className="tw-pk-prompt tw-pk-prompt--done" role="status">
        <FeatureIcon name="check" size={22} />
        <p>
          <strong>Passkey added.</strong> Next time, choose <strong>Sign in with passkey</strong> on the login page and
          use your fingerprint, face or PIN. Manage passkeys any time on the{' '}
          <Link to="/security#sc-passkeys">Security page</Link>.
        </p>
      </section>
    );
  }

  return (
    <section className="tw-pk-prompt" aria-labelledby="pk-prompt-title">
      <div className="tw-pk-prompt__icon" aria-hidden="true">
        <FeatureIcon name="fingerprint" size={26} />
      </div>
      <div className="tw-pk-prompt__body">
        <h2 id="pk-prompt-title">Sign in with your fingerprint next time</h2>
        <p>
          Set up a passkey and sign in with Windows Hello (fingerprint, face or PIN), Touch ID, Face ID or your Android
          screen lock instead of typing your passphrase. Your passphrase keeps working.
        </p>
        {deviceReady === false && (
          <p className="tw-pk-prompt__note">
            This browser reports no fingerprint, face or PIN sign-in on this device. On Windows, turn on Windows Hello in
            Settings → Accounts → Sign-in options, then reload. Or use a phone or security key from the Security page.
          </p>
        )}
        {error && (
          <p className="tw-pk-prompt__error" role="alert">
            {error}
          </p>
        )}
        <div className="tw-pk-prompt__actions">
          <button type="button" className="tw-btn tw-btn--primary" onClick={setUp} disabled={state === 'busy'}>
            <FeatureIcon name="fingerprint" size={18} />
            {state === 'busy' ? 'Waiting for your device…' : 'Set up a passkey on this device'}
          </button>
          <Link className="tw-btn" to="/security#sc-passkeys">
            Other options
          </Link>
          <button type="button" className="tw-btn tw-btn--ghost" onClick={dismiss} disabled={state === 'busy'}>
            Not now
          </button>
        </div>
      </div>
    </section>
  );
}
