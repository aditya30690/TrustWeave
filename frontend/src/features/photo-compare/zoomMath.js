// Zoom/pan maths shared by ZoomStage and its users. A view is { scale, x, y } in stage pixels.

export const MIN_SCALE = 1;
export const MAX_SCALE = 8;
export const RESET_VIEW = { scale: 1, x: 0, y: 0 };

export function clampView(view, width, height) {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale));
  const minX = width - width * scale;
  const minY = height - height * scale;
  return {
    scale,
    x: Math.min(0, Math.max(minX, view.x)),
    y: Math.min(0, Math.max(minY, view.y)),
  };
}

// Zoom by `factor` keeping the point (px, py) of the stage fixed.
export function zoomAt(view, factor, px, py, width, height) {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, view.scale * factor));
  const k = scale / view.scale;
  return clampView({ scale, x: px - (px - view.x) * k, y: py - (py - view.y) * k }, width, height);
}
