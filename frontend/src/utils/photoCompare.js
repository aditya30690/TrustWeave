// Smart Photo Comparison: everything here runs in the browser. Nothing is uploaded.
//
// HOW THE PIXEL COMPARISON WORKS (documented so the numbers can be reproduced)
//
// 1. Normalisation. Both photos are drawn onto canvases of the same size:
//      - the size is Photo A's size, scaled down (never up) so its longest side is
//        at most MAX_SIDE pixels, keeping Photo A's proportions;
//      - Photo B is stretched to that same size (so a different aspect ratio shows up
//        as differences, and the page warns about it);
//      - transparent areas are painted on a white background first;
//      - the browser's own resampling is used ("high" smoothing). Resizing and
//        compression change pixel values, so a resized copy of the same picture will
//        not score exactly 100%. Different browsers can resample slightly differently,
//        so exact numbers can differ a little between browsers. The same browser gives
//        the same numbers for the same two files.
//
// 2. Colour difference of one pixel. With channel differences dR, dG, dB (each 0..255):
//      difference = sqrt((dR^2 + dG^2 + dB^2) / 3)
//    which is the root-mean-square channel difference on a 0..255 scale.
//
// 3. A pixel counts as "changed" when its difference is greater than DIFF_THRESHOLD.
//    DIFF_THRESHOLD = 32, about 12.5% of the full scale. It is deliberately tolerant,
//    so ordinary JPEG compression noise is mostly ignored. It is a convention chosen
//    for this page, not a standard.
//
// 4. Pixel Similarity = (pixels NOT changed) / (all pixels) x 100.
//    Average colour difference = mean of the per-pixel differences, as a % of 255.
//
// This measures how alike two pictures look pixel by pixel. It is NOT an AI-detection
// score, not an authenticity score, and says nothing about who made an image.

export const ACCEPTED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const ACCEPTED_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp'];
export const ACCEPT_ATTRIBUTE = ACCEPTED_MIME_TYPES.join(',');
export const ACCEPTED_LABEL = 'JPG, JPEG, PNG or WebP';

export const MAX_PHOTO_BYTES = 50 * 1024 * 1024; // same limit as the server upload
export const MAX_PIXELS = 50 * 1000 * 1000; // 50 megapixels per photo (covers 48 MP phone photos)
export const MAX_SIDE = 1024; // longest side of the comparison canvases
export const DIFF_THRESHOLD = 32; // see the header comment

// Colours used in the difference map (the page's legend uses the same values).
export const HIGHLIGHT_RGB = [255, 45, 140];

const READ_CHUNK_BYTES = 1024 * 1024;

export class PhotoError extends Error {}

/* ---------- validation and loading ---------- */

// Reads the pixel size straight from the file's header (PNG, JPEG or WebP) WITHOUT decoding
// the picture. This lets a huge image be refused before the browser spends memory on it.
// Returns { width, height }, or null when the header cannot be read (the browser then decides).
export async function readHeaderSize(file) {
  try {
    const bytes = new Uint8Array(await file.slice(0, 512 * 1024).arrayBuffer());
    const view = new DataView(bytes.buffer);

    // PNG: 8-byte signature, then the IHDR chunk holding width and height.
    if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(12) === 0x49484452) {
      return { width: view.getUint32(16), height: view.getUint32(20) };
    }

    // WebP: "RIFF" .... "WEBP", then a VP8, VP8L or VP8X chunk.
    if (bytes.length >= 30 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
      const chunk = view.getUint32(12);
      if (chunk === 0x56503820) {
        return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff }; // "VP8 "
      }
      if (chunk === 0x5650384c) {
        const bits = view.getUint32(21, true); // "VP8L"
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      if (chunk === 0x56503858) {
        const w = bytes[24] | (bytes[25] << 8) | (bytes[26] << 16); // "VP8X"
        const h = bytes[27] | (bytes[28] << 8) | (bytes[29] << 16);
        return { width: w + 1, height: h + 1 };
      }
      return null;
    }

    // JPEG: walk the segments until a "start of frame" marker, which holds the size.
    if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < bytes.length) {
        if (bytes[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = bytes[offset + 1];
        if (marker === 0xff) {
          offset += 1;
          continue;
        }
        const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isFrame) {
          return { height: view.getUint16(offset + 5), width: view.getUint16(offset + 7) };
        }
        offset += 2 + view.getUint16(offset + 2);
      }
    }
  } catch {
    /* fall through: let the browser try */
  }
  return null;
}

function tooLargeMessage(width, height) {
  return `This image is too large to compare safely (${width} × ${height}, about ${Math.round((width * height) / 1e6)} megapixels). The limit is ${MAX_PIXELS / 1e6} megapixels.`;
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Returns an error message, or null when the file can be loaded.
export function validatePhotoFile(file) {
  if (file.size === 0) return 'This file is empty (0 bytes).';
  if (file.size > MAX_PHOTO_BYTES) {
    return `This file is too large (${formatSize(file.size)}). The limit is 50 MB.`;
  }
  const type = (file.type || '').toLowerCase();
  const extension = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
  const typeOk = ACCEPTED_MIME_TYPES.includes(type);
  const extensionOk = ACCEPTED_EXTENSIONS.includes(extension);
  // Some systems report no type; then the extension decides. A wrong type is rejected.
  if (type ? !typeOk : !extensionOk) {
    return `This file type is not supported. Choose a ${ACCEPTED_LABEL} image.`;
  }
  return null;
}

// Decodes the file as an image. Resolves with { file, url, img, width, height }.
// The caller owns `url` and must call URL.revokeObjectURL(url) when done with it.
export async function loadPhoto(file) {
  // Refuse oversized images from the header alone, before any decoding happens.
  const header = await readHeaderSize(file);
  if (header && header.width * header.height > MAX_PIXELS) {
    throw new PhotoError(tooLargeMessage(header.width, header.height));
  }

  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new PhotoError('This file could not be read as an image. It may be damaged, not really a photo, or too large for this browser to open.');
  }

  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (!width || !height) {
    URL.revokeObjectURL(url);
    throw new PhotoError('This image has no readable size.');
  }
  if (width * height > MAX_PIXELS) {
    URL.revokeObjectURL(url);
    throw new PhotoError(tooLargeMessage(width, height));
  }
  return { file, url, img, width, height };
}

/* ---------- exact file comparison ---------- */

// True when both files have exactly the same bytes. Reads in chunks, stops at the
// first difference, and never holds more than two chunks in memory.
export async function filesAreIdentical(fileA, fileB, signal) {
  if (fileA.size !== fileB.size) return false;

  for (let offset = 0; offset < fileA.size; offset += READ_CHUNK_BYTES) {
    if (signal && signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    const [chunkA, chunkB] = await Promise.all([
      fileA.slice(offset, offset + READ_CHUNK_BYTES).arrayBuffer(),
      fileB.slice(offset, offset + READ_CHUNK_BYTES).arrayBuffer(),
    ]);
    const a = new Uint8Array(chunkA);
    const b = new Uint8Array(chunkB);
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) return false;
    }
  }
  return true;
}

/* ---------- pixel comparison ---------- */

// Size of the comparison canvases for a photo of the given size.
export function comparisonSize(width, height) {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

// Pure function (no canvas needed, so it can be tested directly).
// dataA / dataB: RGBA bytes of equal length. Returns the counts and the difference map.
export function computeDifference(dataA, dataB, threshold = DIFF_THRESHOLD) {
  if (dataA.length !== dataB.length) throw new Error('Images must have the same size.');

  const total = dataA.length / 4;
  const limit = 3 * threshold * threshold; // compares dR^2+dG^2+dB^2 without a square root
  const map = new Uint8ClampedArray(dataA.length);
  let changed = 0;
  let sum = 0;

  for (let i = 0; i < dataA.length; i += 4) {
    const dr = dataA[i] - dataB[i];
    const dg = dataA[i + 1] - dataB[i + 1];
    const db = dataA[i + 2] - dataB[i + 2];
    const squares = dr * dr + dg * dg + db * db;
    sum += Math.sqrt(squares / 3);

    if (squares > limit) {
      changed += 1;
      map[i] = HIGHLIGHT_RGB[0];
      map[i + 1] = HIGHLIGHT_RGB[1];
      map[i + 2] = HIGHLIGHT_RGB[2];
    } else {
      // Unchanged pixels are shown as a dimmed grey copy of Photo A, for context.
      const grey = 0.299 * dataA[i] + 0.587 * dataA[i + 1] + 0.114 * dataA[i + 2];
      const dim = Math.round(grey * 0.45 + 24);
      map[i] = dim;
      map[i + 1] = dim;
      map[i + 2] = dim;
    }
    map[i + 3] = 255;
  }

  return {
    totalPixels: total,
    changedPixels: changed,
    similarityPercent: ((total - changed) / total) * 100,
    meanDifferencePercent: (sum / total / 255) * 100,
    map,
  };
}

function drawNormalised(img, width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new PhotoError('This browser could not create a drawing surface for the comparison.');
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

// Compares two decoded images. Returns the numbers plus the difference-map pixels.
export function compareImages(imgA, imgB) {
  const { width, height } = comparisonSize(imgA.naturalWidth, imgA.naturalHeight);
  const dataA = drawNormalised(imgA, width, height);
  const dataB = drawNormalised(imgB, width, height);
  const result = computeDifference(dataA, dataB);

  const aspectA = imgA.naturalWidth / imgA.naturalHeight;
  const aspectB = imgB.naturalWidth / imgB.naturalHeight;

  return {
    ...result,
    width,
    height,
    aspectMismatch: Math.abs(aspectA - aspectB) / aspectA > 0.01,
    resizedA: width !== imgA.naturalWidth || height !== imgA.naturalHeight,
    resizedB: width !== imgB.naturalWidth || height !== imgB.naturalHeight,
  };
}

// Never rounds up to 100% while at least one pixel differs.
export function formatPercent(value, anyDifference) {
  const floored = Math.floor(value * 100) / 100;
  if (anyDifference && floored >= 100) return '99.99%';
  return `${floored.toFixed(2)}%`;
}