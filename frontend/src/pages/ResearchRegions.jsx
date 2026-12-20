import { useEffect, useRef, useState } from 'react';
import { boxPosition, rankedPatches, regionFindings, startRegionScan } from '../api/research.js';
import { drawHeat, pdfWriter, pollJob, progressText, readImageFile, sameOrientation } from './researchShared.js';

// Research Phase 6 - experimental partial-manipulation screening. On demand only: the server runs the production
// detectors on overlapping patches and returns each patch's score. The heatmap is drawn from those scores only;
// it shows regional AI signals, never confirmed manipulated regions.

const DETECTORS = ['detectra', 'smaug', 'univfd'];
const SHORT = { detectra: 'Detectra-OpenFake', smaug: 'Smaug', univfd: 'UnivFD' };
const HOT = [213, 94, 0];

// Absolute scale (not relative): opacity grows with the score; below 0.5 the cell is faint, at/above it is strong.
const scoreColor = (v) => [...HOT, v < 0.5 ? v * 0.5 : 0.35 + (v - 0.5) * 1.3];
const agreeColor = (n) => (count) => [...HOT, n ? count / n : 0];

function viewHeat(scan, view) {
  const hm = scan.heatmaps;
  if (view !== 'agreement') return { rows: hm.rows, cols: hm.cols, values: hm.values[view], box: [0, 0, 1, 1] };
  const dets = Object.keys(hm.values);
  const values = hm.values[dets[0]].map((row, r) => row.map((_, c) => {
    const cell = dets.map((d) => hm.values[d][r][c]);
    return cell.some((v) => v === null) ? null : cell.filter((v) => v >= scan.threshold).length;
  }));
  return { rows: hm.rows, cols: hm.cols, values, box: [0, 0, 1, 1] };
}

function draw(canvas, img, scan, view, opacity) {
  const n = Object.keys(scan.whole).length;
  const flagged = scan.patches.filter((p) => (view === 'agreement'
    ? Object.values(p.scores).every((s) => s >= scan.threshold)
    : p.scores[view] >= scan.threshold)).map((p) => p.box);
  drawHeat(canvas, img, viewHeat(scan, view), opacity, {
    color: view === 'agreement' ? agreeColor(n) : scoreColor, marks: flagged.slice(0, 6),
  });
}

async function exportPdf(file, img, scan, canvas, view) {
  const pdf = await pdfWriter();
  pdf.text('TrustWeave Research Lab - Regional AI signal report (experimental)', 14, 22);
  pdf.text(`Image: ${file.name} · ${scan.image_size.join('×')} px · ${scan.density_label} (${scan.patch_px.join('×')} px) · ${scan.runs} model runs in ${scan.seconds}s`);
  pdf.text('Regional AI signals are not confirmed manipulated regions; localisation accuracy has not been validated.', 9, 18);
  if (canvas) {
    pdf.text(`Heatmap: ${view === 'agreement' ? 'number of detectors at or above 50%' : `${SHORT[view]} patch scores`} (dashed boxes: patches at or above 50%)`, 8, 12);
    pdf.imagePair(img, canvas);
  }
  pdf.text('Findings', 11, 16);
  regionFindings(scan, SHORT).forEach((line) => pdf.text(line));
  pdf.gap(6);
  pdf.text('Highest-scoring patches', 11, 16);
  rankedPatches(scan, 10).forEach((p) => pdf.text(
    `#${p.index + 1} ${boxPosition(p.box)}: ${Object.entries(p.scores).map(([d, s]) => `${SHORT[d]} ${(s * 100).toFixed(1)}%`).join(' · ')}`, 8, 12,
  ));
  pdf.gap(6);
  pdf.text('Limitations', 10, 14);
  scan.limitations.forEach((line) => pdf.text(`- ${line}`, 8, 12));
  pdf.save(`trustweave-regions-${Date.now()}.pdf`);
}

export default function RegionPanel({ caps }) {
  const [file, setFile] = useState(null);
  const [img, setImg] = useState(null);
  const [chosen, setChosen] = useState(['univfd']);
  const [density, setDensity] = useState('coarse');
  const [scan, setScan] = useState(null);
  const [view, setView] = useState('univfd');
  const [opacity, setOpacity] = useState(0.55);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const canvas = useRef(null);
  const generation = useRef(0);

  useEffect(() => {
    if (!file) return undefined;
    let alive = true;
    readImageFile(file).then((image) => alive && setImg(image)).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
  }, [file]);
  useEffect(() => () => { generation.current += 1; }, []);
  const aligned = Boolean(scan && img && sameOrientation(img, scan.image_size));
  useEffect(() => { if (aligned) draw(canvas.current, img, scan, view, opacity); }, [aligned, img, scan, view, opacity]);

  if (!caps?.regions) return null;

  function pickFile(next) {
    generation.current += 1;
    setFile(next);
    setImg(null);
    setScan(null);
    setError('');
  }

  const toggle = (d) => setChosen((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : DETECTORS.filter((x) => x === d || prev.includes(x))));

  async function run() {
    const mine = generation.current;
    const isCurrent = () => generation.current === mine;
    setError('');
    setScan(null);
    setBusy('Starting…');
    try {
      const { job } = await startRegionScan({ file, detectors: chosen, density });
      const result = await pollJob(job, { isCurrent, onProgress: (p) => setBusy(progressText(p)) });
      if (result && isCurrent()) {
        setScan(result);
        setView(Object.keys(result.whole)[0]);
      }
    } catch (e) {
      if (isCurrent()) setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const locked = Boolean(busy);
  const patchCount = density === 'fine' ? 16 : 9;
  const runs = chosen.length * (patchCount + 1);
  const dets = scan ? Object.keys(scan.whole) : [];

  return (
    <section className="rl-card xai" aria-labelledby="rg-title">
      <h2 id="rg-title">Partial manipulation screening <span className="rl-badge">Experimental · on demand</span></h2>
      <p className="sc-small">
        Runs the existing detectors on overlapping patches of an image to look for regions that score differently
        from the whole. A high patch score is a <strong>regional AI signal</strong> to inspect, not a confirmed
        manipulated region. Localisation accuracy has not been validated.
      </p>
      <fieldset className="xai-controls" disabled={locked}>
        <label>Image
          <input type="file" accept="image/jpeg,image/png,image/webp,image/bmp" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
        </label>
        <div className="rg-dets" role="group" aria-label="Detectors">
          {DETECTORS.map((d) => (
            <label key={d} className="rg-check"><input type="checkbox" checked={chosen.includes(d)} onChange={() => toggle(d)} /> {SHORT[d]}</label>
          ))}
        </div>
        <label>Patches
          <select value={density} onChange={(e) => setDensity(e.target.value)}>
            {Object.entries(caps.regions.densities).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
        </label>
        <button type="button" className="sc-btn" disabled={!file || !img || !chosen.length || locked} onClick={run}>
          {busy || `Scan regions (${runs} runs)`}
        </button>
      </fieldset>
      <p className="rl-chart__note">
        {locked ? 'The image and settings are locked until this scan finishes. ' : ''}
        Each detector runs once on the whole image and once per patch; one analysis runs at a time and stops after {caps.max_job_minutes || 10} minutes.
      </p>
      {error && <p role="alert" className="xai-error">{error}</p>}
      {scan && img && (
        <>
          <div className="xai-toolbar">
            <div className="rl-seg" role="radiogroup" aria-label="Heatmap">
              {[...dets, ...(dets.length > 1 ? ['agreement'] : [])].map((k) => (
                <button key={k} type="button" role="radio" aria-checked={view === k} className={view === k ? 'is-active' : undefined} onClick={() => setView(k)}>
                  {k === 'agreement' ? 'Agreement' : SHORT[k]}
                </button>
              ))}
            </div>
            <label>Heatmap opacity
              <input type="range" min="0" max="1" step="0.05" value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
              <output>{Math.round(opacity * 100)}%</output>
            </label>
            <button type="button" className="sc-btn" disabled={pdfBusy}
              onClick={() => { setPdfBusy(true); exportPdf(file, img, scan, aligned ? canvas.current : null, view).catch((e) => setError(e.message)).finally(() => setPdfBusy(false)); }}>
              {pdfBusy ? 'Preparing PDF…' : 'Export PDF'}
            </button>
          </div>
          <div className="xai-pair">
            <figure><img src={img.src} alt="Original uploaded image" /><figcaption>Original</figcaption></figure>
            <figure>
              {aligned ? (
                <canvas ref={canvas} role="img" aria-label={`Regional score heatmap. ${regionFindings(scan, SHORT).join(' ')}`} />
              ) : (
                <p role="alert" className="xai-error">The server analysed this image in a different orientation than your browser shows, so the heatmap is not drawn.</p>
              )}
              <figcaption>
                {view === 'agreement'
                  ? 'Darker = more detectors at or above 50% for that area.'
                  : `${SHORT[view]} patch scores: faint below 50%, strong at or above 50% (absolute scale).`}
                {' '}Dashed boxes: patches at or above the threshold.
              </figcaption>
            </figure>
          </div>
          <h3 className="rl-subhead">Findings</h3>
          <ul className="rl-defs">{regionFindings(scan, SHORT).map((l) => <li key={l}>{l}</li>)}</ul>
          <div className="rl-table-wrap">
            <table className="rl-table">
              <caption>Highest-scoring patches ({scan.density_label}, {scan.patch_px.join('×')} px; scores in %, threshold 50)</caption>
              <thead>
                <tr><th scope="col">Patch</th>{dets.map((d) => <th key={d} scope="col">{SHORT[d]}</th>)}<th scope="col">At/above 50%</th></tr>
              </thead>
              <tbody>
                <tr className="rl-row--vote"><th scope="row">Whole image</th>{dets.map((d) => <td key={d}>{(scan.whole[d] * 100).toFixed(1)}</td>)}<td>{dets.filter((d) => scan.whole[d] >= 0.5).map((d) => SHORT[d]).join(', ') || '–'}</td></tr>
                {rankedPatches(scan).map((p) => (
                  <tr key={p.index}>
                    <th scope="row">#{p.index + 1} {boxPosition(p.box)}</th>
                    {dets.map((d) => <td key={d}>{(p.scores[d] * 100).toFixed(1)}</td>)}
                    <td>{p.flagged_by.map((d) => SHORT[d]).join(', ') || '–'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="rl-chart__note">{scan.runs} model runs in {scan.seconds}s. Patch scores are each detector’s raw 0–1 output, not calibrated probabilities.</p>
          <details className="rl-repro">
            <summary>Limitations</summary>
            <ul className="rl-defs">{scan.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
          </details>
        </>
      )}
    </section>
  );
}

