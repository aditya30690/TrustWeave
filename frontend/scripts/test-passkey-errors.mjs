// Passkey failures must reach the user as plain guidance with the password fallback, never as raw browser text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { friendlyPasskeyError, PasskeyError, unsupportedPasskeyError } from '../src/api/passkeyErrors.js';

// What @simplewebauthn/browser 14 throws: a WebAuthnError whose name is the DOMException name.
function webAuthnError(name, code = 'ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY') {
  const raw = new Error('The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.');
  raw.name = name;
  const error = new Error(raw.message, { cause: raw });
  error.name = name;
  error.code = code;
  return error;
}

test('cancelled, timed-out or missing passkey sign-in gives guidance and the password fallback', () => {
  const result = friendlyPasskeyError(webAuthnError('NotAllowedError'), 'authentication');
  assert.ok(result instanceof PasskeyError);
  assert.equal(result.kind, 'cancelled');
  assert.match(result.message, /cancelled, timed out, or no TrustWeave passkey/);
  assert.match(result.message, /email and passphrase/);
  assert.match(result.message, /Security page/);
  assert.doesNotMatch(result.message, /w3\.org|https:\/\/www|See:/);
});

test('registration problems are explained without technical text', () => {
  assert.match(friendlyPasskeyError(webAuthnError('NotAllowedError'), 'registration').message, /Nothing was changed/);
  const duplicate = friendlyPasskeyError(webAuthnError('InvalidStateError', 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED'), 'registration');
  assert.match(duplicate.message, /already has a passkey/);
  assert.match(friendlyPasskeyError(webAuthnError('SecurityError', 'ERROR_INVALID_RP_ID'), 'registration').message, /trust-weave\.vercel\.app/);
});

test('unknown browser errors still get a friendly message', () => {
  const result = friendlyPasskeyError(webAuthnError('UnknownError'), 'authentication');
  assert.match(result.message, /did not complete/);
  assert.doesNotMatch(result.message, /w3\.org/);
});

test('server errors (already written for users) pass through unchanged', () => {
  const server = new Error('This passkey is not registered with TrustWeave.');
  assert.equal(friendlyPasskeyError(server, 'authentication'), server);
});

test('browsers without passkey support are told to use their password', () => {
  assert.match(unsupportedPasskeyError('authentication').message, /cannot use passkeys.*email and passphrase/s);
});

test('a failed "this device" setup explains how to turn on Windows Hello, without raw browser text', async () => {
  const { friendlyDeviceSetupError, PasskeyError } = await import('../src/api/passkeyErrors.js');
  const raw = Object.assign(new Error('The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/'), { name: 'NotAllowedError' });
  const friendly = friendlyDeviceSetupError(raw);
  assert.ok(friendly instanceof PasskeyError);
  assert.match(friendly.message, /Windows Hello/);
  assert.match(friendly.message, /Sign-in options/);
  assert.doesNotMatch(friendly.message, /w3\.org/);
  // Already registered on this device: no Windows Hello hint, just "use it to sign in".
  const again = friendlyDeviceSetupError(Object.assign(new Error('x'), { name: 'InvalidStateError' }));
  assert.doesNotMatch(again.message, /Windows Hello is set up/);
});
