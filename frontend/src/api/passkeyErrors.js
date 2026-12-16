// Turns WebAuthn / passkey failures into plain messages. Browsers deliberately report a cancelled prompt, a timeout
// and "no passkey for this site" as the same NotAllowedError (for privacy), so the sign-in message covers all three.
// The raw browser text (which can include a specification URL) is never shown to the user.

export const SIGN_IN_FALLBACK =
  'Sign in with your email and passphrase instead. Passkeys created on another site or on a local test copy of ' +
  'TrustWeave do not work here; after signing in you can add a new passkey on the Security page.';

const MESSAGES = {
  authentication: {
    NotAllowedError: `Passkey sign-in was cancelled, timed out, or no TrustWeave passkey was found on this device. ${SIGN_IN_FALLBACK}`,
    AbortError: `Passkey sign-in was cancelled. ${SIGN_IN_FALLBACK}`,
    SecurityError: 'Passkeys only work on the official TrustWeave address (https://trust-weave.vercel.app).',
    NotSupportedError: `This browser or device cannot use passkeys. ${SIGN_IN_FALLBACK}`,
    unsupported: `This browser or device cannot use passkeys. ${SIGN_IN_FALLBACK}`,
    other: `Passkey sign-in did not complete. ${SIGN_IN_FALLBACK}`,
  },
  registration: {
    NotAllowedError: 'Passkey setup was cancelled or timed out. Nothing was changed; you can try again at any time.',
    AbortError: 'Passkey setup was cancelled. Nothing was changed.',
    InvalidStateError: 'This device already has a passkey for your TrustWeave account. You can use it to sign in.',
    SecurityError: 'Passkeys can only be added on the official TrustWeave address (https://trust-weave.vercel.app).',
    NotSupportedError: 'This browser or device cannot create passkeys. Your password sign-in still works.',
    ConstraintError: 'This device cannot meet the passkey security requirements (screen lock or biometric check).',
    unsupported: 'This browser or device cannot create passkeys. Your password sign-in still works.',
    other: 'Passkey setup did not complete. Nothing was changed; please try again.',
  },
};

export class PasskeyError extends Error {
  constructor(message, kind, cause) {
    super(message, { cause });
    this.name = 'PasskeyError';
    this.kind = kind;
  }
}

/** True for errors raised by the browser's passkey prompt (not by TrustWeave's server). */
export function isWebAuthnError(error) {
  return Boolean(error) && (typeof error.code === 'string' && error.code.startsWith('ERROR_')
    || ['NotAllowedError', 'AbortError', 'InvalidStateError', 'SecurityError', 'NotSupportedError',
      'ConstraintError', 'UnknownError'].includes(error.name));
}

/**
 * A user-friendly PasskeyError for a failure during `stage` ('authentication' | 'registration').
 * Server errors (already written for users) pass through unchanged.
 */
export function friendlyPasskeyError(error, stage) {
  if (error instanceof PasskeyError || !isWebAuthnError(error)) return error;
  const table = MESSAGES[stage] || MESSAGES.authentication;
  const name = error.name === 'WebAuthnError' ? error.cause?.name : error.name;
  const code = error.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' ? 'InvalidStateError' : name;
  const kind = table[code] ? code : 'other';
  return new PasskeyError(table[kind], kind === 'NotAllowedError' || kind === 'AbortError' ? 'cancelled' : kind, error);
}

// Added after a failed "This device" setup: the usual cause is that Windows Hello (or the phone's screen lock) is not
// set up yet, so the browser can only offer a phone or a security key.
export const DEVICE_SETUP_HINT =
  'If this laptop has a fingerprint reader, check that Windows Hello is set up (Windows Settings → Accounts → ' +
  'Sign-in options → Fingerprint or PIN), then try again. You can also choose "Phone or security key".';

/** Like friendlyPasskeyError, plus the Windows Hello hint when a passkey on this device could not be created. */
export function friendlyDeviceSetupError(error) {
  const friendly = friendlyPasskeyError(error, 'registration');
  if (!(friendly instanceof PasskeyError) || friendly.kind === 'InvalidStateError') return friendly;
  return new PasskeyError(`${friendly.message} ${DEVICE_SETUP_HINT}`, friendly.kind, error);
}

export function unsupportedPasskeyError(stage) {
  const table = MESSAGES[stage] || MESSAGES.authentication;
  return new PasskeyError(table.unsupported, 'unsupported');
}
