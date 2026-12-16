// Pure helpers for the API base URL (no import.meta, so Node tests and vite.config.js can use them too).

/**
 * @param {{ value?: string, fallback?: string }} options
 *   value    = VITE_API_BASE_URL as configured (may be empty)
 *   fallback = what to use when it is empty: 'http://localhost:8000' in development, '' (same origin) in production
 * @returns {string} base URL without trailing slash; '' means "same origin as the page"
 */
export function resolveApiBaseUrl({ value, fallback = '' } = {}) {
  const configured = typeof value === 'string' ? value.trim() : '';
  return (configured || fallback).replace(/\/+$/, '');
}

/** True for URLs that only work on the developer's own machine. */
export function isLocalApiUrl(url) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(String(url || '').trim());
}

/** Problems with a production API setting ([] = fine). '' (same origin via the Vercel proxy) is valid. */
export function productionApiUrlProblems(value) {
  const url = typeof value === 'string' ? value.trim() : '';
  if (!url) return [];
  const problems = [];
  if (isLocalApiUrl(url)) problems.push(`VITE_API_BASE_URL=${url} points to a developer machine; visitors cannot reach it.`);
  else if (!/^https:\/\//i.test(url)) problems.push(`VITE_API_BASE_URL=${url} must use https:// in production.`);
  return problems;
}
