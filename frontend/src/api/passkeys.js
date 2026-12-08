
const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000'
).replace(/\/+$/, '');

// Server round trips only (the passkey prompt itself is not timed): a stalled server fails with a clear message
// instead of leaving the button busy forever.
const REQUEST_TIMEOUT_MS = 20000;

function detailText(detail) {
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length && typeof detail[0]?.msg === 'string') return detail[0].msg;
  return '';
}

async function apiRequest(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      signal: controller.signal,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
  } catch {
    throw new Error(
      controller.signal.aborted
        ? 'The server took too long to respond. Please try again.'
        : 'Could not reach the TrustWeave server. Check your connection and try again.',
    );
  } finally {
    clearTimeout(timer);
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      detailText(data.detail) || `Passkey request failed (${response.status}).`
    );
  }

  return data;
}

export async function registerPasskey() {
  // 1. Request registration options from the backend.
  const registration = await apiRequest(
    '/api/auth/passkeys/register/options',
    { method: 'POST' }
  );

  // 2. Open the browser's native Passkey registration prompt.
  const { startRegistration } = await import('@simplewebauthn/browser');

  const credential = await startRegistration({
    optionsJSON: registration.options,
  });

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

export async function authenticatePasskey() {
  const authentication = await apiRequest(
    '/api/auth/passkeys/authenticate/options',
    { method: 'POST' }
  );

  const { startAuthentication } = await import(
    '@simplewebauthn/browser'
  );

  const credential = await startAuthentication({
    optionsJSON: authentication.options,
  });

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