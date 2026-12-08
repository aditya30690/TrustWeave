import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SESSION_EXPIRED_EVENT, getCurrentUser, logoutUser } from '../api/auth';
import { AuthContext } from './authContextValue.js';

// One shared sign-in state for the whole app, so every page (and a reusable profile menu) reads the same answer.
//
// It relies on the existing HttpOnly session cookie. The browser sends that cookie by itself; nothing here reads,
// stores or sends a token, and nothing is written to localStorage or sessionStorage. The only source of truth is the
// server: GET /api/auth/me (through getCurrentUser) and POST /api/auth/logout (through logoutUser).
//
// status:
//   'loading'        the first check has not finished yet
//   'authenticated'  the server says there is a logged-in user (see `user`)
//   'anonymous'      the server says nobody is logged in (a normal 401, not an error)
//   'error'          the server could not be asked, so the state is unknown (see `error`)
//
// refresh() asks the server again. Call it after a successful login. While it runs, the current state stays on
// screen instead of flashing back to "loading". If it fails for a reason other than 401 (server down, network), a
// user who was already known stays logged in on screen and `error` explains the problem, because a network failure
// does not mean the session ended.
//
// logout() ends the session on the server first. The page only becomes logged out when the server confirms. If the
// request fails, the user stays logged in and `logoutError` says why.

const INITIAL = { status: 'loading', user: null, error: '', errorKind: '' };

// When the server cannot be asked (backend restarting, database briefly unavailable), the check is repeated a few
// times with growing pauses, then it stops. GET /api/auth/me only reads, so repeating it is safe. After the last
// attempt nothing more happens automatically except when the browser comes back online or the tab becomes visible
// again (at most once every RETRY_ON_RETURN_MS), and the profile menu offers a manual retry.
const RETRY_DELAYS_MS = [4000, 12000, 30000];
const RETRY_ON_RETURN_MS = 15000;
const UNKNOWN_ERROR = 'Could not check your sign-in status. Please try again.';

export function AuthProvider({ children }) {
  const [auth, setAuth] = useState(INITIAL);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  const mounted = useRef(true);
  const epoch = useRef(0); // goes up on logout, so an older "who am I" answer can never log the user back in
  const pending = useRef(null); // the check in progress: { epoch, promise }
  const loggingOutRef = useRef(false);

  const refresh = useCallback(() => {
    // Share one request between callers (React StrictMode runs effects twice in development).
    if (pending.current && pending.current.epoch === epoch.current) return pending.current.promise;

    const startedAt = epoch.current;
    const promise = getCurrentUser()
      .then((result) => {
        if (!mounted.current || epoch.current !== startedAt) return;

        if (result.ok && result.user && typeof result.user === 'object') {
          setAuth({ status: 'authenticated', user: result.user, error: '', errorKind: '' });
        } else if (!result.ok && !result.kind) {
          // getCurrentUser reports a plain 401 without a `kind`: nobody is logged in (or the session expired).
          setAuth({ status: 'anonymous', user: null, error: '', errorKind: '' });
        } else {
          const message = result.message || UNKNOWN_ERROR;
          const errorKind = result.kind || 'server';
          setAuth((current) =>
            current.user
              ? { ...current, error: message, errorKind }
              : { status: 'error', user: null, error: message, errorKind },
          );
        }
      })
      .finally(() => {
        if (pending.current && pending.current.promise === promise) pending.current = null;
      });

    pending.current = { epoch: startedAt, promise };
    return promise;
  }, []);

  useEffect(() => {
    mounted.current = true;
    refresh();
    return () => {
      mounted.current = false;
    };
  }, [refresh]);

  // Bounded automatic retry while the sign-in state is unknown because the server could not be asked.
  const retryCount = useRef(0);
  const lastReturnCheck = useRef(0);
  const hasError = Boolean(auth.error);

  useEffect(() => {
    if (!hasError) {
      retryCount.current = 0;
      return undefined;
    }
    if (retryCount.current >= RETRY_DELAYS_MS.length) return undefined;
    const timer = window.setTimeout(() => {
      retryCount.current += 1;
      refresh();
    }, RETRY_DELAYS_MS[retryCount.current]);
    return () => window.clearTimeout(timer);
  }, [hasError, auth, refresh]); // `auth` is a new object after every check, so each failed attempt schedules the next

  useEffect(() => {
    if (!hasError) return undefined;
    const checkAgain = () => {
      if (document.visibilityState === 'hidden') return;
      const now = Date.now();
      if (now - lastReturnCheck.current < RETRY_ON_RETURN_MS) return;
      lastReturnCheck.current = now;
      refresh();
    };
    window.addEventListener('online', checkAgain);
    document.addEventListener('visibilitychange', checkAgain);
    return () => {
      window.removeEventListener('online', checkAgain);
      document.removeEventListener('visibilitychange', checkAgain);
    };
  }, [hasError, refresh]);

  // Another request found that the server no longer accepts the session: ask the server once to confirm. A real
  // expiry then shows the user as logged out; nothing is guessed on the client.
  useEffect(() => {
    const onExpired = () => {
      refresh();
    };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [refresh]);

  const logout = useCallback(async () => {
    if (loggingOutRef.current) return { ok: false, message: 'Logging out is already in progress.' };

    loggingOutRef.current = true;
    setLoggingOut(true);
    setLogoutError('');

    const result = await logoutUser();

    loggingOutRef.current = false;
    if (!mounted.current) return result;
    setLoggingOut(false);

    if (result.ok) {
      epoch.current += 1; // ignore any "who am I" answer that is still on its way
      pending.current = null;
      setAuth({ status: 'anonymous', user: null, error: '', errorKind: '' });
    } else {
      setLogoutError(result.message || 'Could not log out. Please try again.');
    }
    return result;
  }, []);

  const value = useMemo(
    () => ({
      status: auth.status,
      user: auth.user,
      isLoading: auth.status === 'loading',
      isAuthenticated: auth.status === 'authenticated',
      error: auth.error,
      errorKind: auth.errorKind,
      loggingOut,
      logoutError,
      refresh,
      logout,
    }),
    [auth, loggingOut, logoutError, refresh, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
