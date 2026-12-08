import { useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/authContextValue.js';
import { ApiError, MAX_IMAGE_BYTES, compareImageFiles } from '../../api/verification';
import { PhotoError, filesAreIdentical, loadPhoto, validatePhotoFile } from '../../utils/photoCompare';
import { askWeave } from '../../utils/askWeave.js';
import { SingleImageAnalysis } from '../../components/ImageAnalysis.jsx';
import ImageCard from './ImageCard.jsx';
import CompareViewer from './CompareViewer.jsx';
import ChangeMap from './ChangeMap.jsx';
import PcIcon from './PcIcon.jsx';
import { AnalysisStages, OverallFindings, ResultSummary, VoteRow } from './ResultSummary.jsx';
import { RESET_VIEW } from './zoomMath.js';
import {
  DEFAULT_THRESHOLD,
  MAP_MODES,
  changeStats,
  findRegions,
  paintMap,
  prepareComparison,
} from './diffEngine.js';
import { buildFindings, ssimExplanation, swapServerResult, weaveQuestion } from './findings.js';
import './PhotoCompare.css';

// Smart Photo Comparison workspace (/verify/photo-comparison).
// - The pixel comparison, change maps and before/after views run in this browser; nothing is uploaded for them.
// - "Run authenticity analysis" uploads both images once to /api/image/compare: SHA-256, metadata, C2PA, SSIM,
//   perceptual hash, and Detectra + Smaug + UnivFD on each image (sequentially, on the server's shared models).
// - Nothing is saved unless the signed-in user ticks "Save to history".

const EMPTY = { a: null, b: null };
const MAX_SERVER_LABEL = `${MAX_IMAGE_BYTES / (1024 * 1024)} MB`;

export default function PhotoCompareWorkspace() {
  const titleId = useId();
  const consentId = useId();
  const { isAuthenticated } = useAuth();

  const [photos, setPhotos] = useState(EMPTY);
  const [loading, setLoading] = useState({ a: false, b: false });
  const [errors, setErrors] = useState({ a: '', b: '' });
  const [local, setLocal] = useState({ status: 'idle' });
  const [threshold, setThreshold] = useState(DEFAULT_THRESHOLD);
  const [mapMode, setMapMode] = useState('highlight');
  const [mapUrl, setMapUrl] = useState('');
  const [view, setView] = useState(RESET_VIEW);
  const [focusRequest, setFocusRequest] = useState(null);
  const [server, setServer] = useState({ status: 'idle' });
  const [saveConsent, setSaveConsent] = useState(false);
  const [pdfState, setPdfState] = useState('idle');

  const tokens = useRef({ a: 0, b: 0 });
  const controller = useRef(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  const photoA = photos.a;
  const photoB = photos.b;
  const deferredThreshold = useDeferredValue(threshold);
  const deferredMode = useDeferredValue(mapMode);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);

  // Each photo's object URL is released when it is replaced, removed, or the page closes.
  const urlA = photoA?.url || '';
  const urlB = photoB?.url || '';
  const ownedUrls = useRef(new Set());
  useEffect(() => {
    [urlA, urlB].filter(Boolean).forEach((u) => ownedUrls.current.add(u));
    for (const u of [...ownedUrls.current]) {
      if (u !== urlA && u !== urlB) {
        URL.revokeObjectURL(u);
        ownedUrls.current.delete(u);
      }
    }
  }, [urlA, urlB]);
  useEffect(() => () => ownedUrls.current.forEach((u) => URL.revokeObjectURL(u)), []);

  /* ---------- loading images ---------- */

  const handleFiles = async (slot, files) => {
    if (!files || files.length === 0) return;
    const file = files[0];
    const problem = validatePhotoFile(file);
    if (problem) {
      setErrors((e) => ({ ...e, [slot]: problem }));
      return;
    }
    tokens.current[slot] += 1;
    const token = tokens.current[slot];
    setErrors((e) => ({ ...e, [slot]: '' }));
    setLoading((l) => ({ ...l, [slot]: true }));
    try {
      const photo = await loadPhoto(file);
      if (token !== tokens.current[slot] || !mounted.current) {
        URL.revokeObjectURL(photo.url);
        return;
      }
      setPhotos((p) => ({ ...p, [slot]: photo }));
    } catch (error) {
      if (token !== tokens.current[slot] || !mounted.current) return;
      setErrors((e) => ({ ...e, [slot]: error instanceof PhotoError ? error.message : 'This file could not be read as an image.' }));
    } finally {
      if (token === tokens.current[slot] && mounted.current) setLoading((l) => ({ ...l, [slot]: false }));
    }
  };

  const removeSlot = (slot) => {
    tokens.current[slot] += 1;
    setPhotos((p) => ({ ...p, [slot]: null }));
    setErrors((e) => ({ ...e, [slot]: '' }));
    setLoading((l) => ({ ...l, [slot]: false }));
  };

  const cancelServer = useCallback(() => {
    controller.current?.abort();
    inFlight.current = false;
    setServer({ status: 'idle' });
  }, []);

  const newComparison = () => {
    cancelServer();
    removeSlot('a');
    removeSlot('b');
    setThreshold(DEFAULT_THRESHOLD);
    setMapMode('highlight');
    setView(RESET_VIEW);
    setPdfState('idle');
  };

  // Swapping changes which image is the frame/reference. Server results follow the files, so no model runs again.
  const swap = () => {
    setPhotos((p) => ({ a: p.b, b: p.a }));
    setErrors((e) => ({ a: e.b, b: e.a }));
    setView(RESET_VIEW);
  };

  /* ---------- local (browser) comparison ---------- */

  useEffect(() => {
    if (!photoA || !photoB) {
      setLocal({ status: 'idle' });
      return undefined;
    }
    let cancelled = false;
    const abort = new AbortController();
    setLocal({ status: 'running' });
    const timer = window.setTimeout(async () => {
      try {
        const prep = prepareComparison(photoA.img, photoB.img);
        const identical = await filesAreIdentical(photoA.file, photoB.file, abort.signal);
        if (!cancelled) setLocal({ status: 'done', prep, identical, forA: photoA, forB: photoB });
      } catch (error) {
        if (cancelled || error?.name === 'AbortError') return;
        setLocal({ status: 'error', message: 'This browser could not compare these images. They may be too large for this device; try smaller images.' });
      }
    }, 30);
    return () => {
      cancelled = true;
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [photoA, photoB]);

  const done = local.status === 'done' && local.forA === photoA && local.forB === photoB ? local : null;
  const prep = done?.prep || null;

  const stats = useMemo(() => (prep ? changeStats(prep.diff, deferredThreshold) : null), [prep, deferredThreshold]);
  const regions = useMemo(
    () => (prep ? findRegions(prep.diff, prep.width, prep.height, deferredThreshold) : { regions: [], concentrated: false }),
    [prep, deferredThreshold],
  );

  // Paint the change map and expose it as an object URL (shared by the viewer, the map section and the PDF).
  useEffect(() => {
    if (!prep) {
      setMapUrl('');
      return undefined;
    }
    let cancelled = false;
    let url = '';
    const canvas = document.createElement('canvas');
    canvas.width = prep.width;
    canvas.height = prep.height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(paintMap(deferredMode, prep, deferredThreshold), prep.width, prep.height), 0, 0);
    canvas.toBlob((blob) => {
      canvas.width = 0;
      canvas.height = 0;
      if (cancelled || !blob) return;
      url = URL.createObjectURL(blob);
      setMapUrl(url);
    }, 'image/png');
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [prep, deferredMode, deferredThreshold]);

  const localSummary = prep && stats
    ? {
        stats,
        regions,
        meanDifferencePercent: prep.meanDifferencePercent,
        aspectMismatch: prep.aspectMismatch,
        identical: done.identical,
      }
    : null;

  /* ---------- server analysis ---------- */

  const serverData = useMemo(() => {
    if (server.status !== 'done' || !photoA || !photoB) return null;
    const [fa, fb] = server.files;
    if (fa === photoA.file && fb === photoB.file) return server.data;
    if (fa === photoB.file && fb === photoA.file) return swapServerResult(server.data);
    return null;
  }, [server, photoA, photoB]);

  // A different file (not a swap) makes an earlier server result or error stale.
  const pairMatches =
    server.files && photoA && photoB && new Set(server.files).has(photoA.file) && new Set(server.files).has(photoB.file);
  useEffect(() => {
    if ((server.status === 'done' || server.status === 'error') && !pairMatches) {
      setServer({ status: 'idle' });
      setPdfState('idle');
    }
  }, [pairMatches, server.status]);

  const tooLargeForServer = [photoA, photoB].filter((p) => p && p.file.size > MAX_IMAGE_BYTES);

  const runServer = async () => {
    if (inFlight.current || !photoA || !photoB || tooLargeForServer.length) return; // duplicate-request guard
    inFlight.current = true;
    controller.current?.abort();
    const current = new AbortController();
    controller.current = current;
    const files = [photoA.file, photoB.file];
    setServer({ status: 'busy', files, progress: { phase: 'uploading', percent: 0 }, startedAt: Date.now() });
    try {
      const data = await compareImageFiles(files[0], files[1], {
        signal: current.signal,
        saveToHistory: isAuthenticated && saveConsent,
        // Real transfer progress only; the moment the upload finishes starts the server-stage clock.
        onProgress: (progress) =>
          setServer((s) =>
            s.status === 'busy'
              ? { ...s, progress, processingAt: progress.phase === 'processing' ? s.processingAt || Date.now() : s.processingAt }
              : s,
          ),
      });
      if (!mounted.current || controller.current !== current) return;
      setServer({ status: 'done', files, data });
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'aborted') return;
      if (!mounted.current) return;
      setServer({ status: 'error', files, message: error instanceof ApiError ? error.message : 'The analysis failed. Please try again.' });
    } finally {
      if (controller.current === current) inFlight.current = false;
    }
  };

  /* ---------- derived text ---------- */

  const names = ['Image A', 'Image B'];
  const findings = useMemo(
    () => (localSummary ? buildFindings({ local: localSummary, server: serverData, names }) : []),
    [localSummary?.stats, localSummary?.regions, serverData], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const downloadMap = () => {
    if (!mapUrl) return;
    const a = document.createElement('a');
    a.href = mapUrl;
    a.download = `trustweave-change-map-${mapMode}.png`;
    a.rel = 'noopener';
    document.body.appendChild(a); // some browsers only honour click() on an attached link
    a.click();
    a.remove();
  };

  const downloadPdf = async () => {
    if (pdfState === 'busy' || !photoA || !photoB) return;
    setPdfState('busy');
    try {
      const { buildComparisonPdf } = await import('./report.js');
      const pdf = await buildComparisonPdf({
        photos: [photoA, photoB],
        local: localSummary,
        server: serverData,
        findings,
        threshold,
        mapUrl,
        mapModeLabel: MAP_MODES.find((m) => m.key === mapMode)?.label || mapMode,
      });
      pdf.save(`trustweave-photo-comparison-${new Date().toISOString().slice(0, 10)}.pdf`);
      if (mounted.current) setPdfState('idle');
    } catch {
      if (mounted.current) setPdfState('error');
    }
  };

  /* ---------- render ---------- */

  const busy = server.status === 'busy';
  const hasAny = Boolean(photoA || photoB || loading.a || loading.b || errors.a || errors.b);
  const aspect = photoA ? photoA.width / photoA.height : 4 / 3;
  const s = serverData?.structure;

  return (
    <section className="pc" aria-labelledby={titleId}>
      <header className="pc-head">
        <div>
          <h2 id={titleId} className="pc-head__title">
            Smart Photo Comparison
          </h2>
          <p className="pc-head__sub">Compare two images, see exactly what changed, and check each one with three independent AI detectors.</p>
        </div>
        <div className="pc-head__actions">
          <button type="button" className="pc-btn pc-btn--quiet" onClick={swap} disabled={!photoA || !photoB || busy}>
            <PcIcon name="swap" size={16} />
            Swap images
          </button>
          <button type="button" className="pc-btn pc-btn--quiet" onClick={newComparison} disabled={!hasAny}>
            <PcIcon name="reset" size={16} />
            New comparison
          </button>
        </div>
      </header>

      <p className="pc-privacy">
        <PcIcon name="shield" size={16} />
        <span>
          The visual comparison runs in your browser. Images are uploaded only when you run the authenticity analysis,
          and they are never stored. Image A is used as the frame for the comparison views; it is not assumed to be the
          genuine one.
        </span>
      </p>

      <div className="pc-cards">
        {['a', 'b'].map((slot, i) => (
          <ImageCard
            key={slot}
            slot={slot}
            label={names[i]}
            role={i === 0 ? 'Reference frame' : 'Compared image'}
            photo={photos[slot]}
            report={serverData?.images[i] || null}
            analysed={Boolean(serverData)}
            loading={loading[slot]}
            error={errors[slot]}
            busy={busy}
            onFiles={(files) => handleFiles(slot, files)}
            onRemove={() => removeSlot(slot)}
          />
        ))}
      </div>

      {photoA && photoB && (
        <div className="pc-analyse">
          <div className="pc-analyse__text">
            <p className="pc-analyse__title">Authenticity analysis</p>
            <p className="pc-small pc-muted">
              Uploads both images once for SHA-256 fingerprints, image information, Content Credentials, structural
              similarity and three AI detectors per image. It can take up to a minute.
            </p>
            {isAuthenticated ? (
              <label className="pc-consent" htmlFor={consentId}>
                <input id={consentId} type="checkbox" checked={saveConsent} onChange={(e) => setSaveConsent(e.target.checked)} disabled={busy} />
                Save a summary of this comparison to my verification history (names, fingerprints and results; never the images)
              </label>
            ) : (
              <p className="pc-small pc-muted">
                <Link to="/login">Log in</Link> if you want to save comparisons to your history.
              </p>
            )}
          </div>
          <button
            type="button"
            className="pc-btn pc-btn--primary"
            onClick={runServer}
            disabled={busy || server.status === 'done' || tooLargeForServer.length > 0}
            aria-busy={busy}
          >
            <PcIcon name={server.status === 'done' ? 'check' : 'sparkle'} size={17} />
            {busy ? 'Analysing…' : server.status === 'done' ? 'Analysis complete' : 'Run authenticity analysis'}
          </button>
        </div>
      )}
      {tooLargeForServer.length > 0 && (
        <p className="pc-msg pc-msg--warn" role="note">
          The server analysis accepts images up to {MAX_SERVER_LABEL}. The visual comparison below still works in your browser.
        </p>
      )}
      {busy && (
        <AnalysisStages progress={server.progress} startedAt={server.startedAt} processingAt={server.processingAt} onCancel={cancelServer} />
      )}
      {server.status === 'error' && (
        <p className="pc-msg pc-msg--error" role="alert">
          <strong>The authenticity analysis did not complete.</strong> {server.message}{' '}
          <button type="button" className="pc-link" onClick={runServer}>
            Try again
          </button>
        </p>
      )}
      {serverData?.save_message && (
        <p className={`pc-msg ${serverData.saved_to_history ? 'pc-msg--info' : 'pc-msg--quiet'}`} role="status">
          {serverData.save_message}
          {serverData.saved_to_history && (
            <>
              {' '}
              <Link to="/dashboard#recent-verifications">View history</Link>
            </>
          )}
        </p>
      )}

      {(!photoA || !photoB) && (
        <p className="pc-placeholder">
          Add {photoA || photoB ? 'the other image' : 'two images'} to start. You will get a result summary, an interactive
          before-and-after view, a change map and plain-language findings.
        </p>
      )}
      {photoA && photoB && local.status === 'running' && (
        <p className="pc-msg pc-msg--info" role="status">
          <span className="pc-spinner pc-spinner--inline" aria-hidden="true" /> Comparing the images in your browser…
        </p>
      )}
      {photoA && photoB && local.status === 'error' && (
        <p className="pc-msg pc-msg--error" role="alert">
          {local.message}
        </p>
      )}

      {localSummary && (
        <>
          {/* ---------- 1. result summary + overall findings ---------- */}
          <ResultSummary id={`${titleId}-summary`} names={names} local={localSummary} server={serverData} busy={busy} threshold={threshold} />
          <OverallFindings id={`${titleId}-overall`} names={names} local={localSummary} server={serverData} busy={busy} />

          {/* ---------- 2. interactive before & after ---------- */}
          <section className="pc-section" aria-labelledby={`${titleId}-viewer`}>
            <h3 id={`${titleId}-viewer`} className="pc-section__title">
              Interactive Before &amp; After
            </h3>
            {prep.aspectMismatch && (
              <p className="pc-msg pc-msg--warn" role="note">
                The images have different proportions, so Image B is stretched to Image A&rsquo;s frame. Differences
                caused by the stretch are not edits.
              </p>
            )}
            <CompareViewer
              urlA={photoA.url}
              urlB={photoB.url}
              mapUrl={mapUrl}
              aspect={aspect}
              regions={regions.regions}
              view={view}
              onView={setView}
              focusRequest={focusRequest}
            />
          </section>

          {/* ---------- 3. highlighted changes ---------- */}
          <section className="pc-section" aria-labelledby={`${titleId}-map`}>
            <h3 id={`${titleId}-map`} className="pc-section__title">
              Highlighted Image Changes
            </h3>
            <ChangeMap
              mapUrl={mapUrl}
              mode={mapMode}
              onMode={setMapMode}
              threshold={threshold}
              onThreshold={setThreshold}
              aspect={prep.width / prep.height}
              regions={regions.regions}
              stats={stats}
              onInspect={(region) => setFocusRequest({ region, at: Date.now() })}
              onDownload={downloadMap}
            />
          </section>

          {/* ---------- 4. what we found ---------- */}
          <section className="pc-section" aria-labelledby={`${titleId}-found`}>
            <div className="pc-section__head">
              <h3 id={`${titleId}-found`} className="pc-section__title">
                What We Found
              </h3>
              <button
                type="button"
                className="pc-btn pc-btn--quiet pc-btn--sm"
                onClick={() => askWeave(weaveQuestion({ local: localSummary, server: serverData }))}
              >
                <PcIcon name="sparkle" size={15} />
                Ask Weave AI to explain
              </button>
            </div>
            <ul className="pc-findings">
              {findings.map((f) => (
                <li key={f.title} className={`pc-finding pc-finding--${f.tone}`}>
                  <PcIcon name={f.tone === 'ok' ? 'check' : f.tone === 'risk' || f.tone === 'warn' ? 'alert' : 'info'} size={18} />
                  <div>
                    <p className="pc-finding__title">{f.title}</p>
                    <p className="pc-finding__text">{f.text}</p>
                  </div>
                </li>
              ))}
            </ul>
            <p className="pc-small pc-muted">
              Findings are generated from the measurements on this page. Weave AI only receives the summary numbers you see
              in its message box (no images, names or fingerprints) and you decide whether to send it.
            </p>
          </section>

          {/* ---------- 5. authenticity evidence ---------- */}
          <section className="pc-section" aria-labelledby={`${titleId}-evidence`}>
            <h3 id={`${titleId}-evidence`} className="pc-section__title">
              Authenticity Evidence
            </h3>
            {serverData ? (
              <div className="pc-evidence">
                <div className="pc-evidence__block">
                  <p className="pc-evidence__title">
                    <PcIcon name="fingerprint" size={17} /> Digital Fingerprint Verification
                  </p>
                  <p className={`pc-badge pc-badge--${serverData.exact_match ? 'ok' : 'info'}`}>
                    {serverData.exact_match ? 'Fingerprints match' : 'Fingerprints differ'}
                  </p>
                  {serverData.images.map((image, i) => (
                    <p key={i} className="pc-hash">
                      <span>{names[i]} SHA-256</span>
                      <code>{image.sha256}</code>
                    </p>
                  ))}
                </div>
                <div className="pc-evidence__block">
                  <p className="pc-evidence__title">
                    <PcIcon name="layers" size={17} /> Visual structure
                  </p>
                  <dl className="pc-info pc-info--compact">
                    <div><dt>Structural similarity (SSIM)</dt><dd>{s.ssim.toFixed(4)} · {ssimExplanation(s.ssim)?.label}</dd></div>
                    <div><dt>Perceptual hash distance</dt><dd>{s.phash_distance} of 64 bits</dd></div>
                    <div><dt>Same scene likely</dt><dd>{s.same_scene_likely ? 'Yes' : 'No'}</dd></div>
                    <div><dt>Visual Change Intensity</dt><dd>{prep.meanDifferencePercent.toFixed(2)}%</dd></div>
                  </dl>
                  <p className="pc-small pc-muted">SSIM compares local structure (edges and texture) and is reported separately from pixel similarity.</p>
                </div>
                <div className="pc-evidence__block">
                  <p className="pc-evidence__title">
                    <PcIcon name="sparkle" size={17} /> AI Detection Insights
                  </p>
                  {serverData.images.map((image, i) => (
                    <div key={i} className="pc-evidence__ai">
                      <p className="pc-small">
                        <strong>{names[i]}:</strong> {image.ai_assessment?.label || 'Assessment unavailable'}
                      </p>
                      {image.ai_assessment && <VoteRow assessment={image.ai_assessment} compact />}
                    </div>
                  ))}
                  <p className="pc-small pc-muted">Open each image card for the individual detector results.</p>
                </div>
              </div>
            ) : (
              <p className="pc-placeholder">
                {busy
                  ? 'Analysis in progress. SHA-256 fingerprints, structural similarity, Content Credentials and the three AI detectors will appear here.'
                  : 'Run the authenticity analysis above to add SHA-256 fingerprints, structural similarity, Content Credentials and the three AI detectors.'}
              </p>
            )}
          </section>

          {/* ---------- 6. advanced ---------- */}
          <details className="pc-section pc-advanced">
            <summary>Advanced Forensic Details</summary>
            <dl className="pc-info pc-info--compact">
              <div><dt>Comparison resolution</dt><dd>{prep.width} × {prep.height} px</dd></div>
              <div><dt>Pixels compared</dt><dd>{stats.total.toLocaleString()}</dd></div>
              <div><dt>Changed pixels</dt><dd>{stats.changed.toLocaleString()}</dd></div>
              <div><dt>Threshold</dt><dd>{threshold} of 255 (RMS of RGB differences)</dd></div>
              <div><dt>Visual Change Intensity</dt><dd>{prep.meanDifferencePercent.toFixed(3)}% (mean RMS difference / 255)</dd></div>
              <div><dt>Resampled for comparison</dt><dd>{[prep.resizedA && 'Image A', prep.resizedB && 'Image B'].filter(Boolean).join(', ') || 'No'}</dd></div>
              <div><dt>Change concentration</dt><dd>{regions.changed ? `${((regions.topShare || 0) * 100).toFixed(0)}% of changes in ${((regions.areaShare || 0) * 100).toFixed(0)}% of the area` : 'No changes'}</dd></div>
              {s && (
                <>
                  <div><dt>SSIM resolution</dt><dd>{s.ssim_resolution.join(' × ')} px (grayscale){s.frameSwapped ? ', measured before the swap' : ''}</dd></div>
                  <div><dt>pHash A</dt><dd><code>{s.phash_a}</code></dd></div>
                  <div><dt>pHash B</dt><dd><code>{s.phash_b}</code></dd></div>
                  <div><dt>dHash similarity</dt><dd>{serverData.visual ? serverData.visual.dhash_similarity : '1 (identical files)'}</dd></div>
                </>
              )}
            </dl>
            {serverData && (
              <>
                <p className="pc-evidence__title">Image information differences</p>
                {serverData.metadata_differences?.length ? (
                  <div className="pc-tablewrap">
                    <table className="pc-table">
                      <thead>
                        <tr><th scope="col">Field</th><th scope="col">Image A</th><th scope="col">Image B</th></tr>
                      </thead>
                      <tbody>
                        {serverData.metadata_differences.map((d) => (
                          <tr key={d.field}>
                            <th scope="row">{d.field}</th>
                            <td>{String(d.a ?? 'not present')}</td>
                            <td>{String(d.b ?? 'not present')}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="pc-small pc-muted">No differences in the supported metadata fields.</p>
                )}
                <p className="pc-evidence__title">Limitations</p>
                <ul className="pc-list">
                  {(serverData.limitations || []).map((line) => <li key={line}>{line}</li>)}
                  <li>No automatic alignment is applied: cropped, rotated or shifted copies show differences across the whole image.</li>
                  <li>AI detector scores are each model&rsquo;s own output, not calibrated probabilities; detectors can disagree and can be wrong.</li>
                </ul>
              </>
            )}
          </details>

          <div className="pc-actions">
            <button type="button" className="pc-btn" onClick={downloadPdf} disabled={pdfState === 'busy'} aria-busy={pdfState === 'busy'}>
              <PcIcon name="report" size={17} />
              {pdfState === 'busy' ? 'Preparing PDF…' : 'Download PDF report'}
            </button>
            <button type="button" className="pc-btn pc-btn--quiet" onClick={downloadMap} disabled={!mapUrl}>
              <PcIcon name="download" size={17} />
              Download change map
            </button>
            {!serverData && <p className="pc-small pc-muted">Tip: run the authenticity analysis first for a complete report.</p>}
            {pdfState === 'error' && <p className="pc-msg pc-msg--error" role="alert">The PDF could not be created. Please try again.</p>}
          </div>
        </>
      )}

      <SingleImageAnalysis />
    </section>
  );
}
