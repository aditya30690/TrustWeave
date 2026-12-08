// TrustWeave brand mark for PDF reports, drawn as vector paths (no image, no extra request). Same geometry as
// components/BrandMark.jsx (64 x 64 units), compact variant (no nodes) because it is printed small.

const SHIELD = [
  ['M', 32, 4],
  ['L', 53, 11.5],
  ['L', 53, 29],
  ['C', 53, 43.5, 44, 53.5, 32, 60],
  ['C', 20, 53.5, 11, 43.5, 11, 29],
  ['L', 11, 11.5],
];
const WEAVE = [
  [[20.5, 21], [43.5, 21]],
  [[32, 21], [32, 31]],
  [[21, 26], [26.2, 42.5], [32, 31], [37.8, 42.5], [43, 26]],
];

/** PDF content-stream operators drawing the mark with its top-left corner at (x, top) in PDF points (y up). */
export function brandMarkOps(x, top, size) {
  const s = size / 64;
  const ops = ['q', `${s.toFixed(4)} 0 0 ${(-s).toFixed(4)} ${x.toFixed(2)} ${top.toFixed(2)} cm`];
  ops.push('0.063 0.141 0.227 rg', '0.176 0.831 0.749 RG', '3 w', '1 j');
  ops.push(
    SHIELD.map(([op, ...v]) => `${v.join(' ')} ${op === 'M' ? 'm' : op === 'L' ? 'l' : 'c'}`).join(' ') + ' h B',
  );
  ops.push('0.494 0.910 0.961 RG', '4 w', '1 J');
  for (const line of WEAVE) {
    ops.push(line.map(([px, py], i) => `${px} ${py} ${i === 0 ? 'm' : 'l'}`).join(' ') + ' S');
  }
  ops.push('Q');
  return ops.join('\n');
}

/** Same mark for jsPDF documents (units of the document, y down). */
export function drawBrandMarkJsPdf(pdf, x, y, size) {
  const s = size / 64;
  const at = (px, py) => [x + px * s, y + py * s];
  const segments = [];
  let [cx, cy] = at(32, 4);
  const start = [cx, cy];
  for (const [op, ...v] of SHIELD.slice(1)) {
    if (op === 'L') {
      const [nx, ny] = at(v[0], v[1]);
      segments.push([nx - cx, ny - cy]);
      [cx, cy] = [nx, ny];
    } else {
      const [ax, ay] = at(v[0], v[1]);
      const [bx, by] = at(v[2], v[3]);
      const [nx, ny] = at(v[4], v[5]);
      segments.push([ax - cx, ay - cy, bx - cx, by - cy, nx - cx, ny - cy]);
      [cx, cy] = [nx, ny];
    }
  }
  pdf.setFillColor(16, 36, 58);
  pdf.setDrawColor(45, 212, 191);
  pdf.setLineWidth(3 * s);
  pdf.lines(segments, start[0], start[1], [1, 1], 'FD', true);
  pdf.setDrawColor(126, 232, 245);
  pdf.setLineWidth(4 * s);
  if (typeof pdf.setLineCap === 'function') pdf.setLineCap('round');
  for (const line of WEAVE) {
    for (let i = 1; i < line.length; i += 1) {
      const [x1, y1] = at(...line[i - 1]);
      const [x2, y2] = at(...line[i]);
      pdf.line(x1, y1, x2, y2);
    }
  }
  if (typeof pdf.setLineCap === 'function') pdf.setLineCap('butt');
  pdf.setDrawColor(0, 0, 0);
  pdf.setLineWidth(0.2);
}
