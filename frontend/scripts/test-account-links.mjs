// Every link the backend puts in an email must open a real page, and the reset form must apply the server's rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { passwordProblem } from '../src/features/passwordRules.js';

const routes = readFileSync(new URL('../src/AppRoutes.jsx', import.meta.url), 'utf8');
const backendAuth = readFileSync(new URL('../../backend/app/api/auth.py', import.meta.url), 'utf8');

test('every page linked from a TrustWeave email exists', () => {
  const linked = [...backendAuth.matchAll(/frontend_url\.rstrip\('\/'\)\}(\/[a-z-]+)\?/g)].map((m) => m[1]);
  assert.ok(linked.includes('/verify-email') && linked.includes('/reset-password'), `links found: ${linked}`);
  for (const path of new Set(linked)) {
    assert.ok(routes.includes(`path="${path}"`), `no page for ${path}, which is sent in emails`);
  }
});

test('the login page offers password recovery', () => {
  assert.ok(routes.includes('path="/forgot-password"'));
  const login = readFileSync(new URL('../src/pages/Login.jsx', import.meta.url), 'utf8');
  assert.ok(login.includes('to="/forgot-password"'));
});

test('the reset form applies the same rules as the server', () => {
  assert.equal(passwordProblem('short1', 'short1'), 'Use at least 10 characters.');
  assert.equal(passwordProblem('onlyletters', 'onlyletters'), 'Use both letters and numbers.');
  assert.equal(passwordProblem('1234567890', '1234567890'), 'Use both letters and numbers.');
  assert.equal(passwordProblem('good-pass-123', 'good-pass-124'), 'The two passphrases do not match.');
  assert.equal(passwordProblem('x1'.repeat(65), 'x1'.repeat(65)), 'Use at most 128 characters.');
  assert.equal(passwordProblem('good-pass-123', 'good-pass-123'), null);
});
