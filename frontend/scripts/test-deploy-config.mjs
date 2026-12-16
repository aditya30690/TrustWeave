// Regression tests for the production API configuration (the live site once called http://localhost:8000).
// Run: node --test scripts/test-deploy-config.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveApiBaseUrl, isLocalApiUrl, productionApiUrlProblems } from '../src/api/apiUrl.js';
import { findLocalUrls, secretLeaks, vercelRoutingProblems } from './check-dist.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');

function* sources(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* sources(path);
    else if (/\.(js|jsx)$/.test(name)) yield path;
  }
}

test('production without VITE_API_BASE_URL uses the same origin, never localhost', () => {
  assert.equal(resolveApiBaseUrl({ value: undefined, fallback: '' }), '');
  assert.equal(resolveApiBaseUrl({ value: '   ', fallback: '' }), '');
});

test('development keeps working without configuration', () => {
  assert.equal(resolveApiBaseUrl({ value: '', fallback: 'http://localhost:8000' }), 'http://localhost:8000');
});

test('a configured URL wins and loses its trailing slashes', () => {
  assert.equal(resolveApiBaseUrl({ value: 'https://api.example.com//', fallback: '' }), 'https://api.example.com');
});

test('local addresses are recognised', () => {
  for (const url of ['http://localhost:8000', 'http://127.0.0.1:8000/', 'https://localhost', 'http://0.0.0.0:80', 'http://[::1]:8000']) {
    assert.ok(isLocalApiUrl(url), url);
  }
  for (const url of ['https://api.example.com', 'https://trust-weave.vercel.app', '']) assert.ok(!isLocalApiUrl(url), url);
});

test('production builds reject localhost and plain http, accept https and "unset"', () => {
  assert.equal(productionApiUrlProblems(undefined).length, 0);
  assert.equal(productionApiUrlProblems('https://api.example.com').length, 0);
  assert.equal(productionApiUrlProblems('http://localhost:8000').length, 1);
  assert.equal(productionApiUrlProblems('http://api.example.com').length, 1);
});

test('no source file hard-codes a backend address or reads VITE_API_BASE_URL itself', () => {
  const offenders = [];
  for (const file of sources(src)) {
    const rel = file.slice(src.length + 1).replace(/\\/g, '/');
    if (rel === 'api/config.js' || rel === 'api/apiUrl.js') continue;
    const text = readFileSync(file, 'utf8');
    if (/VITE_API_BASE_URL/.test(text)) offenders.push(`${rel} reads VITE_API_BASE_URL (use api/config.js)`);
    if (findLocalUrls(text).length) offenders.push(`${rel} contains ${findLocalUrls(text).join(', ')}`);
  }
  assert.deepEqual(offenders, []);
});

test('bundle scan flags the old bug but not React Router’s port-less URL base', () => {
  assert.deepEqual(findLocalUrls('fetch("http://localhost:8000/api/auth/login")'), ['http://localhost:8000']);
  assert.deepEqual(findLocalUrls('new URL(p, "http://localhost")'), []);
});

test('vercel routing: API proxy must come before the SPA fallback, use https and add the origin secret', () => {
  const secret = { type: 'request.headers', op: 'set', target: { key: 'x-origin-secret' }, args: '$ORIGIN_SECRET', env: ['ORIGIN_SECRET'] };
  const api = { src: '/api/(.*)', dest: 'https://203.0.113.10/api/$1', transforms: [secret] };
  const health = { src: '/health(/.*)?', dest: 'https://203.0.113.10/health$1', transforms: [secret] };
  const fs = { handle: 'filesystem' };
  const spa = { src: '/(.*)', dest: '/index.html' };
  assert.deepEqual(vercelRoutingProblems({ routes: [api, health, fs, spa] }), []);
  assert.ok(vercelRoutingProblems({ routes: [fs, spa, api, health] }).some((p) => p.includes('AFTER')));
  assert.ok(vercelRoutingProblems({ routes: [fs, spa] }).length >= 2);
  const local = { ...api, dest: 'http://localhost:8000/api/$1' };
  assert.ok(vercelRoutingProblems({ routes: [local, health, fs, spa] }).some((p) => p.includes('local')));
  const placeholder = { ...api, dest: 'https://__BACKEND_HOST__/api/$1' };
  assert.ok(vercelRoutingProblems({ routes: [placeholder, health, fs, spa] }).some((p) => p.includes('placeholder')));
  const noSecret = { ...api, transforms: [] };
  assert.ok(vercelRoutingProblems({ routes: [noSecret, health, fs, spa] }).some((p) => p.includes('x-origin-secret')));
  const literalSecret = { ...api, transforms: [{ ...secret, args: 'abc123', env: [] }] };
  assert.ok(vercelRoutingProblems({ routes: [literalSecret, health, fs, spa] }).some((p) => p.includes('x-origin-secret')));
  assert.ok(vercelRoutingProblems({ routes: [api, health, fs, spa], rewrites: [] }).some((p) => p.includes('mixes')));
});

test('the proxy secret value can never ship in the bundle', () => {
  const value = 'f'.repeat(64);
  assert.equal(secretLeaks(`const x="${value}"`, value), true);
  assert.equal(secretLeaks('const x="nothing here"', value), false);
  assert.equal(secretLeaks('anything', undefined), false);
});

test('the committed vercel.json keeps the secret out of the repository', () => {
  const text = readFileSync(new URL('../vercel.json', import.meta.url), 'utf8');
  const config = JSON.parse(text);
  const proxied = config.routes.filter((r) => /^\/(api|health)/.test(r.src || ''));
  assert.equal(proxied.length, 2);
  for (const route of proxied) {
    assert.ok(route.transforms.every((t) => t.args === '$ORIGIN_SECRET'), 'secret must come from the Vercel environment');
  }
});
