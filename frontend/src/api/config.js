// Single source of truth for where the browser sends API requests.
//
// Why: every API module used to repeat `import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000'`. When the
// variable was missing in the Vercel build, the live site silently called each visitor's own computer
// (localhost:8000 -> ERR_CONNECTION_REFUSED) and login failed. Now:
//   - `npm run dev`: VITE_API_BASE_URL, or http://localhost:8000 when it is not set;
//   - production builds: VITE_API_BASE_URL if set, otherwise the site's OWN origin ('' -> /api/... requests) that
//     frontend/vercel.json forwards to the backend, so the session cookie stays first-party (also on iPhone/Safari);
//   - vite.config.js refuses a production build that points at localhost, and a post-build check fails if any
//     localhost URL ends up in the bundle (see scripts/check-dist.mjs).
import { resolveApiBaseUrl } from './apiUrl.js';

// `import.meta.env.DEV` is replaced at build time, so the localhost default does not exist in production bundles.
const DEV_FALLBACK = import.meta.env.DEV ? 'http://localhost:8000' : '';

export const API_BASE_URL = resolveApiBaseUrl({ value: import.meta.env.VITE_API_BASE_URL, fallback: DEV_FALLBACK });

/** Human-readable server address for status pages and error messages. */
export function apiDisplayUrl() {
  if (API_BASE_URL) return API_BASE_URL;
  return typeof window !== 'undefined' ? `${window.location.origin} (same origin)` : '(same origin)';
}
