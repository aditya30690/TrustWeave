// Shared fetch helper for "the TrustWeave server cannot be reached" situations.
//
// The live site reaches the backend through Vercel's /api proxy and a tunnel. When that path is broken, the answer
// comes from Vercel or Cloudflare, not from TrustWeave: 502 / 504 (Vercel cannot reach the upstream) or 530
// (Cloudflare: tunnel gone). The backend itself never answers with these codes (its 503 has its own meaning:
// database unavailable), so they are reported as "server unreachable", not as a server error.
//
// Requests that are safe to repeat (reads, and passkey challenge requests that only create a new challenge) are
// retried a limited number of times with growing pauses; everything else is sent exactly once. Timeouts are never
// retried: the server may still be working on the request.

export const GATEWAY_STATUSES = new Set([502, 504, 530]);
export const RETRY_DELAYS_MS = [1500, 4000];
export const UNREACHABLE_MESSAGE =
  'The TrustWeave server is temporarily unreachable (it may be restarting). Please try again in a minute.';

export function isGatewayStatus(status) {
  return GATEWAY_STATUSES.has(Number(status));
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * fetch() with a per-attempt timeout and limited retries for repeatable requests.
 * Resolves with the Response (also for gateway statuses after the last attempt, so callers can report them).
 * Rejects with Error('TIMEOUT') or Error('NETWORK_ERROR').
 */
export async function fetchWithRetry(url, init = {}, { timeoutMs = 15000, retry = false, delays = RETRY_DELAYS_MS, sleep = defaultSleep, fetchImpl } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const attempts = retry ? delays.length + 1 : 1;
  for (let attempt = 0; ; attempt += 1) {
    const last = attempt >= attempts - 1;
    try {
      // The caller's own signal (e.g. a component unmounting) and the per-attempt timeout both cancel the request.
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = init.signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([init.signal, timeout]) : timeout;
      const response = await doFetch(url, { ...init, signal });
      if (last || !isGatewayStatus(response.status)) return response;
    } catch (error) {
      if (init.signal?.aborted) throw error; // cancelled by the caller: pass the AbortError through, never retry
      if (error && error.name === 'TimeoutError') throw new Error('TIMEOUT', { cause: error });
      if (last) throw new Error('NETWORK_ERROR', { cause: error });
    }
    await sleep(delays[attempt]);
    if (init.signal?.aborted) throw new DOMException('The request was cancelled.', 'AbortError');
  }
}
