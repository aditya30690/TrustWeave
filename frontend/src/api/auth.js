
/**
 * TrustWeave Authentication API Client
 *
 * Handles registration, login, current-session checks, and logout.
 * Uses secure HttpOnly session cookies managed by the backend.
 * Never stores passwords or session tokens in browser storage.
 */

import { API_BASE_URL } from './config.js';
import { UNREACHABLE_MESSAGE, fetchWithRetry, isGatewayStatus } from './http.js';

const REQUEST_TIMEOUT_MS = 15000;

const MESSAGES = {
  conflict: "An account with this email already exists.",
  credentials: "Invalid email or password.",
  validation: "Please check your details and try again.",
  server: "The TrustWeave server encountered an error. Please try again.",
  network:
    "Cannot reach the TrustWeave server. Check that the backend is running (it can take a moment to start), then try again.",
  timeout: "The TrustWeave server took too long to respond. Please try again.",
  unreachable: UNREACHABLE_MESSAGE,
  database:
    "The TrustWeave database is temporarily unavailable, so you cannot sign in or register right now. Please try again in a few minutes.",
  unavailable: "The TrustWeave server is temporarily unavailable. Please try again in a few minutes.",
  unauthenticated: "Your session has expired. Please log in again.",
};

// Tells the shared sign-in state that the server no longer accepts the session (see AuthContext).
export const SESSION_EXPIRED_EVENT = "trustweave-session-expired";

export function announceSessionExpired() {
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

// 503 answers: the database (code "database_unavailable") or the server itself is temporarily unavailable.
function unavailableFailure(data, extra = {}) {
  const database = data && data.code === "database_unavailable";
  return failure(database ? "database" : "unavailable", {
    message:
      typeof data?.detail === "string" && data.detail
        ? data.detail
        : database
          ? MESSAGES.database
          : MESSAGES.unavailable,
    ...extra,
  });
}

function failure(kind, extra = {}) {
  return {
    ok: false,
    kind,
    message: MESSAGES[kind] || MESSAGES.server,
    fieldErrors: {},
    ...extra,
  };
}

function collectFieldErrors(detail) {
  const fieldErrors = {};

  if (!Array.isArray(detail)) {
    return fieldErrors;
  }

  for (const item of detail) {
    if (!item || typeof item !== "object") continue;

    const field =
      typeof item.field === "string"
        ? item.field
        : Array.isArray(item.loc)
          ? item.loc[item.loc.length - 1]
          : null;

    const message =
      typeof item.message === "string"
        ? item.message
        : typeof item.msg === "string"
          ? item.msg
          : null;

    if (
      typeof field === "string" &&
      message &&
      !fieldErrors[field]
    ) {
      fieldErrors[field] = message;
    }
  }

  return fieldErrors;
}

async function request(path, options = {}) {
  // Reads are retried a limited number of times when the server is unreachable; writes are sent exactly once.
  const method = (options.method || "GET").toUpperCase();
  const response = await fetchWithRetry(
    `${API_BASE_URL}${path}`,
    {
      ...options,
      credentials: "include",
      headers: {
        Accept: "application/json",
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
    },
    { timeoutMs: REQUEST_TIMEOUT_MS, retry: method === "GET" },
  );
  // 502 / 504 / 530 come from Vercel or Cloudflare, never from the backend: the server could not be reached.
  if (isGatewayStatus(response.status)) throw new Error("UNREACHABLE");
  return response;
}

function connectionFailure(error, extra = {}) {
  const message = error && error.message;
  return failure(message === "TIMEOUT" ? "timeout" : message === "UNREACHABLE" ? "unreachable" : "network", extra);
}

async function post(path, body) {
  let response;

  try {
    response = await request(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
  } catch (error) {
    return connectionFailure(error);
  }

  let data = null;

  try {
    data = await response.json();
  } catch {
    // Some successful responses, such as logout, have no JSON body.
  }

  if (!response.ok) {
  if (response.status === 401) {
    return failure("credentials");
  }

  if (response.status === 403) {
    return {
      ...failure("server"),
      kind: "forbidden",
      message:
        typeof data?.detail === "string"
          ? data.detail
          : "Please verify your email address before logging in.",
    };
  }

  if (response.status === 409) {
    return failure("conflict");
  }

  if (response.status === 422) {
    return failure("validation", {
      fieldErrors: collectFieldErrors(data?.detail),
    });
  }

  if (response.status === 503) {
    return unavailableFailure(data);
  }

  if (response.status === 429) {
    return {
      ...failure("server"),
      kind: "rate_limit",
      message:
        data?.detail ||
        "Too many failed login attempts. Please try again later.",
      retryAfter: response.headers.get("Retry-After"),
    };
  }

  return failure("server");
}

  if (response.status === 204) {
    return { ok: true };
  }

  if (!data || typeof data !== "object") {
    return failure("server");
  }

  // An account with two-factor authentication answers the password step with a challenge, not a session.
  if (path === "/api/auth/login" && data.two_factor_required && typeof data.challenge_token === "string") {
    return {
      ok: false,
      kind: "two_factor",
      challengeToken: data.challenge_token,
      message: "",
      fieldErrors: {},
    };
  }

  // Login and registration return { user: ... }.
  if (path.endsWith("/login") || path.endsWith("/login-recovery")) {
    if (!data.user || typeof data.user !== "object") {
      return failure("server");
    }

    return {
      ok: true,
      user: data.user,
    };
  }

  return {
    ok: true,
    data,
  };
}

/**
 * Register an account.
 * The backend currently creates the account without automatically logging in.
 */
/**
 * Register an account.
 */
export function registerUser({ name, email, password }) {
  return post("/api/auth/register", {
    name: name.trim(),
    email: email.trim().toLowerCase(),
    password,
  });
}

/**
 * Verify an account using the token received by email.
 */
export function verifyEmail(token) {
  return post("/api/auth/verify-email", { token });
}

// Password reset. Same error handling as post(), except that a 400 ("invalid or expired link") shows the server's
// message instead of a generic error.
async function postPasswordReset(path, body) {
  let response;
  try {
    response = await request(path, { method: "POST", body: JSON.stringify(body) });
  } catch (error) {
    return connectionFailure(error);
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // no JSON body
  }

  if (response.ok) return { ok: true, data };
  if (response.status === 422) return failure("validation", { fieldErrors: collectFieldErrors(data?.detail) });
  if (response.status === 503) return unavailableFailure(data);
  if (response.status === 429) {
    return {
      ...failure("server"),
      kind: "rate_limit",
      message: typeof data?.detail === "string" ? data.detail : "Too many requests. Please wait a few minutes and try again.",
      retryAfter: response.headers.get("Retry-After"),
    };
  }
  if (response.status === 400 && typeof data?.detail === "string") {
    return { ...failure("server"), kind: "invalid_link", message: data.detail };
  }
  return failure("server");
}

/**
 * Ask for a password reset email. The answer is the same whether or not the account exists.
 */
export function requestPasswordReset(email) {
  return postPasswordReset("/api/auth/forgot-password", { email });
}

/**
 * Set a new password with the single-use token from the reset email.
 */
export function resetPassword(token, newPassword) {
  return postPasswordReset("/api/auth/reset-password", { token, new_password: newPassword });
}

/**
 * Log in and receive the HttpOnly session cookie from the backend.
 */
export function loginUser({ email, password }) {
  return post("/api/auth/login", {
    email: email.trim().toLowerCase(),
    password,
  });
}

/**
 * Second sign-in step for accounts with two-factor authentication: a 6-digit authenticator code.
 * Returns { ok: true, user } or a failure (kind "credentials" = wrong or expired code, "rate_limit", ...).
 */
export function verifyTwoFactorLogin(challengeToken, code) {
  return post("/api/auth/2fa/login", { challenge_token: challengeToken, code: String(code).trim() });
}

/**
 * Second sign-in step with a single-use recovery code instead of an authenticator code.
 */
export function verifyRecoveryLogin(challengeToken, recoveryCode) {
  return post("/api/auth/2fa/login-recovery", {
    challenge_token: challengeToken,
    recovery_code: String(recoveryCode).trim(),
  });
}

/**
 * Retrieve the currently authenticated user.
 * Returns { ok: true, user } or { ok: false, ... }.
 */
export async function getCurrentUser() {
  try {
    const response = await request("/api/auth/me", {
      method: "GET",
    });

    if (response.status === 401) {
      return {
        ok: false,
        authenticated: false,
        user: null,
      };
    }

    if (response.status === 503) {
      let data = null;
      try {
        data = await response.json();
      } catch {
        // No JSON body.
      }
      return unavailableFailure(data, { authenticated: false, user: null });
    }

    if (!response.ok) {
      return failure("server", {
        authenticated: false,
        user: null,
      });
    }

    const user = await response.json();

    return {
      ok: true,
      authenticated: true,
      user,
    };
  } catch (error) {
    return connectionFailure(error, {
      authenticated: false,
      user: null,
    });
  }
}


/**
 * Change the name of the logged-in user.
 * Returns { ok: true, user } or { ok: false, kind, message, fieldErrors }.
 */
export async function updateProfile({ name }) {
  let response;

  try {
    response = await request("/api/auth/me", {
      method: "PATCH",
      body: JSON.stringify({ name: name.trim() }),
    });
  } catch (error) {
    return connectionFailure(error);
  }

  let data = null;

  try {
    data = await response.json();
  } catch {
    // An error response may have no JSON body.
  }

  if (!response.ok) {
    if (response.status === 401) {
      announceSessionExpired();
      return failure("unauthenticated", {
        message: "Your session has expired. Please log in again.",
        authenticated: false,
      });
    }

    if (response.status === 503) {
      return unavailableFailure(data);
    }

    if (response.status === 422) {
      return failure("validation", {
        fieldErrors: collectFieldErrors(data?.detail),
      });
    }

    return failure("server");
  }

  if (!data || typeof data !== "object") {
    return failure("server");
  }

  return {
    ok: true,
    user: data,
  };
}

/**
 * Log out on the server and revoke the current session.
 */


/**
 * Change the password of the currently authenticated user.
 */
export async function changePassword({
  current_password,
  new_password,
}) {
  let response;

  try {
    response = await request("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({
        current_password,
        new_password,
      }),
    });
  } catch (error) {
    return connectionFailure(error);
  }

  let data = null;

  try {
    data = await response.json();
  } catch {
    // Handle responses without a JSON body.
  }

  if (!response.ok) {
    if (response.status === 401) {
      announceSessionExpired();
      return failure("unauthenticated", {
        message: "Your session has expired. Please log in again.",
      });
    }

    if (response.status === 503) {
      return unavailableFailure(data);
    }

    if (response.status === 400) {
      return {
        ok: false,
        kind: "validation",
        message: data?.detail || "Unable to change password.",
        fieldErrors: {},
      };
    }

    if (response.status === 422) {
      return failure("validation", {
        fieldErrors: collectFieldErrors(data?.detail),
      });
    }

    return failure("server");
  }

  return {
    ok: true,
    message: data?.message || "Password changed successfully.",
  };
}



export async function logoutUser() {
  try {
    const response = await request("/api/auth/logout", {
      method: "POST",
    });

    // 401: the server no longer has this session (it expired), so the user is already logged out there.
    if (!response.ok && response.status !== 401) {
      return failure("server");
    }

    return { ok: true };
  } catch (error) {
    return connectionFailure(error);
  }
}

/**
 * Retrieve the logged-in user's email notification preferences.
 */
export async function getNotificationPreferences() {
  let response;

  try {
    response = await request("/api/auth/notification-preferences", {
      method: "GET",
    });
  } catch (error) {
    return connectionFailure(error);
  }

  let data = null;

  try {
    data = await response.json();
  } catch {
    // Handle invalid or empty responses.
  }

  if (!response.ok) {
    if (response.status === 401) {
      announceSessionExpired();
      return failure("unauthenticated", {
        message: "Your session has expired. Please log in again.",
      });
    }

    if (response.status === 503) {
      return unavailableFailure(data);
    }

    return failure("server");
  }

  return {
    ok: true,
    data,
  };
}

/**
 * Save the logged-in user's email notification preferences.
 */
export async function updateNotificationPreferences(preferences) {
  let response;

  try {
    response = await request("/api/auth/notification-preferences", {
      method: "PUT",
      body: JSON.stringify(preferences),
    });
  } catch (error) {
    return connectionFailure(error);
  }

  let data = null;

  try {
    data = await response.json();
  } catch {
    // Handle invalid or empty responses.
  }

  if (!response.ok) {
    if (response.status === 401) {
      announceSessionExpired();
      return failure("unauthenticated", {
        message: "Your session has expired. Please log in again.",
      });
    }

    if (response.status === 503) {
      return unavailableFailure(data);
    }

    if (response.status === 422) {
      return failure("validation", {
        fieldErrors: collectFieldErrors(data?.detail),
      });
    }

    return failure("server");
  }

  return {
    ok: true,
    data,
  };
}
