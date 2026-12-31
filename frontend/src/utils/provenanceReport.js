// Builds the "Provenance Report" PDF in the browser, with no library.
//
// A PDF is a plain text file with a fixed structure, and a simple text report only needs a few parts: one font per
// style (the standard Helvetica and Courier fonts every PDF reader already has), one content stream per page and an
// index of where each part starts. This file writes exactly that and nothing else.
//
// The report contains only what it is given. Nothing is looked up, scored or estimated here.

import { brandMarkOps } from './brandMarkPdf.js';

const PAGE_WIDTH = 595; // A4, in points
const PAGE_HEIGHT = 842;
const MARGIN = 50;
const TEXT_WIDTH = PAGE_WIDTH - MARGIN * 2;

// Font resource names used in the page content.
const FONTS = { text: 'F1', bold: 'F2', mono: 'F3' };
const WIDTH_FACTOR = { text: 0.52, bold: 0.56, mono: 0.6 }; // average character width as a share of the font size

// Standard PDF fonts only cover Latin-1. Other characters are shown as "?" rather than silently dropped.
function pdfText(value) {
  let out = '';
  for (const char of String(value ?? '')) {
    const code = char.codePointAt(0);
    if (char === '\\' || char === '(' || char === ')') out += `\\${char}`;
    else if (code >= 32 && code <= 126) out += char;
    else if (code >= 160 && code <= 255) out += `\\${code.toString(8).padStart(3, '0')}`;
    else out += '?';
  }
  return out;
}

// Splits text into lines that fit the page width. Words longer than a line (hashes, long names) are cut.
function wrap(text, style, size, indent = 0) {
  const maxChars = Math.max(8, Math.floor((TEXT_WIDTH - indent) / (size * WIDTH_FACTOR[style])));
  const lines = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    let line = '';
    for (let word of paragraph.split(' ')) {
      while (word.length > maxChars) {
        if (line) {
          lines.push(line);
          line = '';
        }
        lines.push(word.slice(0, maxChars));
        word = word.slice(maxChars);
      }
      const next = line ? `${line} ${word}` : word;
      if (next.length > maxChars) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines;
}

// Lays the report out as pages of positioned text lines.
function layout(blocks) {
  const pages = [[]];
  let y = PAGE_HEIGHT - MARGIN;
  const place = (text, style, size, indent, gapBefore) => {
    const leading = size * 1.35;
    y -= gapBefore;
    if (y - leading < MARGIN + 20) {
      pages.push([]);
      y = PAGE_HEIGHT - MARGIN; // a new page starts at the top margin
    }
    y -= leading;
    pages[pages.length - 1].push({ text, style, size, x: MARGIN + indent, y });
  };
  for (const block of blocks) {
    const indent = block.indent ?? 0;
    wrap(block.text, block.style, block.size, indent).forEach((line, index) => {
      place(line, block.style, block.size, indent, index === 0 ? block.gap ?? 0 : 0);
    });
  }
  return pages;
}

function pageStream(lines, pageNumber, pageCount, title) {
  const parts = [];
  for (const line of lines) {
    parts.push(`BT /${FONTS[line.style]} ${line.size} Tf ${line.x.toFixed(2)} ${line.y.toFixed(2)} Td (${pdfText(line.text)}) Tj ET`);
  }
  if (pageNumber === 1) parts.push(brandMarkOps(PAGE_WIDTH - MARGIN - 30, PAGE_HEIGHT - MARGIN + 6, 30));
  const footer = `TrustWeave | ${title} | Page ${pageNumber} of ${pageCount}`;
  parts.push(`BT /${FONTS.text} 8 Tf ${MARGIN} 30 Td (${pdfText(footer)}) Tj ET`);
  return parts.join('\n');
}

// Joins numbered objects into a complete PDF file (as bytes), with its cross-reference table.
function assemble(objects) {
  let body = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((content, index) => {
    offsets.push(body.length); // every character is ASCII, so characters and bytes are the same thing
    body += `${index + 1} 0 obj\n${content}\nendobj\n`;
  });
  const xrefAt = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  const bytes = new Uint8Array(body.length);
  for (let i = 0; i < body.length; i += 1) bytes[i] = body.charCodeAt(i) & 0xff;
  return bytes;
}

// blocks: [{ text, style: 'text' | 'bold' | 'mono', size, gap?, indent? }]; title appears in every page footer.
export function buildPdf(blocks, { title = 'Digital Provenance Report' } = {}) {
  const pages = layout(blocks);
  // 1 catalog, 2 page list, 3-5 fonts, then a (page, content) pair per page.
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  ];
  pages.forEach((lines, index) => {
    const stream = pageStream(lines, index + 1, pages.length, title);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
        `/Resources << /Font << /${FONTS.text} 3 0 R /${FONTS.bold} 4 0 R /${FONTS.mono} 5 0 R >> >> /Contents ${7 + index * 2} 0 R >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  return assemble(objects);
}

const NOT_AVAILABLE_SIGNATURE =
  'Not shown. The server has no read-only way to look up a record\'s digital signature, so this report does not say whether the record is signed.';

// Turns one record and its timeline into the report. `events` are the timeline entries shown on the page:
// { title, when, detail }. Returns a Blob the browser can save.
export function buildProvenanceReport({ record, events, generatedAt, formatDate, formatSize }) {
  const recordType =
    record.kind === 'fingerprint'
      ? 'Fingerprint'
      : record.kind === 'comparison'
        ? 'File Comparison'
        : record.report_type === 'ai_image_detection'
          ? 'AI Image Detection'
          : 'Image Analysis';

  
const blocks = [
  { text: 'TRUSTWEAVE', style: 'bold', size: 22 },
  { text: 'DIGITAL PROVENANCE REPORT', style: 'bold', size: 15, gap: 4 },
  { text: 'Recorded file history and available evidence', style: 'text', size: 10.5, gap: 3 },
  { text: `Recorded history and available evidence for one saved ${recordType.toLowerCase()} record.`, style: 'text', size: 10.5, gap: 4 },
  { text: `Generated ${generatedAt} (from the clock of the device that created this report).`, style: 'text', size: 9, gap: 2 },
  { text: `Report Reference: ${record.id}`, style: 'mono', size: 9, gap: 3 },

  { text: 'Record details', style: 'bold', size: 13, gap: 14 },
  { text: 'Record type', style: 'bold', size: 9, gap: 8 },
  { text: recordType, style: 'text', size: 10.5 },
  { text: 'File name', style: 'bold', size: 9, gap: 8 },
  { text: record.filename || 'Not recorded', style: 'text', size: 10.5 },
  { text: 'Record ID', style: 'bold', size: 9, gap: 6 },
  { text: record.id, style: 'mono', size: 9.5 },
  { text: 'SHA-256 fingerprint', style: 'bold', size: 9, gap: 6 },
  { text: record.sha256 || 'Not available', style: 'mono', size: 9.5 },
  { text: 'File type', style: 'bold', size: 9, gap: 6 },
  { text: record.content_type || 'Not recorded', style: 'text', size: 10.5 },
  { text: 'File size', style: 'bold', size: 9, gap: 6 },
  { text: Number.isFinite(record.file_size_bytes) ? formatSize(record.file_size_bytes) : 'Not recorded', style: 'text', size: 10.5 },
  { text: 'Record saved', style: 'bold', size: 9, gap: 6 },
  { text: record.created_at ? formatDate(record.created_at) : 'Not recorded', style: 'text', size: 10.5 },

  { text: 'Timeline (oldest first)', style: 'bold', size: 13, gap: 14 },
];


  events.forEach((event, index) => {
    blocks.push({ text: `${index + 1}. ${event.title}`, style: 'bold', size: 10.5, gap: 9 });
    if (event.when) blocks.push({ text: event.when, style: 'text', size: 9.5, indent: 14 });
    if (event.detail) blocks.push({ text: event.detail, style: 'text', size: 9.5, indent: 14 });
  });

  blocks.push(
    { text: 'Digital signature', style: 'bold', size: 13, gap: 14 },
    { text: NOT_AVAILABLE_SIGNATURE, style: 'text', size: 10, gap: 4 },

    { text: 'What this evidence shows', style: 'bold', size: 13, gap: 14 },
    {
      text: 'This report documents information saved by TrustWeave. A SHA-256 hash identifies the exact bytes of a file when available. A saved fingerprint records a file hash, a comparison records a matching or different hash result, and an image analysis report records the analysis performed. These records do not independently prove authenticity.',
      style: 'text',
      size: 10,
      gap: 4,
    },
    { text: 'What it does not show', style: 'bold', size: 13, gap: 14 },
    {
      text: 'This report does not establish who created the file, whether it was genuine before analysis, or whether its content is true. Any analysis result is limited to the method used. The report presents stored evidence rather than independent proof of authenticity.',
      style: 'text',
      size: 10,
      gap: 4,
    },
  );

  return new Blob([buildPdf(blocks)], { type: 'application/pdf' });
}
