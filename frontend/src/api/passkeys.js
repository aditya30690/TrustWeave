
import { API_BASE_URL } from './config.js';
import { UNREACHABLE_MESSAGE, fetchWithRetry, isGatewayStatus } from './http.js';
import { friendlyDeviceSetupError, friendlyPasskeyError, unsupportedPasskeyError } from './passkeyErrors.js';

// Server round trips only (the passkey prompt itself is not timed): a stalled server fails with a clear message
// instead of leaving the button busy forever.
const REQUEST_TIMEOUT_MS = 20000;

function detailText(detail) {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length && typeof detail[0]?.msg === 'string') return detail[0].msg;
  return '';
}

async function apiRequest(path, options = {}) {
  // Challenge requests (/options) only create a new challenge, so they are retried a limited number of times when
  // the server is unreachable. Verification requests are sent exactly once.
  let response;
  try {
    response = await fetchWithRetry(
      `${API_BASE_URL}${path}`,
      {
        ...options,
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          ...(options.body ? { 'Content-Type': 'application/json' } : {}),
          ...options.headers,
        },
      },
      { timeoutMs: REQUEST_TIMEOUT_MS, retry: /\/options$/.test(path) },
    );
  } catch (error) {
    throw new Error(
      error && error.message === 'TIMEOUT'
        ? 'The server took too long to respond. Please try again.'
        : 'Could not reach the TrustWeave server. Check your connection and try again.',
      { cause: error },
    );
  }
  if (isGatewayStatus(response.status)) throw new Error(UNREACHABLE_MESSAGE);

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      detailText(data.detail) || `Passkey request failed (${response.status}).`
    );
  }

  return data;
}

/**
 * True when this device has a built-in authenticator that verifies the user (Windows Hello fingerprint / face / PIN,
 * Touch ID, Face ID, Android screen lock). False when it is missing or not set up, or the browser cannot tell.
 */
export async function deviceCanCreatePasskey() {
  try {
    return Boolean(
      typeof window !== 'undefined' && window.PublicKeyCredential
        && await window.PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.(),
    );
  } catch {
    return false;
  }
}

/**
 * Creates a passkey for the signed-in account.
 * `where`: 'device' = this device's own authenticator (Windows Hello fingerprint/face/PIN, Touch ID, Face ID, Android),
 * 'external' = a phone (QR code) or a security key, undefined = let the browser offer everything.
 * User verification (biometric or screen lock) is required in every case.
 */
export async function registerPasskey(where) {
  const attachment = where === 'device' ? 'platform' : where === 'external' ? 'cross-platform' : undefined;
  // 1. Request registration options from the backend.
  const registration = await apiRequest(
    '/api/auth/passkeys/register/options',
    { method: 'POST', body: JSON.stringify(attachment ? { attachment } : {}) }
  );

  // 2. Open the browser's native Passkey registration prompt.
  const { startRegistration, browserSupportsWebAuthn } = await preloadPasskeySupport();
  if (!browserSupportsWebAuthn()) throw unsupportedPasskeyError('registration');

  let credential;
  try {
    credential = await startRegistration({
      optionsJSON: registration.options,
    });
  } catch (error) {
    throw where === 'device' ? friendlyDeviceSetupError(error) : friendlyPasskeyError(error, 'registration');
  }

  // 3. Send the authenticator response for server verification.
  const result = await apiRequest(
    '/api/auth/passkeys/register/verify',
    {
      method: 'POST',
      body: JSON.stringify({
        challenge_id: registration.challenge_id,
        credential,
      }),
    }
  );

  return result;
}

// The WebAuthn helper is a separate chunk. Loading it while the server prepares the challenge (instead of after)
// removes one sequential download from the sign-in; preloadPasskeySupport() lets the login page fetch it early.
let webauthnModule;
export function preloadPasskeySupport() {
  webauthnModule ||= import('@simplewebauthn/browser').catch((error) => {
    webauthnModule = undefined; // a failed download is retried on the next attempt
    throw error;
  });
  return webauthnModule;
}

export async function authenticatePasskey() {
  const [authentication, { startAuthentication, browserSupportsWebAuthn }] = await Promise.all([
    apiRequest('/api/auth/passkeys/authenticate/options', { method: 'POST' }),
    preloadPasskeySupport(),
  ]);
  if (!browserSupportsWebAuthn()) throw unsupportedPasskeyError('authentication');

  let credential;
  try {
    credential = await startAuthentication({
      optionsJSON: authentication.options,
    });
  } catch (error) {
    // Cancelled, timed out or no passkey for this site: a clear message and the password fallback, never the raw
    // browser text. The user verification requirement (biometric / screen lock) is unchanged.
    throw friendlyPasskeyError(error, 'authentication');
  }

  return await apiRequest(
    '/api/auth/passkeys/authenticate/verify',
    {
      method: 'POST',
      body: JSON.stringify({
        challenge_id: authentication.challenge_id,
        credential,
      }),
    }
  );
}