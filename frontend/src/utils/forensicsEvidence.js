// Evidence the forensics report gathers in the browser, beyond the analysis response:
//   * the file's SHA-256, computed here, so the report can show that the server analysed exactly these bytes;
//   * the TrustWeave signature status, found by matching that fingerprint against the user's saved fingerprint
//     records and checking the file with the existing read-only verify endpoint.
// The API functions are passed in (fetchHistory, verifySignature), so this module has no network code of its own.

export async function sha256Hex(file) {
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null; // no Web Crypto (very old browser or an insecure context): the report says so
  }
}

const MAX_RECORDS_CHECKED = 3;

// Resolves with { status, ... } for signatureItem() in forensicsReport.js. Never throws.
export async function findSignature({ sha256, file, fetchHistory, verifySignature, signal }) {
  if (!sha256) return { status: 'error', message: 'the file fingerprint is not available' };
  let items;
  try {
    ({ items } = await fetchHistory(signal));
  } catch (error) {
    if (error?.status === 401) return { status: 'not_logged_in' };
    return { status: 'error', message: error?.message || 'the saved records could not be loaded' };
  }
  const records = items
    .filter((item) => item.kind === 'fingerprint' && String(item.sha256 || '').toLowerCase() === sha256.toLowerCase())
    .slice(0, MAX_RECORDS_CHECKED);
  if (!records.length) return { status: 'no_record' };

  let first = null;
  for (const record of records) {
    try {
      const result = await verifySignature(record.id, file, signal);
      if (result.status === 'VALID') return { ...result, record_id: record.id };
      first ??= { ...result, record_id: record.id };
    } catch (error) {
      first ??= { status: 'error', message: error?.message || 'the signature could not be checked' };
    }
  }
  return first;
}
