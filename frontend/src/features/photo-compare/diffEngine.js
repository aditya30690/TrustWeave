// Smart Photo Comparison: browser-side visual difference engine (nothing is uploaded).
//
// Both images are drawn at Image A's proportions, longest side at most MAX_SIDE px (Image B is fitted to that
// frame). For every pixel the colour difference is the root-mean-square of the red, green and blue differences
// (0..255), exactly as before. A pixel counts as changed when that difference is above the sensitivity threshold
// (default 32 of 255, the previous fixed value). These numbers describe how different two pictures LOOK. They are
// not an authenticity score and never a "percent deepfake".

export const MAX_SIDE = 1024;
export const DEFAULT_THRESHOLD = 32;
export const THRESHOLD_MIN = 8;
export const THRESHOLD_MAX = 96;

export function sensitivityLabel(threshold) {
  if (threshold <= 16) return 'High';
  if (threshold <= 40) return 'Standard';
  return 'Low';
}

/* ---------- preparation (canvas, browser only) ---------- */

function drawNormalised(img, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser could not create a drawing surface for the comparison.');
  context.fillStyle = '#ffffff'; // transparent areas are compared as white
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(img, 0, 0, width, height);
  const data = context.getImageData(0, 0, width, height).data;
  canvas.width = 0; // release the canvas memory straight away
  canvas.height = 0;
  return data;
}

export function frameSize(width, height) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// Returns the per-pixel difference field plus Image A's pixels (kept for the overlay views).
export function prepareComparison(imgA, imgB) {
  const { width, height } = frameSize(imgA.naturalWidth, imgA.naturalHeight);
  const dataA = drawNormalised(imgA, width, height);
  const dataB = drawNormalised(imgB, width, height);
  const field = differenceField(dataA, dataB);
  const aspectA = imgA.naturalWidth / imgA.naturalHeight;
  const aspectB = imgB.naturalWidth / imgB.naturalHeight;
  return {
    width,
    height,
    dataA,
    ...field,
    aspectMismatch: Math.abs(aspectA - aspectB) / Math.max(aspectA, aspectB) > 0.01,
    resizedA: width !== imgA.naturalWidth || height !== imgA.naturalHeight,
    resizedB: width !== imgB.naturalWidth || height !== imgB.naturalHeight,
  };
}

/* ---------- pure functions (testable without a browser) ---------- */

// diff: Uint8Array, one value per pixel = round(sqrt((dR^2 + dG^2 + dB^2) / 3)).
export function differenceField(dataA, dataB) {
  if (dataA.length !== dataB.length) throw new Error('Images must have the same size.');
  const total = dataA.length / 4;
  const diff = new Uint8Array(total);
  let sum = 0;
  for (let p = 0, i = 0; p < total; p += 1, i += 4) {
    const dr = dataA[i] - dataB[i];
    const dg = dataA[i + 1] - dataB[i + 1];
    const db = dataA[i + 2] - dataB[i + 2];
    const value = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
    sum += value;
    diff[p] = Math.round(value);
  }
  return { diff, total, meanDifferencePercent: total ? (sum / total / 255) * 100 : 0 };
}

export function changeStats(diff, threshold) {
  let changed = 0;
  for (let p = 0; p < diff.length; p += 1) if (diff[p] > threshold) changed += 1;
  const total = diff.length;
  return {
    total,
    changed,
    changedPercent: total ? (changed / total) * 100 : 0,
    similarityPercent: total ? ((total - changed) / total) * 100 : 100,
  };
}

const ZONES_Y = ['top', 'middle', 'bottom'];
const ZONES_X = ['left', 'centre', 'right'];

function zoneName(cx, cy) {
  const y = ZONES_Y[Math.min(2, Math.floor(cy * 3))];
  const x = ZONES_X[Math.min(2, Math.floor(cx * 3))];
  if (y === 'middle' && x === 'centre') return 'centre';
  return `${y} ${x}`;
}

// Splits the frame into GRID x GRID cells and reports where changed pixels are concentrated. Regions are only
// reported when the changes are genuinely localised (a few cells hold most of them); widespread differences, such
// as a colour shift or recompression everywhere, produce no regions.
export const GRID = 8;

export function findRegions(diff, width, height, threshold) {
  const cells = [];
  const cw = width / GRID;
  const ch = height / GRID;
  const counts = new Uint32Array(GRID * GRID);
  const sizes = new Uint32Array(GRID * GRID);
  let changed = 0;
  for (let y = 0; y < height; y += 1) {
    const gy = Math.min(GRID - 1, Math.floor(y / ch));
    for (let x = 0; x < width; x += 1) {
      const gx = Math.min(GRID - 1, Math.floor(x / cw));
      const cell = gy * GRID + gx;
      sizes[cell] += 1;
      if (diff[y * width + x] > threshold) {
        counts[cell] += 1;
        changed += 1;
      }
    }
  }
  if (changed === 0) return { regions: [], concentrated: false, topShare: 0, areaShare: 0, changed };

  for (let i = 0; i < counts.length; i += 1) {
    if (!counts[i]) continue;
    const gx = i % GRID;
    const gy = Math.floor(i / GRID);
    cells.push({
      gx,
      gy,
      fraction: counts[i] / sizes[i], // how much of this cell changed
      share: counts[i] / changed, // how much of all change is in this cell
    });
  }
  cells.sort((a, b) => b.share - a.share);

  // Smallest set of cells holding 70% of the changed pixels.
  let acc = 0;
  let needed = 0;
  for (const cell of cells) {
    acc += cell.share;
    needed += 1;
    if (acc >= 0.7) break;
  }
  const areaShare = needed / (GRID * GRID);
  const concentrated = areaShare <= 0.25 && changed / diff.length < 0.6;

  // Adjacent selected cells are merged into one box per changed area (4-neighbour connectivity).
  const selected = new Map(cells.slice(0, needed).filter((c) => c.fraction >= 0.03).map((c) => [c.gy * GRID + c.gx, c]));
  const groups = [];
  const seen = new Set();
  for (const [key] of selected) {
    if (seen.has(key)) continue;
    const stack = [key];
    const members = [];
    seen.add(key);
    while (stack.length) {
      const k = stack.pop();
      const c = selected.get(k);
      members.push(c);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = c.gx + dx;
        const ny = c.gy + dy;
        const nk = ny * GRID + nx;
        if (nx >= 0 && ny >= 0 && nx < GRID && ny < GRID && selected.has(nk) && !seen.has(nk)) {
          seen.add(nk);
          stack.push(nk);
        }
      }
    }
    const x0 = Math.min(...members.map((m) => m.gx));
    const x1 = Math.max(...members.map((m) => m.gx)) + 1;
    const y0 = Math.min(...members.map((m) => m.gy));
    const y1 = Math.max(...members.map((m) => m.gy)) + 1;
    const share = members.reduce((sum, m) => sum + m.share, 0);
    groups.push({ x0, x1, y0, y1, share, fraction: Math.max(...members.map((m) => m.fraction)) });
  }
  groups.sort((a, b) => b.share - a.share);

  const regions = concentrated
    ? groups.slice(0, 4).map((g, index) => ({
        id: index + 1,
        x: g.x0 / GRID,
        y: g.y0 / GRID,
        w: (g.x1 - g.x0) / GRID,
        h: (g.y1 - g.y0) / GRID,
        share: g.share,
        fraction: g.fraction,
        label: zoneName((g.x0 + g.x1) / 2 / GRID, (g.y0 + g.y1) / 2 / GRID),
      }))
    : [];
  return { regions, concentrated, topShare: acc, areaShare, changed };
}

/* ---------- visualisations ---------- */

export const MAP_MODES = [
  { key: 'highlight', label: 'Highlighted changes' },
  { key: 'heatmap', label: 'Difference heatmap' },
  { key: 'overlay', label: 'Change overlay' },
  { key: 'mask', label: 'High-contrast mask' },
];

export const CHANGE_RGB = [255, 92, 56]; // warm red-orange, visible on dark and light photos

// Heatmap ramp (difference 0..128+): near-black blue -> blue -> teal -> yellow -> red.
const RAMP = [
  [0, [12, 16, 32]],
  [0.15, [24, 62, 140]],
  [0.35, [20, 160, 170]],
  [0.6, [240, 210, 60]],
  [1, [235, 60, 40]],
];
export const HEAT_RANGE = 128;

export function heatColour(value) {
  const t = Math.min(1, value / HEAT_RANGE);
  for (let i = 1; i < RAMP.length; i += 1) {
    const [t1, c1] = RAMP[i];
    const [t0, c0] = RAMP[i - 1];
    if (t <= t1) {
      const k = (t - t0) / (t1 - t0);
      return [0, 1, 2].map((c) => Math.round(c0[c] + (c1[c] - c0[c]) * k));
    }
  }
  return RAMP[RAMP.length - 1][1];
}

const HEAT_LUT = Array.from({ length: 256 }, (_, v) => heatColour(v));

export function paintMap(mode, { diff, dataA, width, height }, threshold) {
  const out = new Uint8ClampedArray(width * height * 4);
  const [hr, hg, hb] = CHANGE_RGB;
  for (let p = 0, i = 0; p < diff.length; p += 1, i += 4) {
    const d = diff[p];
    const changed = d > threshold;
    const grey = 0.299 * dataA[i] + 0.587 * dataA[i + 1] + 0.114 * dataA[i + 2];
    if (mode === 'heatmap') {
      const c = HEAT_LUT[d];
      out[i] = c[0];
      out[i + 1] = c[1];
      out[i + 2] = c[2];
    } else if (mode === 'mask') {
      const v = changed ? 255 : 0;
      out[i] = v;
      out[i + 1] = v;
      out[i + 2] = v;
    } else if (mode === 'overlay') {
      const a = changed ? Math.min(0.85, 0.45 + (d - threshold) / 200) : 0;
      out[i] = dataA[i] * (1 - a) + hr * a;
      out[i + 1] = dataA[i + 1] * (1 - a) + hg * a;
      out[i + 2] = dataA[i + 2] * (1 - a) + hb * a;
    } else {
      // highlight: unchanged pixels as a dimmed grey copy of Image A for context
      if (changed) {
        out[i] = hr;
        out[i + 1] = hg;
        out[i + 2] = hb;
      } else {
        const dim = grey * 0.42 + 22;
        out[i] = dim;
        out[i + 1] = dim;
        out[i + 2] = dim;
      }
    }
    out[i + 3] = 255;
  }
  return out;
}

// Never rounds up to 100% while at least one pixel differs.
export function formatPercent(value, anyDifference, digits = 2) {
  const factor = 10 ** digits;
  const floored = Math.floor(value * factor) / factor;
  if (anyDifference && floored >= 100) return `${(100 - 1 / factor).toFixed(digits)}%`;
  return `${floored.toFixed(digits)}%`;
}
