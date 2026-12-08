import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clampView, zoomAt } from './zoomMath.js';

// A frame with Image A's proportions whose content can be zoomed and panned (wheel, drag, pinch, double-click /
// double-tap). The view { scale, x, y } is owned by the parent so several stages can stay synchronised.

export default function ZoomStage({ aspect, view, onView, label, className = '', children, overlay, onSize }) {
  const ref = useRef(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const lastTap = useRef(0);
  const viewRef = useRef(view);
  const sizeRef = useRef(size);
  useLayoutEffect(() => {
    viewRef.current = view;
    sizeRef.current = size;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const next = { width: rect.width, height: rect.height };
      setSize(next);
      onSize?.(next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [onSize]);

  // Wheel zoom needs a non-passive listener so the page does not scroll at the same time.
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      // Plain scrolling keeps scrolling the page until the view is zoomed; Ctrl/Cmd + wheel and trackpad pinch zoom.
      if (!event.ctrlKey && !event.metaKey && viewRef.current.scale <= 1.001) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * 0.0022);
      onView(zoomAt(viewRef.current, factor, event.clientX - rect.left, event.clientY - rect.top, rect.width, rect.height));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onView]);

  const local = (event) => {
    const rect = ref.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const onPointerDown = useCallback((event) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.target.closest('[data-stage-control]')) return; // slider handle, region buttons
    ref.current.setPointerCapture?.(event.pointerId);
    pointers.current.set(event.pointerId, local(event));
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const [a, b] = pts;
      gesture.current = { type: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, view: viewRef.current };
    } else if (pts.length === 1) {
      const now = Date.now();
      if (now - lastTap.current < 300) {
        const { width, height } = sizeRef.current;
        const target = viewRef.current.scale > 1.01 ? 1 / viewRef.current.scale : 2.5;
        onView(zoomAt(viewRef.current, target, pts[0].x, pts[0].y, width, height));
        lastTap.current = 0;
        gesture.current = null;
        return;
      }
      lastTap.current = now;
      gesture.current = { type: 'pan', start: pts[0], view: viewRef.current };
    }
  }, [onView]);

  const onPointerMove = useCallback((event) => {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, local(event));
    const g = gesture.current;
    const { width, height } = sizeRef.current;
    if (!g) return;
    const pts = [...pointers.current.values()];
    if (g.type === 'pinch' && pts.length >= 2) {
      const [a, b] = pts;
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      onView(zoomAt(g.view, dist / g.dist, mid.x, mid.y, width, height));
    } else if (g.type === 'pan' && g.view.scale > 1) {
      const p = pts[0];
      onView(clampView({ ...g.view, x: g.view.x + p.x - g.start.x, y: g.view.y + p.y - g.start.y }, width, height));
    }
  }, [onView]);

  const onPointerUp = useCallback((event) => {
    pointers.current.delete(event.pointerId);
    const pts = [...pointers.current.values()];
    gesture.current = pts.length === 1 ? { type: 'pan', start: pts[0], view: viewRef.current } : null;
  }, []);

  const zoomed = view.scale > 1.001;
  return (
    <div
      ref={ref}
      className={`pc-stage${zoomed ? ' is-zoomed' : ''} ${className}`.trim()}
      style={{ '--ar': aspect }}
      role="group"
      aria-label={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <div className="pc-stage__layer" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
        {typeof children === 'function' ? children(size) : children}
      </div>
      {overlay ? overlay(size) : null}
    </div>
  );
}
