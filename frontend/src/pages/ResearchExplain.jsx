import { useEffect, useRef, useState } from 'react';
import {
  METHOD_LABELS, disagreementText, explanationText, getExplanation, heatmapPeaks, startExplanation,
} from '../api/research.js';

// Research Phase 5 (XAI). Runs only when the user presses "Explain": the server repeats the chosen production
// detector on this image (occlusion) or takes one gradient pass (UnivFD). Every heatmap is drawn from the numbers
// the server measured; nothing is generated on the client. Heatmaps show model sensitivity, not edited regions.

const POLL_MS = 1500;
const MAX_WAIT_MS = 10 * 60 * 1000;
const UP = [213, 94, 0]; // towards AI-generated (vermillion)
const DOWN = [0, 114, 178]; // towards authentic (blue)

/** Draws the image with the measured heatmap on top. Occlusion cells stay blocky (that is the measured resolution). */
function drawOverlay(canvas, img, result, opacity) {
  if (!canvas || !img) return;
  const maxW = 640;
  const scale = Math.min(1, maxW / img.naturalWidth);
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  if (!result) return;
  const h = result.heatmap;
  const { maxAbs } = heatmapPeaks(h);
  const cells = document.createElement('canvas');
  cells.width = h.cols;
  cells.height = h.rows;
  const cctx = cells.getContext('2d');
  const data = cctx.createImageData(h.cols, h.rows);
  h.values.forEach((row, r) => row.forEach((v, c) => {
    const i = (r * h.cols + c) * 4;
    const [cr, cg, cb] = v >= 0 ? UP : DOWN;
    data.data[i] = cr; data.data[i + 1] = cg; data.data[i + 2] = cb;
    data.data[i + 3] = maxAbs > 0 ? Math.round((Math.abs(v) / maxAbs) * 255) : 0;
  }));
  cctx.putImageData(data, 0, 0);
  const [l, t, rr, b] = h.box;
  const x = l * canvas.width;
  const y = t * canvas.height;
  const w = (rr - l) * canvas.width;
  const hh = (b - t) * canvas.height;
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.imageSmoothingEnabled = result.method !== 'occlusion';
  ctx.drawImage(cells, x, y, w, hh);
  ctx.restore();
  if (result.method === 'gradient') {
    ctx.save();
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 1, y + 1, w - 2, hh - 2);
    ctx.restore();
  }
}

async function exportPdf(file, img, results, canvases) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  let y = 56;
  const text = (t, size = 9, gap = 13) => {
    doc.setFontSize(size);
    doc.splitTextToSize(String(t), 500).forEach((part) => {
      if (y > 790) { doc.addPage(); y = 56; }
      doc.text(part, 48, y);
      y += gap;
    });
  };
  text('TrustWeave Research Lab - Explainability report (experimental)', 14, 22);
  text(`Image: ${file.name} · generated ${new Date().toLocaleString()}`);
  text('Heatmaps show where each detector was sensitive; they are not confirmed manipulated regions.', 9, 18);
  const dis = disagreementText(results);
  if (dis) text(dis, 9, 18);
  for (const result of Object.values(results)) {
    const canvas = canvases[result.detector];
    if (y > 560) { doc.addPage(); y = 56; }
    text(`${result.detector_name} · ${result.method === 'occlusion' ? `occlusion ${result.heatmap.rows}×${result.heatmap.cols}` : 'gradient × input'} · ${result.seconds}s`, 11, 16);
    if (canvas) {
      const w = 240;
      const h = (canvas.height / canvas.width) * w;
      const original = document.createElement('canvas');
      original.width = canvas.width;
      original.height = canvas.height;
      original.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      doc.addImage(original.toDataURL('image/jpeg', 0.85), 'JPEG', 48, y, w, h);
      doc.addImage(canvas.toDataURL('image/jpeg', 0.85), 'JPEG', 300, y, w, h);
      y += h + 14;
    }
    explanationText(result).forEach((line) => text(line));
    text(result.method_description, 8, 12);
    y += 8;
  }
  text('Limitations', 10, 14);
  (Object.values(results)[0]?.limitations || []).forEach((line) => text(`- ${line}`, 8, 12));
  doc.save(`trustweave-explanation-${Date.now()}.pdf`);
}

function SupportTable({ caps }) {
  return (
    <div className="rl-table-wrap">
      <table className="rl-table rl-support">
        <caption>What each detector supports (unsupported methods are never imitated)</caption>
        <thead><tr><th scope="col">Detector</th><th scope="col">Occlusion sensitivity</th><th scope="col">Gradient attribution / Grad-CAM</th></tr></thead>
        <tbody>
          {Object.entries(caps.detectors).map(([key, d]) => (
            <tr key={key}>
              <th scope="row">{d.name}</th>
              <td>{d.methods.occlusion ? 'Supported' : 'Not supported'}</td>
              <td>{d.methods.gradient ? 'Supported (gradient × input)' : <span title={d.unsupported_reason}>Not supported: {d.unsupported_reason}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ResultView({ result, img, opacity, register }) {
  const ref = useRef(null);
  useEffect(() => {
    drawOverlay(ref.current, img, result, opacity);
    register(result.detector, ref.current);
  }, [img, result, opacity, register]);
  const peaks = heatmapPeaks(result.heatmap);
  const unit = result.method === 'occlusion' ? 'points' : 'logit units';
  const scale = result.method === 'occlusion' ? peaks.maxAbs * 100 : peaks.maxAbs;
  return (
    <article className="xai-result">
      <h3>{result.detector_name} · {result.method === 'occlusion' ? 'occlusion sensitivity' : 'gradient × input'}</h3>
      <div className="xai-pair">
        <figure><img src={img.src} alt="Original uploaded image" /><figcaption>Original</figcaption></figure>
        <figure>
          <canvas ref={ref} role="img" aria-label={`Heatmap for ${result.detector_name}: ${explanationText(result).join(' ')}`} />
          <figcaption>
            <span className="xai-swatch xai-swatch--up" /> towards AI-generated · <span className="xai-swatch xai-swatch--down" /> towards authentic
            {' '}· strongest cell = {scale.toFixed(result.method === 'occlusion' ? 1 : 3)} {unit}
          </figcaption>
        </figure>
      </div>
      <ul className="rl-defs">{explanationText(result).map((line) => <li key={line}>{line}</li>)}</ul>
      <p className="rl-chart__note">{result.method_description} Computed in {result.seconds}s ({result.heatmap.passes} model pass{result.heatmap.passes === 1 ? '' : 'es'}).</p>
    </article>
  );
}

export default function ExplainPanel({ caps }) {
  const [file, setFile] = useState(null);
  const [img, setImg] = useState(null);
  const [detector, setDetector] = useState('univfd');
  const [method, setMethod] = useState('occlusion');
  const [grid, setGrid] = useState(caps?.default_grid || 5);
  const [opacity, setOpacity] = useState(0.55);
  const [results, setResults] = useState({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const canvases = useRef({});
  const register = useRef((key, canvas) => { canvases.current[key] = canvas; }).current;

  useEffect(() => {
    if (!file) return undefined;
    let alive = true;
    const reader = new FileReader();
    reader.onload = () => {
      const image = new Image();
      image.onload = () => alive && setImg(image);
      image.onerror = () => alive && setError('This image cannot be displayed in the browser.');
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
    return () => { alive = false; };
  }, [file]);

  if (!caps) return null;
  const support = caps.detectors[detector];
  const methodOk = support?.methods[method];

  async function run() {
    setError('');
    setBusy('Starting…');
    try {
      const { job } = await startExplanation({ file, detector, method, grid });
      const until = Date.now() + MAX_WAIT_MS;
      for (;;) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const status = await getExplanation(job);
        if (status.status === 'done') { setResults((prev) => ({ ...prev, [detector]: status.result })); break; }
        if (status.status === 'error') throw new Error(status.error);
        if (Date.now() > until) throw new Error('The explanation is taking too long; please try a smaller grid.');
        setBusy(`Computing… ${method === 'occlusion' ? `${grid * grid + 1} detector runs` : 'one gradient pass'}`);
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const done = Object.values(results);
  const disagreement = disagreementText(results);

  return (
    <section className="rl-card xai" aria-labelledby="xai-title">
      <h2 id="xai-title">Explainable AI <span className="rl-badge">Experimental · on demand</span></h2>
      <p className="sc-small">
        Shows which parts of an image influenced each detector’s score. It runs only when you press Explain and never
        slows down normal verification. A heatmap is not proof of manipulation and does not mark edited areas.
      </p>
      <SupportTable caps={caps} />
      <div className="xai-controls">
        <label>Image
          <input type="file" accept="image/jpeg,image/png,image/webp,image/bmp" onChange={(e) => { setFile(e.target.files?.[0] || null); setImg(null); setResults({}); setError(''); }} />
        </label>
        <label>Detector
          <select value={detector} onChange={(e) => { setDetector(e.target.value); if (!caps.detectors[e.target.value].methods[method]) setMethod('occlusion'); }}>
            {Object.entries(caps.detectors).map(([key, d]) => <option key={key} value={key}>{d.name}</option>)}
          </select>
        </label>
        <label>Method
          <select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="occlusion">Occlusion sensitivity</option>
            <option value="gradient" disabled={!support.methods.gradient}>Gradient × input{support.methods.gradient ? '' : ' (not supported)'}</option>
          </select>
        </label>
        {method === 'occlusion' && (
          <label>Grid
            <select value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
              {caps.grids.map((g) => <option key={g} value={g}>{g}×{g} ({g * g + 1} runs)</option>)}
            </select>
          </label>
        )}
        <button type="button" className="sc-btn" disabled={!file || !methodOk || Boolean(busy)} onClick={run}>
          {busy || `Explain ${METHOD_LABELS[detector] || support.name}`}
        </button>
      </div>
      {method === 'occlusion' && <p className="rl-chart__note">Occlusion repeats the detector once per grid cell; on this server a larger grid can take a few minutes.</p>}
      {error && <p role="alert" className="xai-error">{error}</p>}
      {done.length > 0 && img && (
        <>
          <div className="xai-toolbar">
            <label>Heatmap opacity
              <input type="range" min="0" max="1" step="0.05" value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
              <output>{Math.round(opacity * 100)}%</output>
            </label>
            <button type="button" className="sc-btn" disabled={pdfBusy}
              onClick={() => { setPdfBusy(true); exportPdf(file, img, results, canvases.current).catch((e) => setError(e.message)).finally(() => setPdfBusy(false)); }}>
              {pdfBusy ? 'Preparing PDF…' : 'Export PDF'}
            </button>
          </div>
          {disagreement && <p className="xai-agree">{disagreement}</p>}
          {done.map((r) => <ResultView key={r.detector} result={r} img={img} opacity={opacity} register={register} />)}
          <details className="rl-repro">
            <summary>Limitations</summary>
            <ul className="rl-defs">{caps.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
          </details>
        </>
      )}
    </section>
  );
}
