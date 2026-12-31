import { useState } from 'react';
import { useAuth } from '../../auth/authContextValue.js';
import { fetchHistory } from '../../api/verification.js';
import { verifySignature } from '../../api/signatures.js';
import { buildForensicsReport } from '../../utils/forensicsReport.js';
import { findSignature, sha256Hex } from '../../utils/forensicsEvidence.js';

// "Download forensics report": one PDF with four labelled sections (integrity, provenance, metadata, model signals)
// that keeps cryptographic proof apart from supporting evidence and model signals. Built in the browser from the
// analysis already on screen; no model runs again. For a signed-in user the file is checked once more against their
// own signed fingerprint records (the existing read-only verify endpoint; nothing is saved).

export default function ForensicsReportButton({ data, comparison, file, fileName }) {
  const { status: authStatus } = useAuth();
  const [state, setState] = useState({ busy: false, error: '', summary: null });

  async function download() {
    setState({ busy: true, error: '', summary: null });
    try {
      const browserSha256 = file ? await sha256Hex(file) : null;
      // Only a known-anonymous visitor skips the lookup; otherwise the server decides (401 = not logged in).
      const signature = !file
        ? { status: 'error', message: 'the original file is no longer selected' }
        : authStatus === 'anonymous'
          ? { status: 'not_logged_in' }
          : await findSignature({ sha256: browserSha256 || data.sha256, file, fetchHistory, verifySignature });
      const { model, blob } = buildForensicsReport({
        analysis: data, comparison, browserSha256, signature, fileName, generatedAt: new Date().toLocaleString(),
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `trustweave-forensics-${(data.sha256 || browserSha256 || 'report').slice(0, 8)}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setState({ busy: false, error: '', summary: model.summary });
    } catch {
      setState({ busy: false, error: 'The report could not be created in this browser. Please try again.', summary: null });
    }
  }

  return (
    <section className="aiimg__forensics" aria-labelledby="aiimg-forensics-title">
      <h2 id="aiimg-forensics-title" className="aiimg__h">Forensics report</h2>
      <p className="aiimg__scorenote">
        A PDF in four sections that separates <strong>proof</strong> (the file's fingerprint, a valid signature,
        verified Content Credentials) from <strong>supporting evidence</strong> (metadata, which can be edited) and
        model <strong>signals</strong> (which can be wrong).
        {authStatus === 'authenticated' && ' To check for a TrustWeave signature, the file is compared once more with your own saved records; nothing is stored.'}
      </p>
      <button type="button" className="verify__btn" onClick={download} disabled={state.busy}>
        {state.busy ? 'Preparing report…' : 'Download forensics report (PDF)'}
      </button>
      {state.error && <p className="aiimg__note" role="alert">{state.error}</p>}
      {state.summary && (
        <ul className="aiimg__limits" aria-label="Report summary">
          {state.summary.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
    </section>
  );
}
