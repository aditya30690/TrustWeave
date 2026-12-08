// Client for the Security Center: /api/auth/security/*, two-factor authentication and passkey management.
// Every call sends the HttpOnly session cookie; nothing here reads or stores tokens.
import { API_BASE_URL } from './verification';
import { announceSessionExpired } from './auth';

const BASE = String(API_BASE_URL).replace(/\/+$/, '');
const TIMEOUT_MS = 20000;

export class SecurityApiError extends Error {
  constructor(message, status = 0, retryAfter = null) {
    super(message);
    this.name = 'SecurityApiError';
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function call(method, path, body, { raw = false } = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      credentials: 'include',
      headers: body ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new SecurityApiError(
      error && error.name === 'TimeoutError'
        ? 'The TrustWeave server took too long to respond. Please try again.'
        : 'Cannot reach the TrustWeave server. Check that the backend is running.',
    );
  }

  if (response.ok) {
    if (raw) return response;
    if (response.status === 204) return null;
    return response.json().catch(() => null);
  }

  let detail = '';
  try {
    const data = await response.json();
    detail = typeof data?.detail === 'string' ? data.detail : Array.isArray(data?.detail) ? data.detail[0]?.message || '' : '';
  } catch {
    /* no JSON body */
  }
  if (response.status === 401) {
    announceSessionExpired();
    throw new SecurityApiError('Your session has ended. Please log in again.', 401);
  }
  if (response.status === 429) {
    throw new SecurityApiError(detail || 'Too many attempts. Please wait a few minutes.', 429, response.headers.get('Retry-After'));
  }
  if (response.status === 503) {
    throw new SecurityApiError(detail || 'This feature is temporarily unavailable. Please try again later.', 503);
  }
  throw new SecurityApiError(detail || `The request failed (HTTP ${response.status}).`, response.status);
}

// ---------- status, sessions, activity
export const getSecurityStatus = () => call('GET', '/api/auth/security/status');
export const listSessions = () => call('GET', '/api/auth/security/sessions');
export const revokeSession = (id) => call('POST', `/api/auth/security/sessions/${encodeURIComponent(id)}/revoke`);
export const revokeOtherSessions = () => call('POST', '/api/auth/security/sessions/revoke-others');
export const revokeAllSessions = (password, code) =>
  call('POST', '/api/auth/security/sessions/revoke-all', { password, code: code || null });
export const listSecurityEvents = () => call('GET', '/api/auth/security/events');

// ---------- data export and account deletion
export async function exportAccountData(password, code) {
  const response = await call('POST', '/api/auth/security/export', { password, code: code || null }, { raw: true });
  const blob = await response.blob();
  const match = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = match ? match[1] : 'trustweave-export.json';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const deleteAccount = (password, code, confirm) =>
  call('POST', '/api/auth/security/delete-account', { password, code: code || null, confirm });

// ---------- two-factor authentication
export const getTwoFactorStatus = () => call('GET', '/api/auth/2fa/status');
export const startTwoFactorSetup = () => call('POST', '/api/auth/2fa/setup');
export const confirmTwoFactorSetup = (code) => call('POST', '/api/auth/2fa/verify-setup', { code: String(code).trim() });
export const disableTwoFactor = (password, code) => call('POST', '/api/auth/2fa/disable', { password, code: String(code).trim() });
export const regenerateRecoveryCodes = (password, code) =>
  call('POST', '/api/auth/2fa/recovery-codes', { password, code: String(code).trim() });

// ---------- passkeys
export const listPasskeys = () => call('GET', '/api/auth/passkeys');
export const removePasskey = (id) => call('DELETE', `/api/auth/passkeys/${encodeURIComponent(id)}`);
