// Professional PDF comparison report, generated in the browser (jsPDF is loaded only when a report is requested).
// It contains only results that were actually computed; the images are embedded as small JPEG previews.
import { drawBrandMarkJsPdf } from '../../utils/brandMarkPdf.js';
import { formatBytes } from '../../utils/formatters.js';
import {
  AGREEMENT_LABEL,
  DETECTOR_NAMES,
  detectorVotes,
  overallFindings,
  overallHeadline,
  predictionLabel,
  similarityBand,
  ssimExplanation,
  votesSentence,
} from './findings.js';

const INK = [19, 32, 50];
const MUTED = [80, 96, 122];
const LINE = [214, 222, 232];
const TONE = { ok: [11, 122, 98], risk: [180, 40, 40], warn: [160, 100, 0], info: [20, 90, 140], muted: [80, 96, 122] };

// Draws an image (URL) into a JPEG data URL no larger than maxSide px.
async function previewJpeg(url, maxSide = 900) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const data = canvas.toDataURL('image/jpeg', 0.85);
  const ratio = canvas.width / canvas.height;
  canvas.width = 0;
  canvas.height = 0;
  return { data, ratio };
}

// The built-in PDF fonts only cover Latin-1, so typographic punctuation is written in plain form.
const clean = (text) => String(text).replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...');

export async function buildComparisonPdf({ photos, local, server, findings, threshold, mapUrl, mapModeLabel }) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
  const W = pdf.internal.pageSize.getWidth();
  const H = pdf.internal.pageSize.getHeight();
  const M = 16;
  let y = M;

  const ensure = (needed) => {
    if (y + needed > H - M) {
      pdf.addPage();
      y = M;
    }
  };
  const heading = (text) => {
    ensure(14);
    y += 4;
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(12);
    pdf.setTextColor(...INK);
    pdf.text(text, M, y);
    y += 2;
    pdf.setDrawColor(...LINE);
    pdf.line(M, y, W - M, y);
    y += 5;
  };
  const para = (text, { size = 9.5, color = MUTED, bold = false, indent = 0 } = {}) => {
    pdf.setFont('helvetica', bold ? 'bold' : 'normal');
    pdf.setFontSize(size);
    pdf.setTextColor(...color);
    const lines = pdf.splitTextToSize(clean(text), W - 2 * M - indent);
    lines.forEach((line) => {
      ensure(size * 0.5);
      pdf.text(line, M + indent, y);
      y += size * 0.45;
    });
    y += 1.2;
  };
  const row = (label, value) => {
    ensure(6);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(9);
    pdf.setTextColor(...MUTED);
    pdf.text(clean(label), M, y);
    pdf.setTextColor(...INK);
    const lines = pdf.splitTextToSize(clean(value), W - 2 * M - 58);
    pdf.text(lines, M + 58, y);
    y += Math.max(5, lines.length * 4.2);
  };

  // ---- header
  drawBrandMarkJsPdf(pdf, M, y - 2, 12);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(16);
  pdf.setTextColor(...INK);
  pdf.text('TrustWeave', M + 16, y + 4);
  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(10);
  pdf.setTextColor(...MUTED);
  pdf.text('Smart Photo Comparison report', M + 16, y + 9);
  pdf.text(new Date().toLocaleString(), W - M, y + 4, { align: 'right' });
  y += 18;

  para(
    'This report summarises an automated comparison. AI detector outputs are model predictions, not proof. Visual similarity measures how alike two pictures look and is not a probability of authenticity or manipulation.',
    { size: 8.5 },
  );

  // ---- images
  heading('Images');
  const thumbs = await Promise.all(photos.map((p) => previewJpeg(p.url, 700)));
  const boxW = (W - 2 * M - 8) / 2;
  const boxH = 55;
  ensure(boxH + 22);
  thumbs.forEach((t, i) => {
    const x = M + i * (boxW + 8);
    let w = boxW;
    let h = boxW / t.ratio;
    if (h > boxH) {
      h = boxH;
      w = boxH * t.ratio;
    }
    pdf.setDrawColor(...LINE);
    pdf.rect(x, y, boxW, boxH);
    pdf.addImage(t.data, 'JPEG', x + (boxW - w) / 2, y + (boxH - h) / 2, w, h);
    pdf.setFontSize(9);
    pdf.setFont('helvetica', 'bold');
    pdf.setTextColor(...INK);
    pdf.text(`Image ${i === 0 ? 'A' : 'B'}`, x, y + boxH + 5);
    pdf.setFont('helvetica', 'normal');
    pdf.setTextColor(...MUTED);
    const p = photos[i];
    const info = pdf.splitTextToSize(`${p.file.name} · ${p.width}×${p.height} px · ${formatBytes(p.file.size)}`, boxW);
    pdf.text(info.slice(0, 2), x, y + boxH + 9.5);
  });
  y += boxH + 20;

  // ---- summary
  heading('Summary');
  const names = ['Image A', 'Image B'];
  const headline = overallHeadline({ local, server, names });
  para(headline.title, { bold: true, size: 11.5, color: TONE[headline.tone] || INK });
  para(headline.text, { size: 9 });
  if (server) {
    server.images.forEach((image, i) => {
      const a = image.ai_assessment;
      if (!a) return;
      const tone = { likely_authentic: 'ok', likely_ai_generated: 'risk', possible_ai_modification: 'risk', mixed_signals: 'warn' }[a.verdict] || 'muted';
      para(`Image ${i === 0 ? 'A' : 'B'}: ${a.label}`, { bold: true, size: 10.5, color: TONE[tone] });
      para(`Detector votes: ${votesSentence(detectorVotes(a))}`, { indent: 4, color: INK });
      para(`${a.reason} (${AGREEMENT_LABEL[a.agreement] || a.agreement})`, { indent: 4 });
    });
  } else {
    para('The server authenticity analysis (AI detectors, structural similarity, SHA-256) was not run for this report.');
  }
  if (local) {
    row('Pixel similarity', `${local.stats.similarityPercent.toFixed(2)}% of pixels within the threshold (${similarityBand(local.stats.similarityPercent).label.toLowerCase()})`);
    row('Changed pixels', `${local.stats.changedPercent.toFixed(2)}% (threshold ${threshold} of 255)`);
    row('Visual change intensity', `${local.meanDifferencePercent.toFixed(2)}% (mean RGB difference)`);
  }
  if (server?.structure) {
    const ex = ssimExplanation(server.structure.ssim);
    row('Structural similarity (SSIM)', `${server.structure.ssim.toFixed(4)}${ex ? ` (${ex.label.toLowerCase()}): ${ex.text}` : ''}`);
    row('Perceptual hash distance', `${server.structure.phash_distance} of 64 bits`);
  }
  row('Digital fingerprint (SHA-256)', server ? (server.exact_match ? 'Match: identical files' : 'Mismatch: different files') : local?.identical ? 'Match: identical bytes' : 'Different files');

  // ---- overall findings
  if (local) {
    heading('Overall findings');
    overallFindings({ local, server, names }).forEach((item) => {
      para(`${item.topic}: ${item.title}`, { bold: true, size: 9.5, color: TONE[item.tone] || INK });
      para(item.text, { indent: 4, size: 9 });
    });
  }

  // ---- findings
  heading('What we found');
  findings.forEach((f) => {
    para(f.title, { bold: true, size: 9.5, color: TONE[f.tone] || INK });
    para(f.text, { indent: 4, size: 9 });
  });

  // ---- change map
  if (mapUrl) {
    heading(`Highlighted image changes (${mapModeLabel})`);
    const map = await previewJpeg(mapUrl, 1000);
    const w = W - 2 * M;
    let h = w / map.ratio;
    let ww = w;
    if (h > 110) {
      h = 110;
      ww = h * map.ratio;
    }
    ensure(h + 8);
    pdf.addImage(map.data, 'JPEG', M + (w - ww) / 2, y, ww, h);
    y += h + 4;
    if (local?.regions.concentrated && local.regions.regions.length) {
      para(`Areas with the most change: ${local.regions.regions.map((r) => `${r.id}. ${r.label} (${(r.share * 100).toFixed(0)}% of changed pixels)`).join('; ')}.`, { size: 8.5 });
    }
    para('Lighting, resizing, compression, cropping and camera movement also create differences.', { size: 8.5 });
  }

  // ---- detectors and fingerprints
  if (server) {
    heading('AI detection insights');
    server.images.forEach((image, i) => {
      const a = image.ai_assessment;
      if (!a) return;
      para(`Image ${i === 0 ? 'A' : 'B'}`, { bold: true, color: INK });
      Object.entries(a.detectors).forEach(([key, d]) => {
        row(`  ${DETECTOR_NAMES[key] || d.model}`, `${predictionLabel(d.prediction)}${Number.isFinite(d.ai_score) ? ` · AI score ${d.ai_score.toFixed(3)} (model output)` : ''}`);
      });
    });
    heading('Digital fingerprint verification');
    server.images.forEach((image, i) => row(`Image ${i === 0 ? 'A' : 'B'} SHA-256`, image.sha256));
    const diffs = server.metadata_differences || [];
    if (diffs.length) {
      heading('Image information differences');
      diffs.slice(0, 25).forEach((d) => row(d.field, `A: ${d.a ?? 'not present'} · B: ${d.b ?? 'not present'}`));
    }
    heading('Limitations');
    [...(server.limitations || []), 'Model scores are not calibrated probabilities. Detectors can disagree and can be wrong.'].forEach((line) =>
      para(`• ${line}`, { size: 8.5 }),
    );
  }

  const pages = pdf.getNumberOfPages();
  for (let i = 1; i <= pages; i += 1) {
    pdf.setPage(i);
    pdf.setFontSize(8);
    pdf.setTextColor(...MUTED);
    pdf.text(`TrustWeave · Smart Photo Comparison · page ${i} of ${pages}`, W / 2, H - 8, { align: 'center' });
  }
  return pdf;
}
