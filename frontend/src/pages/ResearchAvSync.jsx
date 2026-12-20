import { useEffect, useMemo, useRef, useState } from 'react';
import { avInsufficient, avMeasured, avRangeText, avSeries, clock, startAvSync } from '../api/research.js';
import { pdfWriter, pollJob } from './researchShared.js';

// Research Phase 7 - experimental audio-video consistency (lip-sync) screening. On demand only. The server measures
// speech activity, faces and mouth movement and compares them over time; this panel draws exactly those
// measurements. A flagged moment is an inconsistency to review, never confirmed manipulation.

const H = { plot: 112, top: 8, strip: 12 };
const Y_SPEECH = H.top + H.plot + 10;
const Y_FACE = Y_SPEECH + H.strip + 6;
const HEIGHT = Y_FACE + H.strip + 22;
const LIGHT = { audio: '#0072B2', mouth: '#D55E00', speech: '#0072B2', face: '#4b5563', multi: '#9ca3af', flag: 'rgba(230,159,0,0.22)', ink: '#132032', muted: '#50607a', line: '#d6dde6' };

function path(values, x, y) {
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v === null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
    pen = true;
  });
  return d;
}

function Timeline({ series, ranges, time, onSeek, duration }) {
  const box = useRef(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const n = series.t.length;
  const pad = 8;
  const span = Math.max(duration, n / 10);
  const x = (i) => pad + (i / 10 / span) * (width - 2 * pad);
  const xt = (t) => pad + (t / span) * (width - 2 * pad);
  const y = (v) => H.top + (1 - v) * H.plot;
  const index = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const t = ((event.clientX - rect.left) - pad) / (rect.width - 2 * pad) * span;
    return Math.max(0, Math.min(n - 1, Math.round(t * 10)));
  };
  const shown = hover ?? Math.min(n - 1, Math.round(time * 10));
  const tick = Math.max(1, Math.ceil(span / 8));
  const ticks = Array.from({ length: Math.floor(span / tick) + 1 }, (_, k) => k * tick);
  const read = (v) => (v === null ? '–' : `${Math.round(v * 100)}%`);
  return (
    <div ref={box} className="av-timeline">
      <svg width={width} height={HEIGHT} role="img" onPointerMove={(e) => setHover(index(e))} onPointerLeave={() => setHover(null)}
        onClick={(e) => onSeek(index(e) / 10)}
        aria-label={`Timeline of ${clock(n / 10)}: speech-band level, mouth movement, speech activity and detected faces${ranges.length ? `, with ${ranges.length} flagged range(s)` : ''}.`}>
        {ranges.map((r, i) => (
          <g key={r.start}>
            <rect className="av-flag" x={xt(r.start)} y={2} width={Math.max(2, xt(r.end) - xt(r.start))} height={Y_FACE + H.strip - 2} />
            <text className="av-flag-num" x={xt(r.start) + 3} y={13}>{i + 1}</text>
          </g>
        ))}
        <line className="av-grid" x1={pad} x2={width - pad} y1={y(0)} y2={y(0)} />
        <path className="av-line av-line--audio" d={path(series.level, x, y)} />
        <path className="av-line av-line--mouth" d={path(series.mouth, x, y)} />
        {series.speech.map((s, i) => (s ? <rect key={`s${i}`} className="av-speech" x={x(i)} y={Y_SPEECH} width={Math.max(1, x(1) - x(0)) + 0.5} height={H.strip} /> : null))}
        {series.faces.map((f, i) => (f ? <rect key={`f${i}`} className={f > 1 ? 'av-face av-face--multi' : 'av-face'} x={x(i)} y={Y_FACE} width={Math.max(1, x(1) - x(0)) + 0.5} height={H.strip} /> : null))}
        <text className="av-axis" x={pad} y={Y_SPEECH - 2}>speech</text>
        <text className="av-axis" x={pad} y={Y_FACE - 2}>face</text>
        {ticks.map((t) => <text key={t} className="av-axis" x={xt(t)} y={HEIGHT - 6} textAnchor={t === 0 ? 'start' : 'middle'}>{clock(t).replace(/\.0$/, '')}</text>)}
        <line className="av-playhead" x1={x(shown)} x2={x(shown)} y1={2} y2={Y_FACE + H.strip} />
      </svg>
      <p className="av-readout" aria-live="off">
        <strong>{clock(shown / 10)}</strong> · speech level {read(series.level[shown])} · mouth movement {read(series.mouth[shown])}
        {' '}· speech {series.speech[shown] ? 'yes' : 'no'} · faces {series.faces[shown] ?? 0}
      </p>
    </div>
  );
}

/** A light-theme raster of the timeline for the PDF (CSS variables do not apply inside a canvas). */
function timelineCanvas(series, ranges) {
  const canvas = document.createElement('canvas');
  const w = 1000;
  canvas.width = w;
  canvas.height = 260;
  const c = canvas.getContext('2d');
  const n = series.t.length;
  const x = (i) => 10 + (i / Math.max(1, n - 1)) * (w - 20);
  const y = (v) => 10 + (1 - v) * 160;
  c.fillStyle = '#ffffff';
  c.fillRect(0, 0, w, 260);
  c.fillStyle = LIGHT.flag;
  ranges.forEach((r) => c.fillRect(x(r.start * 10), 0, Math.max(3, x(r.end * 10) - x(r.start * 10)), 220));
  [['level', LIGHT.audio], ['mouth', LIGHT.mouth]].forEach(([key, colour]) => {
    c.strokeStyle = colour;
    c.lineWidth = 2;
    c.beginPath();
    let pen = false;
    series[key].forEach((v, i) => {
      if (v === null) { pen = false; return; }
      if (pen) c.lineTo(x(i), y(v)); else c.moveTo(x(i), y(v));
      pen = true;
    });
    c.stroke();
  });
  const step = Math.max(1, x(1) - x(0)) + 0.5;
  series.speech.forEach((s, i) => { if (s) { c.fillStyle = LIGHT.speech; c.fillRect(x(i), 180, step, 14); } });
  series.faces.forEach((f, i) => { if (f) { c.fillStyle = f > 1 ? LIGHT.multi : LIGHT.face; c.fillRect(x(i), 200, step, 14); } });
  c.fillStyle = LIGHT.muted;
  c.font = '14px sans-serif';
  c.fillText('blue line: speech-band level · orange line: mouth movement · strips: speech, faces · shaded: flagged', 10, 248);
  return canvas;
}

async function exportPdf(file, result, series) {
  const pdf = await pdfWriter();
  pdf.text('TrustWeave Research Lab - Audio-video consistency report (experimental)', 14, 22);
  pdf.text(`Video: ${file.name} · ${result.video.width}×${result.video.height} · analysed ${result.measurements.seconds} s in ${result.seconds} s`);
  pdf.text('Flagged moments are measured inconsistencies to review, not confirmed manipulation. Thresholds are not validated.', 9, 18);
  pdf.text('Measured signals', 11, 16);
  avMeasured(result).forEach((line) => pdf.text(`- ${line}`));
  pdf.gap(4);
  if (result.video.has_audio || result.measurements.face_share > 0) {
    pdf.image(timelineCanvas(series, result.suspicious), 500);
  }
  pdf.text(`Experimental reading: ${result.reading.label}`, 11, 16);
  if (result.reading.message) pdf.text(result.reading.message);
  result.reading.notes.forEach((note) => pdf.text(`Note: ${note}`));
  pdf.gap(4);
  pdf.text('Flagged time ranges', 11, 16);
  if (result.suspicious.length) result.suspicious.forEach((r, i) => pdf.text(avRangeText(r, i)));
  else pdf.text('None.');
  if (result.production) {
    pdf.gap(4);
    pdf.text('Existing production detectors (unchanged thresholds; separate from the measurements above)', 11, 16);
    const { video, voice } = result.production;
    pdf.text(`Video frames: ${video.status === 'ok' ? `${video.label}. ${video.message}` : video.message}`);
    pdf.text(`Voice: ${voice.status === 'ok' ? `VoiceGuard prediction ${voice.prediction}, spoof score ${(voice.spoof_score * 100).toFixed(1)}%. ${voice.message}` : voice.message}`);
  }
  pdf.gap(4);
  pdf.text('Method', 10, 14);
  Object.values(result.method).forEach((line) => pdf.text(`- ${line}`, 8, 12));
  pdf.text('Limitations', 10, 14);
  result.limitations.forEach((line) => pdf.text(`- ${line}`, 8, 12));
  pdf.save(`trustweave-avsync-${Date.now()}.pdf`);
}

export default function AvSyncPanel({ caps }) {
  const [file, setFile] = useState(null);
  const [url, setUrl] = useState('');
  const [detectors, setDetectors] = useState(false);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [pdfBusy, setPdfBusy] = useState(false);
  const [time, setTime] = useState(0);
  const video = useRef(null);
  const generation = useRef(0);

  const urlRef = useRef('');
  useEffect(() => () => {
    generation.current += 1;
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
  }, []);
  const series = useMemo(() => (result ? avSeries(result.timeline) : null), [result]);

  const limits = caps?.avsync;
  if (!limits) return null;

  function pickFile(next) {
    generation.current += 1;
    setResult(null);
    setError('');
    setTime(0);
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = '';
    const tooBig = next && next.size > limits.max_mb * 1024 * 1024;
    if (tooBig) setError(`The video is larger than ${limits.max_mb} MB.`);
    const usable = tooBig ? null : next;
    if (usable) urlRef.current = URL.createObjectURL(usable);
    setFile(usable);
    setUrl(urlRef.current);
  }

  function seek(t) {
    setTime(t);
    if (video.current) video.current.currentTime = t;
  }

  async function run() {
    const mine = generation.current;
    const isCurrent = () => generation.current === mine;
    setError('');
    setResult(null);
    setBusy('Uploading…');
    try {
      const { job } = await startAvSync({ file, detectors });
      const out = await pollJob(job, {
        isCurrent,
        onProgress: (p) => setBusy(p?.total ? `Analysing… ${Math.round((p.done / p.total) * 100)}%` : 'Analysing…'),
      });
      if (out && isCurrent()) setResult(out);
    } catch (e) {
      if (isCurrent()) setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const locked = Boolean(busy);
  const insufficient = result && avInsufficient(result);

  return (
    <section className="rl-card xai" aria-labelledby="av-title">
      <h2 id="av-title">Audio-video consistency (lip-sync) <span className="rl-badge">Experimental · on demand</span></h2>
      <p className="sc-small">
        Measures when speech is heard and when the visible mouth moves, then compares the two over time. Flagged moments
        are <strong>measured inconsistencies to review</strong>, not confirmed manipulation, and the thresholds have not
        been validated on a lip-sync dataset.
      </p>
      <fieldset className="xai-controls" disabled={locked}>
        <label>Video ({limits.formats.map((f) => f.slice(1).toUpperCase()).join(' or ')}, up to {limits.max_mb} MB)
          <input type="file" accept="video/mp4,video/webm,.mp4,.webm" onChange={(e) => pickFile(e.target.files?.[0] || null)} />
        </label>
        <label className="rg-check">
          <input type="checkbox" checked={detectors} onChange={(e) => setDetectors(e.target.checked)} />
          Also run the existing frame and voice detectors (slower)
        </label>
        <button type="button" className="sc-btn" disabled={!file || locked} onClick={run}>{busy || 'Analyse audio-video consistency'}</button>
      </fieldset>
      <p className="rl-chart__note">
        {locked ? 'The video and settings are locked until this analysis finishes. ' : ''}
        The first {limits.max_seconds} s are analysed; one analysis runs at a time and stops after {caps.max_job_minutes || 10} minutes.
      </p>
      {error && <p role="alert" className="xai-error">{error}</p>}
      {url && (
        <video ref={video} className="av-video" src={url} controls playsInline preload="metadata"
          onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)} onSeeked={(e) => setTime(e.currentTarget.currentTime)} />
      )}
      {result && series && (
        <div className="xai-result">
          <div className={`av-reading${insufficient ? ' av-reading--muted' : ''}`}>
            <span className="rl-badge">{insufficient ? 'Insufficient evidence' : 'Experimental reading'}</span>
            <h3>{result.reading.label}</h3>
            {result.reading.message && <p>{result.reading.message}</p>}
            {result.reading.notes.map((note) => <p key={note} className="sc-small">{note}</p>)}
          </div>
          {result.video.has_audio || result.measurements.face_share > 0 ? (
            <>
              <ul className="rl-legend" aria-label="Timeline legend">
                <li><i className="av-key av-key--audio" />Speech-band level</li>
                <li><i className="av-key av-key--mouth" />Mouth movement</li>
                <li><i className="av-key av-key--speech" />Speech detected</li>
                <li><i className="av-key av-key--face" />One face · <i className="av-key av-key--multi" />several faces</li>
                <li><i className="av-key av-key--flag" />Flagged range</li>
              </ul>
              <Timeline series={series} ranges={result.suspicious} time={time} onSeek={seek} duration={result.measurements.seconds} />
              <p className="rl-chart__note">Lines are relative (0 = the clip’s quietest/stillest, 1 = its loudest/most movement). Tap or click the timeline to move the video there.</p>
            </>
          ) : null}
          <h3 className="rl-subhead">Flagged moments</h3>
          {result.suspicious.length ? (
            <ol className="av-ranges">
              {result.suspicious.map((r) => (
                <li key={r.start}>
                  <button type="button" className="av-jump" onClick={() => seek(r.start)}>{clock(r.start)}–{clock(r.end)}</button>
                  {' '}{r.explanation}.
                </li>
              ))}
            </ol>
          ) : <p className="sc-small">None{insufficient ? ' (not enough evidence to check)' : ''}.</p>}
          <h3 className="rl-subhead">Measured signals</h3>
          <ul className="rl-defs">{avMeasured(result).map((l) => <li key={l}>{l}</li>)}</ul>
          {result.production && (
            <>
              <h3 className="rl-subhead">Existing detectors (unchanged, reported separately)</h3>
              <ul className="rl-defs">
                <li>Video frames: {result.production.video.status === 'ok' ? `${result.production.video.label}. ${result.production.video.message}` : result.production.video.message}</li>
                <li>Voice: {result.production.voice.status === 'ok'
                  ? `VoiceGuard prediction ${result.production.voice.prediction}, spoof score ${(result.production.voice.spoof_score * 100).toFixed(1)}%. ${result.production.voice.message}`
                  : result.production.voice.message}</li>
              </ul>
            </>
          )}
          <div className="xai-toolbar">
            <span className="rl-chart__note">{result.seconds} s on the server.</span>
            <button type="button" className="sc-btn" disabled={pdfBusy}
              onClick={() => { setPdfBusy(true); exportPdf(file, result, series).catch((e) => setError(e.message)).finally(() => setPdfBusy(false)); }}>
              {pdfBusy ? 'Preparing PDF…' : 'Export PDF'}
            </button>
          </div>
          <details className="rl-repro">
            <summary>Method and limitations</summary>
            <ul className="rl-defs">
              {Object.values(result.method).map((l) => <li key={l}>{l}</li>)}
              {result.limitations.map((l) => <li key={l}>{l}</li>)}
            </ul>
          </details>
        </div>
      )}
    </section>
  );
}
