import { useCallback, useEffect, useRef, useState } from 'react';
import { disagreementText, explanationText, heatmapPeaks, startExplanation } from '../api/research.js';
import { drawHeat, pdfWriter, pollJob, progressText, readImageFile, sameOrientation } from './researchShared.js';

// Research Phase 5 (XAI). Runs only when the user presses "Explain": the server repeats the chosen production
// detector on this image (occlusion) or takes one gradient pass (UnivFD). Every heatmap is drawn from the numbers
// the server measured; nothing is generated on the client. Heatmaps show model sensitivity, not edited regions.

const UP = [213, 94, 0]; // towards AI-generated (vermillion)
const DOWN = [0, 114, 178]; // towards authentic (blue)

function heatColor(maxAbs) {
  return (v) => [...(v >= 0 ? UP : DOWN), maxAbs > 0 ? Math.abs(v) / maxAbs : 0];
}

function draw(canvas, img, result, opacity) {
  const h = result.heatmap;
  drawHeat(canvas, img, h, opacity, {
    color: heatColor(heatmapPeaks(h).maxAbs),
    smooth: result.method !== 'occlusion', // occlusion stays blocky: that is the measured resolution
    outline: result.method === 'gradient',
  });
}

async function exportPdf(file, img, results, canvases) {
  const pdf = await pdfWriter();
  pdf.text('TrustWeave Research Lab - Explainability report (experimental)', 14, 22);
  pdf.text(`Image: ${file.name} · generated ${new Date().toLocaleString()}`);
  pdf.text('Heatmaps show where each detector was sensitive; they are not confirmed manipulated regions.', 9, 18);
  const dis = disagreementText(results);
  if (dis) pdf.text(dis, 9, 18);
  for (const result of Object.values(results)) {
    pdf.gap(6);
    pdf.text(`${result.detector_name} · ${result.method === 'occlusion' ? `occlusion ${result.heatmap.rows}×${result.heatmap.cols}` : 'gradient × input'} · ${result.seconds}s`, 11, 16);
    if (canvases[result.detector]) pdf.imagePair(img, canvases[result.detector]);
    explanationText(result).forEach((line) => pdf.text(line));
    pdf.text(result.method_description, 8, 12);
  }
  pdf.gap(8);
  pdf.text('Limitations', 10, 14);
  (Object.values(results)[0]?.limitations || []).forEach((line) => pdf.text(`- ${line}`, 8, 12));
  pdf.save(`trustweave-explanation-${Date.now()}.pdf`);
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
              <td>{d.methods.gradient ? 'Supported (gradient × input)' : `Not supported: ${d.unsupported_reason}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ResultView({ result, img, opacity, register }) {
  const ref = useRef(null);
  const aligned = sameOrientation(img, result.image_size);
  useEffect(() => {
    if (aligned) draw(ref.current, img, result, opacity);
    register(result.detector, aligned ? ref.current : null);
  }, [img, result, opacity, register, aligned]);
  const peaks = heatmapPeaks(result.heatmap);
  const occlusion = result.method === 'occlusion';
  return (
    <article className="xai-result">
      <h3>{result.detector_name} · {occlusion ? 'occlusion sensitivity' : 'gradient × input'}</h3>
      <div className="xai-pair">
        <figure><img src={img.src} alt="Original uploaded image" /><figcaption>Original</figcaption></figure>
        <figure>
          {aligned ? (
            <canvas ref={ref} role="img" aria-label={`Heatmap for ${result.detector_name}: ${explanationText(result).join(' ')}`} />
          ) : (
            <p role="alert" className="xai-error">The server analysed this image in a different orientation than your browser shows, so the heatmap is not drawn (it would be misaligned).</p>
          )}
          <figcaption>
            <span className="xai-swatch xai-swatch--up" /> towards AI-generated · <span className="xai-swatch xai-swatch--down" /> towards authentic
            {' '}· strongest cell = {occlusion ? `${(peaks.maxAbs * 100).toFixed(1)} points` : `${peaks.maxAbs.toFixed(3)} logit units`} (colours are relative to it)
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
  const generation = useRef(0); // bumps on every image change: results of older jobs are dropped
  const register = useCallback((key, canvas) => { canvases.current[key] = canvas; }, []);

  useEffect(() => {
    if (!file) return undefined;
    let alive = true;
    readImageFile(file).then((image) => alive && setImg(image)).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, [file]);
  useEffect(() => () => { generation.current += 1; }, []); // unmount: ignore a running job

  if (!caps) return null;
  const support = caps.detectors[detector];
  const methodOk = support?.methods[method];

  function pickFile(next) {
    generation.current += 1;
    canvases.current = {};
    setFile(next);
    setImg(null);
    setResults({});
    setError('');
  }

  async function run() {
    const mine = generation.current;
    const isCurrent = () => generation.current === mine;
    setError('');
    setBusy('Starting…');
    try {
      const { job } = await startExplanation({ file, detector, method, grid });
      const result = await pollJob(job, { isCurrent, onProgress: (p) => setBusy(progressText(p)) });
      if (result && isCurrent()) setResults((prev) => ({ ...prev, [detector]: result }));
    } catch (e) {
      if (isCurrent()) setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const done = Object.values(results);
  const disagreement = disagreementText(results);
  const locked = Boolean(busy);

  return (
    <section className="rl-card xai" aria-labelledby="xai-title">
      <h2 id="xai-title">Explainable AI <span className="rl-badge">Experimental · on demand</span></h2>
      <p className="sc-small">
        Shows which parts of an image influenced each detector’s score. It runs only when you press Explain and never
        slows down normal verification. A heatmap is not proof of manipulation and does not mark edited areas.
      </p>
      <SupportTable caps={caps} />
      <fieldset className="xai-controls" disabled={locked}>
        <label>Image
          <input type="file" accept="image/jpeg,image/png,image/webp,image/bmp" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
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
        <button type="button" className="sc-btn" disabled={!file || !img || !methodOk || locked} onClick={run}>
          {busy || `Explain ${support.name}`}
        </button>
      </fieldset>
      <p className="rl-chart__note">
        {locked ? 'The image and settings are locked until this explanation finishes. ' : ''}
        Occlusion repeats the detector once per grid cell; on this server a larger grid can take a few minutes (limit {caps.max_job_minutes || 10} min).
      </p>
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
