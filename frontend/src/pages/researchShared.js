// Shared helpers for the on-demand Research Lab panels (explanations, region scans). Browser-only.
import { getJob } from '../api/research.js';

export const POLL_MS = 1500;
const MAX_WAIT_MS = 11 * 60 * 1000; // the server stops a job after 10 minutes
const MAX_MISSES = 4; // consecutive unreachable polls tolerated (about 6 s)

/** Loads a File as an <img> (data URL, so nothing has to be revoked while results are on screen). */
export function readImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The image could not be read.'));
    reader.onload = () => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('This image cannot be displayed in the browser.'));
      image.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Polls a job until it finishes. `isCurrent()` is checked after every poll: when the user has picked another image
 * meanwhile the result is dropped (returns null) instead of being shown against the wrong image.
 */
export async function pollJob(job, { onProgress, isCurrent }) {
  const until = Date.now() + MAX_WAIT_MS;
  let misses = 0;
  for (;;) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    if (!isCurrent()) return null;
    let status;
    try {
      status = await getJob(job);
      misses = 0;
    } catch (error) {
      // A dropped request or gateway error (mobile network, tunnel hiccup) must not abandon a job that is still running on the server.
      if (!/Could not reach|HTTP 50[234]/.test(error.message) || ++misses > MAX_MISSES) throw error;
      continue;
    }
    if (!isCurrent()) return null;
    if (status.status === 'done') return status.result;
    if (status.status === 'error') throw new Error(status.error);
    if (Date.now() > until) throw new Error('The analysis is taking too long; please try a smaller setting.');
    onProgress?.(status.progress);
  }
}

export const progressText = (p) => (p?.total ? `Computing… ${p.done}/${p.total} model runs` : 'Computing…');

/**
 * True when the server analysed the image in the orientation the browser shows. Both apply the EXIF orientation;
 * if they ever differ (an unusual browser) the overlay is not drawn rather than drawn misaligned.
 */
export function sameOrientation(img, size) {
  if (!size) return true;
  const a = img.naturalWidth / img.naturalHeight;
  const b = size[0] / size[1];
  return Math.abs(a - b) / b < 0.02;
}

/**
 * Draws `img` scaled to at most 640 px wide and a cell heatmap over `box` (fractions of the image; may extend past
 * it, e.g. UnivFD's zero-padded crop). `color(v)` returns [r, g, b, alpha 0..1] or null for an empty cell.
 */
export function drawHeat(canvas, img, heat, opacity, { color, smooth = false, outline = false, marks = [] } = {}) {
  if (!canvas || !img) return;
  const scale = Math.min(1, 640 / img.naturalWidth);
  canvas.width = Math.round(img.naturalWidth * scale);
  canvas.height = Math.round(img.naturalHeight * scale);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  if (!heat) return;
  const cells = document.createElement('canvas');
  cells.width = heat.cols;
  cells.height = heat.rows;
  const cctx = cells.getContext('2d');
  const data = cctx.createImageData(heat.cols, heat.rows);
  heat.values.forEach((row, r) => row.forEach((v, c) => {
    const rgba = v === null || v === undefined ? null : color(v);
    if (!rgba) return;
    const i = (r * heat.cols + c) * 4;
    [data.data[i], data.data[i + 1], data.data[i + 2]] = rgba;
    data.data[i + 3] = Math.round(Math.max(0, Math.min(1, rgba[3])) * 255);
  }));
  cctx.putImageData(data, 0, 0);
  const [l, t, rr, b] = heat.box || [0, 0, 1, 1];
  const rect = [l * canvas.width, t * canvas.height, (rr - l) * canvas.width, (b - t) * canvas.height];
  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.imageSmoothingEnabled = smooth;
  ctx.drawImage(cells, ...rect);
  ctx.restore();
  ctx.save();
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.strokeStyle = '#ffffff';
  if (outline) ctx.strokeRect(rect[0] + 1, rect[1] + 1, rect[2] - 2, rect[3] - 2);
  marks.forEach(([ml, mt, mr, mb]) => ctx.strokeRect(ml * canvas.width + 1, mt * canvas.height + 1, (mr - ml) * canvas.width - 2, (mb - mt) * canvas.height - 2));
  ctx.restore();
}

/** A jsPDF writer with automatic page breaks (text wraps at 500 pt; images never run off the page). */
export async function pdfWriter() {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const bottom = doc.internal.pageSize.getHeight() - 48;
  let y = 56;
  const ensure = (height) => { if (y + height > bottom) { doc.addPage(); y = 56; } };
  return {
    doc,
    text(t, size = 9, gap = 13) {
      doc.setFontSize(size);
      doc.splitTextToSize(String(t), 500).forEach((part) => { ensure(gap); doc.text(part, 48, y); y += gap; });
    },
    gap(h) { y += h; },
    /** Original and overlay side by side, each at most 240 x 300 pt (aspect kept). */
    imagePair(img, canvas) {
      const ratio = canvas.height / canvas.width;
      const w = Math.min(240, 300 / ratio);
      const h = w * ratio;
      ensure(h + 14);
      const original = document.createElement('canvas');
      original.width = canvas.width;
      original.height = canvas.height;
      original.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      doc.addImage(original.toDataURL('image/jpeg', 0.85), 'JPEG', 48, y, w, h);
      doc.addImage(canvas.toDataURL('image/jpeg', 0.85), 'JPEG', 48 + w + 12, y, w, h);
      y += h + 14;
    },
    /** One canvas at `width` pt (aspect kept), moved to a new page when it does not fit. */
    image(canvas, width = 500) {
      const h = width * (canvas.height / canvas.width);
      ensure(h + 10);
      doc.addImage(canvas.toDataURL('image/jpeg', 0.9), 'JPEG', 48, y, width, h);
      y += h + 10;
    },
    save(name) { doc.save(name); },
  };
}
