// AI Image Forensics Report: one downloadable PDF that keeps three kinds of evidence apart.
//
//   PROOF                a cryptographic check: the SHA-256 fingerprint (byte identity), a valid TrustWeave signature
//                        over that fingerprint, or Content Credentials (C2PA) whose signature validated.
//   SUPPORTING EVIDENCE  facts recorded in the file (format, size, EXIF, text fields). They can be edited, copied
//                        from another file or removed.
//   SIGNAL               statistical model output (Detectra, Smaug, UnivFD and their 2-of-3 vote). It can be wrong
//                        and is never proof.
//
// buildForensicsModel() turns what the page already has (the AI image analysis response, the detector results read
// from it, the fingerprint computed in the browser and the signature check) into four labelled sections. It is pure:
// nothing is fetched, scored or estimated here. forensicsBlocks() lays the model out for the PDF writer in
// provenanceReport.js, and buildForensicsReport() returns the PDF as a Blob. PDF text is kept to ASCII.

import { buildPdf } from './provenanceReport.js';

export const EVIDENCE = {
  proof: { tag: 'PROOF', meaning: 'A cryptographic check. It holds unless the file, the key or the cryptography is compromised.' },
  supporting: { tag: 'SUPPORTING EVIDENCE', meaning: 'Facts recorded inside the file. They can be edited, copied from another file or removed.' },
  signal: { tag: 'SIGNAL', meaning: 'Statistical output of AI models. It can be wrong and is never proof.' },
  none: { tag: 'NO PROOF', meaning: 'Nothing in this section could be verified cryptographically.' },
};

const PREDICTION_TEXT = {
  LIKELY_AI_GENERATED: 'Likely AI-generated',
  LIKELY_AUTHENTIC: 'Likely authentic',
  INCONCLUSIVE: 'Inconclusive',
};

const AGREEMENT_TEXT = {
  AGREE: 'All three detectors agree',
  DISAGREE: 'The detectors disagree',
  PARTIAL: 'Only two detectors gave a result',
  INSUFFICIENT_DATA: 'Fewer than two detectors gave a result',
};

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const pct = (score) => (Number.isFinite(score) ? `${(score * 100).toFixed(1)} %` : 'n/a');

// ---- 1. Integrity --------------------------------------------------------------------------------------------------
// signature: { status: VALID | FILE_MODIFIED | INVALID_SIGNATURE | SIGNATURE_UNAVAILABLE | no_record | not_logged_in
//              | error, signed_at?, key_id?, algorithm?, message? }
export function signatureItem(signature) {
  const s = isObject(signature) ? signature : { status: 'error' };
  switch (s.status) {
    case 'VALID': {
      const when = [s.signed_at && `signed ${s.signed_at}`, s.key_id && `key ${s.key_id}`].filter(Boolean).join(', ');
      return {
        evidence: 'proof', status: 'signed_valid',
        text: `Signed and valid. TrustWeave's server signature over this file's fingerprint checks out${when ? ` (${when})` : ''}. This proves the file is byte-identical to the one that was signed. It does not show who created the image or that its content is true.`,
      };
    }
    case 'FILE_MODIFIED':
      return { evidence: 'none', status: 'signed_file_differs', text: 'A genuine signature exists for the saved record, but this file is not the one that was signed (its bytes differ).' };
    case 'INVALID_SIGNATURE':
      return { evidence: 'none', status: 'signature_invalid', text: 'A saved signature exists but failed validation. Treat the record as unsigned.' };
    case 'SIGNATURE_UNAVAILABLE':
      return { evidence: 'none', status: 'unsigned', text: 'A saved fingerprint of this file exists in your account, but it has not been digitally signed.' };
    case 'no_record':
      return { evidence: 'none', status: 'unsigned', text: 'Not signed. There is no saved fingerprint of this file in your account. Fingerprint and sign it on the Verify page to add a TrustWeave signature.' };
    case 'not_logged_in':
      return { evidence: 'none', status: 'not_checked', text: 'Not checked. Signatures belong to saved records; log in to check whether this file has a signed record.' };
    default:
      return { evidence: 'none', status: 'not_checked', text: `The signature could not be checked${s.message ? `: ${s.message}` : '.'}` };
  }
}

export function integritySection({ sha256, browserSha256, signature }) {
  const server = typeof sha256 === 'string' && sha256 ? sha256.toLowerCase() : null;
  const local = typeof browserSha256 === 'string' && browserSha256 ? browserSha256.toLowerCase() : null;
  const items = [
    { label: 'SHA-256 (computed by the server)', value: server || 'Not provided by this server version', mono: Boolean(server) },
    { label: 'SHA-256 (computed in this browser)', value: local || 'Not available in this browser', mono: Boolean(local) },
  ];
  let evidence = 'proof';
  let status = 'identified';
  let headline;
  if (server && local && server !== local) {
    evidence = 'none';
    status = 'mismatch';
    headline = 'The fingerprints differ: the server analysed different bytes from the file in this browser. Do not rely on this report.';
  } else if (server && local) {
    status = 'matched';
    headline = 'Byte identity is proven: both fingerprints match, so every result in this report refers to exactly this file.';
  } else if (server || local) {
    headline = 'The fingerprint identifies these exact bytes. The second, independent fingerprint was not available to cross-check.';
  } else {
    evidence = 'none';
    status = 'unavailable';
    headline = 'No fingerprint is available, so byte identity cannot be shown.';
  }
  const sig = signatureItem(signature);
  items.push({ label: 'Digital signature', value: sig.text, tag: EVIDENCE[sig.evidence].tag });
  return {
    key: 'integrity', title: '1. Integrity', evidence, status, signature: sig.status, headline, items,
    notes: ['A SHA-256 fingerprint changes if even one byte changes. Re-saving, resizing or screenshotting an image gives a different fingerprint, even when it looks the same.'],
  };
}

// ---- 2. Provenance (C2PA Content Credentials) ----------------------------------------------------------------------
function c2paFailures(c2pa) {
  const results = isObject(c2pa.validation_results) ? c2pa.validation_results : {};
  const active = isObject(results.activeManifest) ? results.activeManifest : {};
  const deltas = Array.isArray(results.ingredientDeltas) ? results.ingredientDeltas : [];
  return [
    ...(Array.isArray(active.failure) ? active.failure : []),
    ...deltas.flatMap((d) => (Array.isArray(d?.validationDeltas?.failure) ? d.validationDeltas.failure : [])),
  ].map((f) => (isObject(f) ? f.code || f.explanation || 'unnamed check' : String(f)));
}

export function provenanceSection(c2pa, inspection) {
  const markerSeen = Boolean(inspection?.metadata?.c2pa_marker_present);
  const notes = ['Most images carry no Content Credentials, and sharing platforms often remove them. Their absence is not evidence of manipulation.'];
  const base = { key: 'provenance', title: '2. Provenance (C2PA Content Credentials)' };
  if (!isObject(c2pa)) {
    return { ...base, evidence: 'none', status: 'not_checked', headline: 'Content Credentials were not checked by this server.', items: [], notes };
  }
  if (c2pa.status === 'found') {
    const failures = c2paFailures(c2pa);
    const state = String(c2pa.validation_state || '').toLowerCase();
    const items = [
      { label: 'Validation state', value: c2pa.validation_state || 'Not provided' },
      { label: 'Claim generator (tool that wrote the credential)', value: c2pa.claim_generator || 'Not recorded' },
    ];
    if ((state === 'valid' || state === 'trusted') && failures.length === 0) {
      return {
        ...base, evidence: 'proof', status: state === 'trusted' ? 'verified_trusted' : 'verified',
        headline: state === 'trusted'
          ? 'Verified: the credential\'s signature and its binding to these exact bytes validated, and the signing certificate is on the trust list.'
          : 'Verified: the credential\'s signature and its binding to these exact bytes validated. The signing certificate was not confirmed against a trust list, so the signer\'s identity is not established.',
        items,
        notes: ['Verified credentials prove what the signing tool recorded about this file\'s history. They do not prove that the recorded claims (for example, the camera or the editing steps) are true.'],
      };
    }
    return {
      ...base, evidence: 'none', status: 'failed',
      headline: 'Content Credentials are present but did NOT validate. They are not proof; the image or its credential may have been changed after signing.',
      items: [...items, { label: 'Failed checks', value: failures.length ? failures.slice(0, 6).join(', ') + (failures.length > 6 ? ` (+${failures.length - 6} more)` : '') : 'none listed (state not valid)' }],
      notes,
    };
  }
  if (c2pa.status === 'error') {
    return { ...base, evidence: 'none', status: 'inconclusive', headline: 'Inconclusive: the Content Credentials check could not be completed.', items: [], notes };
  }
  return {
    ...base, evidence: 'none', status: 'absent',
    headline: 'Absent: no readable Content Credentials are embedded in this file.',
    items: [],
    notes: markerSeen
      ? ['A C2PA marker appears in the file\'s bytes, but no readable credential was found: it may be damaged or incomplete.', ...notes]
      : notes,
  };
}

// ---- 3. Metadata observations --------------------------------------------------------------------------------------
export function metadataSection(inspection, image = {}) {
  const ok = isObject(inspection) && inspection.status === 'ok';
  const facts = ok ? inspection : { format: image?.format, width: image?.width, height: image?.height };
  const items = [];
  if (facts.format) items.push({ label: 'Format', value: [facts.format, facts.mime_type].filter(Boolean).join(' / ') });
  if (Number.isFinite(facts.width) && Number.isFinite(facts.height)) {
    items.push({ label: 'Dimensions', value: `${facts.width} x ${facts.height} px${Number.isFinite(facts.megapixels) ? ` (${facts.megapixels} MP)` : ''}` });
  }
  if (Number.isFinite(image?.file_size_bytes)) items.push({ label: 'File size', value: `${image.file_size_bytes.toLocaleString('en-US')} bytes` });
  const notes = [];
  if (ok) {
    if (facts.mode) items.push({ label: 'Colour mode', value: `${facts.mode}${facts.has_alpha ? ' (with transparency)' : ''}` });
    if (Number.isFinite(facts.frames) && facts.frames > 1) items.push({ label: 'Frames', value: `${facts.frames} (animated)` });
    const meta = isObject(inspection.metadata) ? inspection.metadata : {};
    items.push({ label: 'EXIF', value: meta.exif_present ? `present (${meta.exif_tag_count ?? '?'} tags)` : 'none' });
    for (const [name, value] of Object.entries(isObject(meta.exif_fields) ? meta.exif_fields : {})) {
      items.push({ label: `  ${name}`, value: String(value) });
    }
    if (meta.gps_present) items.push({ label: 'Location (GPS)', value: 'present (coordinates are not included in this report)' });
    items.push({ label: 'Other embedded data', value: [
      meta.icc_profile_present ? 'ICC colour profile' : null,
      meta.xmp_present ? 'XMP' : null,
      Array.isArray(meta.png_text_keys) && meta.png_text_keys.length ? `text fields: ${meta.png_text_keys.join(', ')}` : null,
    ].filter(Boolean).join('; ') || 'none' });
    notes.push(...(Array.isArray(inspection.observations) ? inspection.observations : []));
    if (meta.note) notes.push(meta.note);
  } else {
    notes.push(`Embedded metadata is not available${isObject(inspection) && inspection.message ? `: ${inspection.message}` : ' from this server version.'}`);
  }
  return {
    key: 'metadata', title: '3. Metadata observations', evidence: 'supporting', status: ok ? 'read' : 'unavailable',
    headline: 'What the file says about itself. Useful context, but metadata can be edited, copied from another file or removed (sharing apps often strip it).',
    items, notes,
  };
}

// ---- 4. Model signals ----------------------------------------------------------------------------------------------
// comparison: the output of readDetectorResults() in api/aiImage.js ({ returned, detectors, agreement }).
export function modelSection(analysis, comparison) {
  const detectors = Array.isArray(comparison?.detectors) ? comparison.detectors : [];
  const available = detectors.filter((d) => d.available);
  const aiVotes = available.filter((d) => d.prediction === 'LIKELY_AI_GENERATED').length;
  const consensus = PREDICTION_TEXT[analysis?.prediction] || 'Not provided';
  const mixed = comparison?.agreement === 'DISAGREE' && aiVotes === 1 && analysis?.prediction === 'LIKELY_AUTHENTIC';
  const items = detectors.map((d) => ({
    label: d.name,
    value: d.available ? `${PREDICTION_TEXT[d.prediction] || d.prediction}, AI score ${pct(d.aiScore)}` : `unavailable${d.reason ? ` (${d.reason})` : ''}`,
  }));
  items.push(
    { label: 'Combined result (2 of 3 majority vote)', value: `${consensus}${available.length ? ` - ${aiVotes} of ${available.length} available detectors flagged AI` : ''}` },
    { label: 'Agreement', value: AGREEMENT_TEXT[comparison?.agreement] || 'Not provided' },
  );
  const notes = [];
  if (mixed) notes.push('Mixed signals: one detector flagged AI-generated patterns but the other two did not. Partial AI editing cannot be ruled out, and this does not confirm manipulation.');
  if (comparison?.agreement === 'AGREE') notes.push('Agreement between the detectors does not make the result correct: they can share the same blind spots.');
  notes.push('AI scores are model outputs, not calibrated probabilities that the image is real or fake. Results can change after resizing, cropping or compression.');
  for (const limit of Array.isArray(analysis?.limitations) ? analysis.limitations : []) if (typeof limit === 'string') notes.push(limit);
  return {
    key: 'models', title: '4. Model signals', evidence: 'signal',
    status: available.length === 0 ? 'unavailable' : comparison?.agreement === 'AGREE' ? 'agree' : comparison?.agreement === 'DISAGREE' ? 'disagree' : 'partial',
    headline: `${mixed ? 'Mixed signals' : consensus}. This is a statistical signal from AI models, never proof.`,
    items, notes: [...new Set(notes)],
  };
}

// ---- Report ------------------------------------------------------------------------------------------------------
export function buildForensicsModel({ analysis, comparison, browserSha256, signature, fileName, generatedAt }) {
  const sections = [
    integritySection({ sha256: analysis?.sha256, browserSha256, signature }),
    provenanceSection(analysis?.c2pa_verification, analysis?.file_inspection),
    metadataSection(analysis?.file_inspection, analysis?.image),
    modelSection(analysis, comparison),
  ];
  const proofs = sections.filter((s) => s.evidence === 'proof').map((s) => s.title.replace(/^\d\. /, ''));
  const summary = [
    `Proof: ${proofs.length ? proofs.join('; ') : 'none'}.`,
    `Signature: ${{ signed_valid: 'signed and valid', signed_file_differs: 'signed record differs from this file', signature_invalid: 'signature failed validation', unsigned: 'not signed', not_checked: 'not checked' }[sections[0].signature]}.`,
    `Content Credentials: ${{ verified: 'verified', verified_trusted: 'verified (trusted signer)', failed: 'present but not valid', absent: 'none', inconclusive: 'check inconclusive', not_checked: 'not checked' }[sections[1].status]}.`,
    `Model signal: ${sections[3].headline.split('.')[0]}.`,
  ];
  return {
    title: 'AI Image Forensics Report',
    fileName: fileName || analysis?.filename || 'image',
    generatedAt,
    disclaimer: 'How to read this report. PROOF is a cryptographic check: it shows that bytes are identical or that a signature is genuine, not who made the image or whether its content is true. SUPPORTING EVIDENCE is information recorded in the file, which can be edited or removed. SIGNAL is the output of AI detectors, which can be wrong. No model result in this report is proof that the image is AI-generated or authentic.',
    summary,
    sections,
  };
}

export function forensicsBlocks(model) {
  const blocks = [
    { text: 'TRUSTWEAVE', style: 'bold', size: 22 },
    { text: 'AI IMAGE FORENSICS REPORT', style: 'bold', size: 15, gap: 4 },
    { text: `File: ${model.fileName}`, style: 'text', size: 10.5, gap: 4 },
    { text: `Generated ${model.generatedAt} (from the clock of the device that created this report).`, style: 'text', size: 9, gap: 2 },
    { text: model.disclaimer, style: 'bold', size: 9.5, gap: 12 },
    { text: 'Summary', style: 'bold', size: 13, gap: 12 },
    ...model.summary.map((line) => ({ text: line, style: 'text', size: 10, gap: 3 })),
    { text: 'Evidence classes', style: 'bold', size: 11, gap: 10 },
    ...['proof', 'supporting', 'signal'].map((k) => ({ text: `${EVIDENCE[k].tag}: ${EVIDENCE[k].meaning}`, style: 'text', size: 9, gap: 2 })),
  ];
  for (const section of model.sections) {
    blocks.push(
      { text: `${section.title}  [${EVIDENCE[section.evidence].tag}]`, style: 'bold', size: 13, gap: 16 },
      { text: section.headline, style: 'text', size: 10, gap: 4 },
    );
    for (const item of section.items) {
      blocks.push({ text: `${item.label.trim()}${item.tag ? `  [${item.tag}]` : ''}`, style: 'bold', size: 9, gap: 6, indent: item.label.startsWith('  ') ? 14 : 0 });
      blocks.push({ text: item.value, style: item.mono ? 'mono' : 'text', size: item.mono ? 9 : 10, indent: item.label.startsWith('  ') ? 14 : 0 });
    }
    for (const note of section.notes) blocks.push({ text: `- ${note}`, style: 'text', size: 9, gap: 4, indent: 6 });
  }
  return blocks;
}

export function buildForensicsReport(input) {
  const model = buildForensicsModel(input);
  return { model, blob: new Blob([buildPdf(forensicsBlocks(model), { title: model.title })], { type: 'application/pdf' }) };
}
