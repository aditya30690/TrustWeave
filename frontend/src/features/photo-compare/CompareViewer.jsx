import { useCallback, useEffect, useId, useRef, useState } from 'react';
import ZoomStage from './ZoomStage.jsx';
import { RESET_VIEW, clampView, zoomAt } from './zoomMath.js';
import PcIcon from './PcIcon.jsx';

// "Interactive Before & After": one synchronised zoom/pan view in several modes. Image B is always fitted to
// Image A's frame, exactly as in the pixel comparison, so what you see lines up with the change map.

const VIEW_MODES = [
  { key: 'slider', label: 'Before & after' },
  { key: 'opacity', label: 'Opacity' },
  { key: 'a', label: 'Image A' },
  { key: 'b', label: 'Image B' },
  { key: 'side', label: 'Side by side' },
  { key: 'changes', label: 'Changes' },
];

function useFullscreen(ref) {
  const [active, setActive] = useState(false);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const onChange = () => setActive(document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, [ref]);

  useEffect(() => {
    if (!fallback) return undefined;
    const onKey = (event) => event.key === 'Escape' && setFallback(false);
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [fallback]);

  const toggle = useCallback(async () => {
    const el = ref.current;
    if (!el) return;
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {});
    if (fallback) return setFallback(false);
    if (el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        /* not allowed here (for example iPhone Safari): use the in-page version */
      }
    }
    setFallback(true);
  }, [ref, fallback]);

  return { on: active || fallback, fallback, toggle };
}

function RegionBoxes({ regions, onPick }) {
  return regions.map((r) => (
    <button
      key={r.id}
      type="button"
      data-stage-control
      className="pc-region"
      style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }}
      onClick={() => onPick(r)}
      aria-label={`Zoom into change area ${r.id}, ${r.label}`}
    >
      <span>{r.id}</span>
    </button>
  ));
}

export default function CompareViewer({ urlA, urlB, mapUrl, aspect, regions, view, onView, focusRequest }) {
  const [mode, setMode] = useState('slider');
  const [split, setSplit] = useState(0.5);
  const [opacity, setOpacity] = useState(50);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const rootRef = useRef(null);
  const handleDrag = useRef(false);
  const fs = useFullscreen(rootRef);
  const splitId = useId();
  const opacityId = useId();

  const zoomBy = (factor) => onView(zoomAt(view, factor, stageSize.width / 2, stageSize.height / 2, stageSize.width, stageSize.height));

  const pickRegion = useCallback(
    (r) => {
      const { width, height } = stageSize;
      if (!width) return;
      const scale = Math.min(4, 1 / Math.max(r.w, r.h) / 1.6);
      const cx = (r.x + r.w / 2) * width;
      const cy = (r.y + r.h / 2) * height;
      onView(clampView({ scale, x: width / 2 - cx * scale, y: height / 2 - cy * scale }, width, height));
    },
    [stageSize, onView],
  );

  // A region picked in the change-map section opens the Changes mode zoomed onto it.
  useEffect(() => {
    if (!focusRequest) return;
    setMode('changes'); // eslint-disable-line react-hooks/set-state-in-effect -- reacting to an explicit user pick
    pickRegion(focusRequest.region);
    rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focusRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stage x of the divider -> clip position inside the zoomed layer.
  const clipPercent = stageSize.width
    ? Math.min(100, Math.max(0, (((split * stageSize.width - view.x) / view.scale) / stageSize.width) * 100))
    : split * 100;

  const dragTo = (event) => {
    const rect = rootRef.current.querySelector('.pc-stage').getBoundingClientRect();
    setSplit(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)));
  };

  const single = (url, alt, extra) => (
    <ZoomStage aspect={aspect} view={view} onView={onView} onSize={setStageSize} label={alt}>
      <img className="pc-layer" src={url} alt={alt} draggable={false} />
      {extra}
    </ZoomStage>
  );

  let stage;
  if (mode === 'side') {
    stage = (
      <div className="pc-side">
        <figure>
          <ZoomStage aspect={aspect} view={view} onView={onView} onSize={setStageSize} label="Image A, zoomable">
            <img className="pc-layer" src={urlA} alt="Image A" draggable={false} />
          </ZoomStage>
          <figcaption>Image A</figcaption>
        </figure>
        <figure>
          <ZoomStage aspect={aspect} view={view} onView={onView} label="Image B, zoomable">
            <img className="pc-layer pc-layer--fit" src={urlB} alt="Image B" draggable={false} />
          </ZoomStage>
          <figcaption>Image B</figcaption>
        </figure>
      </div>
    );
  } else if (mode === 'a') {
    stage = single(urlA, 'Image A');
  } else if (mode === 'b') {
    stage = single(urlB, 'Image B, fitted to Image A’s frame');
  } else if (mode === 'changes') {
    stage = single(
      mapUrl || urlA,
      'Highlighted image changes',
      regions.length > 0 && <RegionBoxes regions={regions} onPick={pickRegion} />,
    );
  } else {
    stage = (
      <ZoomStage
        aspect={aspect}
        view={view}
        onView={onView}
        onSize={setStageSize}
        label={mode === 'slider' ? 'Before and after comparison' : 'Opacity comparison'}
        overlay={
          mode === 'slider'
            ? () => (
                <div
                  className="pc-divider"
                  style={{ left: `${split * 100}%` }}
                  data-stage-control
                  onPointerDown={(event) => {
                    handleDrag.current = true;
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                  }}
                  onPointerMove={(event) => handleDrag.current && dragTo(event)}
                  onPointerUp={() => {
                    handleDrag.current = false;
                  }}
                  onPointerCancel={() => {
                    handleDrag.current = false;
                  }}
                  aria-hidden="true"
                >
                  <span className="pc-divider__handle">
                    <PcIcon name="swap" size={16} />
                  </span>
                </div>
              )
            : undefined
        }
      >
        <img className="pc-layer" src={urlA} alt="Image A (before)" draggable={false} />
        <img
          className="pc-layer pc-layer--fit"
          src={urlB}
          alt="Image B (after)"
          draggable={false}
          style={
            mode === 'slider' ? { clipPath: `inset(0 0 0 ${clipPercent}%)` } : { opacity: opacity / 100 }
          }
        />
        {mode === 'slider' && (
          <>
            <span className="pc-tag pc-tag--a">A</span>
            <span className="pc-tag pc-tag--b">B</span>
          </>
        )}
      </ZoomStage>
    );
  }

  return (
    <div ref={rootRef} className={`pc-viewer${fs.on ? ' is-fullscreen' : ''}${fs.fallback ? ' is-pseudo-fullscreen' : ''}`}>
      <div className="pc-toolbar">
        <div className="pc-seg" role="group" aria-label="View mode">
          {VIEW_MODES.map((m) => (
            <button key={m.key} type="button" className="pc-seg__btn" aria-pressed={mode === m.key} onClick={() => setMode(m.key)}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="pc-toolbar__tools">
          <button type="button" className="pc-icon-btn" onClick={() => zoomBy(1.5)} aria-label="Zoom in" title="Zoom in">
            <PcIcon name="zoomIn" />
          </button>
          <button type="button" className="pc-icon-btn" onClick={() => zoomBy(1 / 1.5)} aria-label="Zoom out" title="Zoom out" disabled={view.scale <= 1}>
            <PcIcon name="zoomOut" />
          </button>
          <button type="button" className="pc-icon-btn" onClick={() => onView(RESET_VIEW)} aria-label="Reset view" title="Reset view">
            <PcIcon name="reset" />
          </button>
          <span className="pc-zoom" aria-live="polite">{Math.round(view.scale * 100)}%</span>
          <button type="button" className="pc-icon-btn" onClick={fs.toggle} aria-label={fs.on ? 'Exit full screen' : 'Full screen'} title={fs.on ? 'Exit full screen' : 'Full screen'}>
            <PcIcon name={fs.on ? 'collapse' : 'expand'} />
          </button>
        </div>
      </div>

      {stage}

      {mode === 'slider' && (
        <div className="pc-range">
          <label htmlFor={splitId}>Divider</label>
          <input id={splitId} type="range" min="0" max="100" value={Math.round(split * 100)} onChange={(e) => setSplit(Number(e.target.value) / 100)} aria-valuetext={`${Math.round(split * 100)}% Image A`} />
          <output htmlFor={splitId}>{Math.round(split * 100)}%</output>
        </div>
      )}
      {mode === 'opacity' && (
        <div className="pc-range">
          <label htmlFor={opacityId}>Image B opacity</label>
          <input id={opacityId} type="range" min="0" max="100" value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} aria-valuetext={`${opacity} percent`} />
          <output htmlFor={opacityId}>{opacity}%</output>
        </div>
      )}
      <p className="pc-hint">
        Pinch, double-tap or Ctrl + scroll to zoom; drag to pan. Zoom and position are shared by every mode.
        {mode === 'slider' && ' Drag the divider to reveal more of either image.'}
      </p>
    </div>
  );
}
