// AI Image Forensics Report: proof vs supporting evidence vs signal, for present/absent C2PA, signed/unsigned
// records and agreeing/disagreeing/unavailable detectors.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EVIDENCE, buildForensicsModel, buildForensicsReport, forensicsBlocks, integritySection, metadataSection, modelSection,
  provenanceSection, signatureItem,
} from '../src/utils/forensicsReport.js';

const HASH = 'a'.repeat(64);
const detector = (key, name, prediction, aiScore) => ({ key, name, available: prediction != null, prediction, aiScore, reason: prediction == null ? 'unavailable' : null });
const comparison = (agreement, ...predictions) => ({
  returned: true,
  agreement,
  detectors: [['detectra', 'Detectra-OpenFake'], ['smaug', 'Smaug'], ['univfd', 'UnivFD']].map(([k, n], i) => detector(k, n, predictions[i] ?? null, predictions[i] ? (predictions[i] === 'LIKELY_AI_GENERATED' ? 0.9 : 0.1) : null)),
});
const AI = 'LIKELY_AI_GENERATED';
const REAL = 'LIKELY_AUTHENTIC';

const inspection = {
  status: 'ok', format: 'JPEG', mime_type: 'image/jpeg', width: 4000, height: 3000, megapixels: 12, mode: 'RGB', frames: 1, has_alpha: false,
  metadata: { exif_present: true, exif_tag_count: 41, exif_fields: { Make: 'Canon', Model: 'EOS R6', Software: 'Adobe Photoshop' }, gps_present: true, png_text_keys: [], icc_profile_present: true, xmp_present: false, c2pa_marker_present: false, note: 'Embedded metadata can be edited.' },
  observations: ['The Software field names an image editor (Adobe Photoshop).'],
};

function analysis(overrides = {}) {
  return {
    filename: 'photo.jpg', prediction: REAL, sha256: HASH, c2pa_verification: { status: 'not_found' }, file_inspection: inspection,
    image: { format: 'JPEG', width: 4000, height: 3000, file_size_bytes: 2_345_678 }, limitations: ['Model predictions are not proof.'], ...overrides,
  };
}

const model = (over = {}, cmp = comparison('AGREE', REAL, REAL, REAL), signature = { status: 'no_record' }, browserSha256 = HASH) =>
  buildForensicsModel({ analysis: analysis(over), comparison: cmp, browserSha256, signature, generatedAt: '31 Dec 2026, 18:00' });

test('every report has the four labelled sections in order, each with its evidence class', () => {
  const m = model();
  assert.deepEqual(m.sections.map((s) => [s.key, s.evidence]), [['integrity', 'proof'], ['provenance', 'none'], ['metadata', 'supporting'], ['models', 'signal']]);
  assert.match(m.disclaimer, /No model result in this report is proof/);
  assert.deepEqual(m.summary[0], 'Proof: Integrity.');
});

test('integrity: matching fingerprints are proof of byte identity; a mismatch or no hash is not', () => {
  assert.equal(integritySection({ sha256: HASH, browserSha256: HASH.toUpperCase() }).status, 'matched');
  const mismatch = integritySection({ sha256: HASH, browserSha256: 'b'.repeat(64) });
  assert.deepEqual([mismatch.evidence, mismatch.status], ['none', 'mismatch']);
  assert.match(mismatch.headline, /Do not rely on this report/);
  const serverOnly = integritySection({ sha256: HASH, browserSha256: null });
  assert.deepEqual([serverOnly.evidence, serverOnly.status], ['proof', 'identified']);
  assert.deepEqual([integritySection({}).evidence, integritySection({}).status], ['none', 'unavailable']);
});

test('signature: only a VALID signature is proof; unsigned, unchecked and failed states say so', () => {
  const valid = signatureItem({ status: 'VALID', signed_at: '2026-12-01T10:00:00Z', key_id: 'k1' });
  assert.deepEqual([valid.evidence, valid.status], ['proof', 'signed_valid']);
  assert.match(valid.text, /\(signed 2026-12-01T10:00:00Z, key k1\)/);
  assert.match(valid.text, /does not show who created the image/);
  const cases = { SIGNATURE_UNAVAILABLE: 'unsigned', no_record: 'unsigned', not_logged_in: 'not_checked', FILE_MODIFIED: 'signed_file_differs', INVALID_SIGNATURE: 'signature_invalid', error: 'not_checked' };
  for (const [status, expected] of Object.entries(cases)) {
    const item = signatureItem({ status, message: 'timeout' });
    assert.deepEqual([item.evidence, item.status], ['none', expected], status);
  }
  assert.equal(signatureItem(undefined).status, 'not_checked');
  assert.equal(model({}, undefined, { status: 'VALID' }).summary[1], 'Signature: signed and valid.');
  assert.equal(model().summary[1], 'Signature: not signed.');
});

test('provenance: C2PA is proof only when it validated; absent, failed or errored credentials are not', () => {
  const valid = provenanceSection({ status: 'found', validation_state: 'Valid', claim_generator: 'Camera App 1.0', validation_results: { activeManifest: { failure: [] } } });
  assert.deepEqual([valid.evidence, valid.status], ['proof', 'verified']);
  assert.match(valid.headline, /signer's identity is not established/);
  assert.equal(provenanceSection({ status: 'found', validation_state: 'Trusted' }).status, 'verified_trusted');
  const failed = provenanceSection({ status: 'found', validation_state: 'Valid', validation_results: { activeManifest: { failure: [{ code: 'assertion.dataHash.mismatch' }] } } });
  assert.deepEqual([failed.evidence, failed.status], ['none', 'failed']);
  assert.ok(failed.items.some((i) => i.value.includes('assertion.dataHash.mismatch')));
  const ingredient = provenanceSection({ status: 'found', validation_state: 'Valid', validation_results: { ingredientDeltas: [{ validationDeltas: { failure: [{ code: 'ingredient.bad' }] } }] } });
  assert.equal(ingredient.status, 'failed');
  assert.equal(provenanceSection({ status: 'found', validation_state: 'Invalid' }).status, 'failed');
  const absent = provenanceSection({ status: 'not_found' }, inspection);
  assert.deepEqual([absent.evidence, absent.status], ['none', 'absent']);
  assert.ok(absent.notes.some((n) => /absence is not evidence of manipulation/.test(n)));
  assert.ok(provenanceSection({ status: 'not_found' }, { metadata: { c2pa_marker_present: true } }).notes[0].includes('may be damaged'));
  assert.equal(provenanceSection({ status: 'error' }).status, 'inconclusive');
  assert.equal(provenanceSection(null).status, 'not_checked');
  assert.deepEqual(model({ c2pa_verification: { status: 'found', validation_state: 'Valid' } }).summary[0], 'Proof: Integrity; Provenance (C2PA Content Credentials).');
});

test('metadata: supporting evidence with camera tags, GPS presence only, editor note; older servers fall back to basic facts', () => {
  const m = metadataSection(inspection, { file_size_bytes: 2_345_678 });
  assert.equal(m.evidence, 'supporting');
  const byLabel = Object.fromEntries(m.items.map((i) => [i.label.trim(), i.value]));
  assert.equal(byLabel.Dimensions, '4000 x 3000 px (12 MP)');
  assert.equal(byLabel.Make, 'Canon');
  assert.equal(byLabel['File size'], '2,345,678 bytes');
  assert.match(byLabel['Location (GPS)'], /coordinates are not included/);
  assert.ok(m.notes.some((n) => n.includes('Adobe Photoshop')));
  const old = metadataSection(undefined, { format: 'PNG', width: 10, height: 20 });
  assert.equal(old.status, 'unavailable');
  assert.deepEqual(old.items.map((i) => i.value), ['PNG', '10 x 20 px']);
  assert.match(metadataSection({ status: 'unavailable', message: 'AVIF metadata cannot be read.' }).notes[0], /AVIF metadata/);
});

test('model signals: agreeing, disagreeing (mixed), partial and unavailable detectors are signals, never proof', () => {
  const agree = modelSection({ prediction: AI }, comparison('AGREE', AI, AI, AI));
  assert.deepEqual([agree.evidence, agree.status], ['signal', 'agree']);
  assert.match(agree.headline, /^Likely AI-generated\. This is a statistical signal/);
  assert.ok(agree.items.some((i) => i.value === 'Likely AI-generated - 3 of 3 available detectors flagged AI'));
  assert.ok(agree.notes.some((n) => /does not make the result correct/.test(n)));

  const mixed = modelSection({ prediction: REAL }, comparison('DISAGREE', AI, REAL, REAL));
  assert.equal(mixed.status, 'disagree');
  assert.match(mixed.headline, /^Mixed signals/);
  assert.ok(mixed.notes[0].startsWith('Mixed signals'));

  const partial = modelSection({ prediction: 'INCONCLUSIVE' }, comparison('PARTIAL', AI, REAL, null));
  assert.equal(partial.status, 'partial');
  assert.equal(partial.items[2].value, 'unavailable (unavailable)');
  assert.equal(partial.items[0].value, 'Likely AI-generated, AI score 90.0 %');

  const none = modelSection({ prediction: 'INCONCLUSIVE' }, comparison('INSUFFICIENT_DATA'));
  assert.equal(none.status, 'unavailable');
  assert.ok(none.items.every((i) => i.value !== undefined));
});

test('the PDF is a valid ASCII PDF with the title in the footer and every section and evidence tag', async () => {
  const { model: m, blob } = buildForensicsReport({
    analysis: analysis({ c2pa_verification: { status: 'found', validation_state: 'Valid' } }),
    comparison: comparison('DISAGREE', AI, REAL, REAL), browserSha256: HASH, signature: { status: 'VALID', signed_at: 'x' }, generatedAt: 'now',
  });
  assert.equal(blob.type, 'application/pdf');
  const text = new TextDecoder('latin1').decode(new Uint8Array(await blob.arrayBuffer()));
  assert.ok(text.startsWith('%PDF-1.4') && text.trimEnd().endsWith('%%EOF'));
  assert.ok(text.includes('TrustWeave | AI Image Forensics Report | Page 1 of'));
  const pdfEscaped = (value) => value.replace(/[()\\]/g, (c) => `\\${c}`); // how the PDF writer stores ( ) \
  for (const s of m.sections) assert.ok(text.includes(pdfEscaped(`${s.title}  [${EVIDENCE[s.evidence].tag}]`)), s.title);
  for (const tag of ['[PROOF]', '[SUPPORTING EVIDENCE]', '[SIGNAL]']) assert.ok(text.includes(tag), tag);
  assert.ok(!/undefined|NaN|\[object Object\]/.test(text));
  const blocks = forensicsBlocks(m);
  assert.ok(blocks.every((b) => typeof b.text === 'string' && /^[\x20-\x7e\n]*$/.test(b.text)), 'report text is ASCII');
});

test('evidence: browser SHA-256 and the signature lookup by fingerprint', async () => {
  const { findSignature, sha256Hex } = await import('../src/utils/forensicsEvidence.js');
  const file = new File([new TextEncoder().encode('abc')], 'a.jpg');
  const hash = await sha256Hex(file);
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'); // SHA-256("abc")

  const history = (items) => async () => ({ items });
  const fingerprint = (id, sha256) => ({ kind: 'fingerprint', id, filename: 'a.jpg', sha256 });
  const calls = [];
  const verify = (answers) => async (id) => { calls.push(id); const a = answers[id]; if (a instanceof Error) throw a; return a; };

  const unauthorised = Object.assign(new Error('Log in'), { status: 401 });
  assert.deepEqual(await findSignature({ sha256: hash, file, fetchHistory: async () => { throw unauthorised; }, verifySignature: verify({}) }), { status: 'not_logged_in' });
  assert.equal((await findSignature({ sha256: hash, file, fetchHistory: async () => { throw new Error('down'); }, verifySignature: verify({}) })).status, 'error');
  assert.deepEqual(await findSignature({ sha256: hash, file, fetchHistory: history([fingerprint('r9', 'f'.repeat(64)), { kind: 'image_report', id: 'x', sha256: hash }]), verifySignature: verify({}) }), { status: 'no_record' });

  // An unsigned newer record and a signed older one: the valid signature wins.
  const found = await findSignature({
    sha256: hash, file,
    fetchHistory: history([fingerprint('r1', hash.toUpperCase()), fingerprint('r2', hash)]),
    verifySignature: verify({ r1: { status: 'SIGNATURE_UNAVAILABLE' }, r2: { status: 'VALID', signed_at: 't', key_id: 'k' } }),
  });
  assert.deepEqual([found.status, found.record_id, calls], ['VALID', 'r2', ['r1', 'r2']]);
  const unsigned = await findSignature({ sha256: hash, file, fetchHistory: history([fingerprint('r1', hash)]), verifySignature: verify({ r1: { status: 'SIGNATURE_UNAVAILABLE' } }) });
  assert.equal(unsigned.status, 'SIGNATURE_UNAVAILABLE');
  const failing = await findSignature({ sha256: hash, file, fetchHistory: history([fingerprint('r1', hash)]), verifySignature: verify({ r1: new Error('timeout') }) });
  assert.deepEqual(failing, { status: 'error', message: 'timeout' });
  assert.equal((await findSignature({ sha256: null, file })).status, 'error');
});
