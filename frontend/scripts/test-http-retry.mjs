// Tests for src/api/http.js: limited retries only for repeatable requests and only for "server unreachable".
import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchWithRetry, isGatewayStatus } from '../src/api/http.js';

const noSleep = async () => {};

function fakeFetch(results) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    const next = results[Math.min(calls.length - 1, results.length - 1)];
    if (next instanceof Error) throw next;
    return { status: next };
  };
  return { impl, calls };
}

test('gateway statuses are 502, 504 and 530 only (503 is the backend saying the database is unavailable)', () => {
  for (const s of [502, 504, 530]) assert.equal(isGatewayStatus(s), true);
  for (const s of [200, 401, 403, 500, 503]) assert.equal(isGatewayStatus(s), false);
});

test('a repeatable request is retried after a gateway error and returns the later answer', async () => {
  const { impl, calls } = fakeFetch([502, 401]);
  const r = await fetchWithRetry('/api/auth/me', {}, { retry: true, sleep: noSleep, fetchImpl: impl });
  assert.equal(r.status, 401);
  assert.equal(calls.length, 2);
});

test('retries are limited: 3 attempts, then the gateway answer is returned', async () => {
  const { impl, calls } = fakeFetch([502]);
  const r = await fetchWithRetry('/x', {}, { retry: true, sleep: noSleep, fetchImpl: impl });
  assert.equal(r.status, 502);
  assert.equal(calls.length, 3);
});

test('a non-repeatable request (e.g. login) is sent exactly once', async () => {
  const { impl, calls } = fakeFetch([502, 200]);
  const r = await fetchWithRetry('/api/auth/login', { method: 'POST' }, { retry: false, sleep: noSleep, fetchImpl: impl });
  assert.equal(r.status, 502);
  assert.equal(calls.length, 1);
});

test('network errors are retried, then reported as NETWORK_ERROR', async () => {
  const { impl, calls } = fakeFetch([new TypeError('Failed to fetch')]);
  await assert.rejects(fetchWithRetry('/x', {}, { retry: true, sleep: noSleep, fetchImpl: impl }), { message: 'NETWORK_ERROR' });
  assert.equal(calls.length, 3);
});

test('timeouts are never retried', async () => {
  const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
  const { impl, calls } = fakeFetch([timeout, 200]);
  await assert.rejects(fetchWithRetry('/x', {}, { retry: true, sleep: noSleep, fetchImpl: impl }), { message: 'TIMEOUT' });
  assert.equal(calls.length, 1);
});

test('backend answers (including 500 and 503) are returned without retry', async () => {
  for (const status of [500, 503]) {
    const { impl, calls } = fakeFetch([status, 200]);
    const r = await fetchWithRetry('/x', {}, { retry: true, sleep: noSleep, fetchImpl: impl });
    assert.equal(r.status, status);
    assert.equal(calls.length, 1);
  }
});

test('a request cancelled by the caller is passed through as AbortError and never retried', async () => {
  const controller = new AbortController();
  const calls = [];
  const impl = async () => {
    calls.push(1);
    controller.abort();
    throw new DOMException('aborted', 'AbortError');
  };
  await assert.rejects(
    fetchWithRetry('/x', { signal: controller.signal }, { retry: true, sleep: noSleep, fetchImpl: impl }),
    { name: 'AbortError' },
  );
  assert.equal(calls.length, 1);
});

test('the caller signal and the timeout are combined (a slow request ends with TIMEOUT)', async () => {
  const controller = new AbortController();
  const impl = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const keepAlive = setTimeout(() => {}, 2000); // AbortSignal.timeout's timer does not keep Node running
  await assert.rejects(
    fetchWithRetry('/x', { signal: controller.signal }, { timeoutMs: 30, retry: true, sleep: noSleep, fetchImpl: impl }),
    { message: 'TIMEOUT' },
  );
  clearTimeout(keepAlive);
});
