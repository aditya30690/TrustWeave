// Tests for the Smart Photo Comparison logic (no browser): node --test scripts/test-photo-compare.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  changeStats,
  differenceField,
  findRegions,
  formatPercent,
  paintMap,
  sensitivityLabel,
  CHANGE_RGB,
} from '../src/features/photo-compare/diffEngine.js';
import {
  buildFindings,
  detectorVotes,
  overallFindings,
  overallHeadline,
  overallSummary,
  similarityBand,
  ssimExplanation,
  swapServerResult,
  votesSentence,
  weaveQuestion,
} from '../src/features/photo-compare/findings.js';

const W = 64;
const H = 48;

function image(fill) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      const [r, g, b] = fill(x, y);
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return data;
}
const base = image((x, y) => [(x * 4) % 256, (y * 5) % 256, 120]);
const local = (dataB, threshold = 32) => {
  const field = differenceField(base, dataB);
  return {
    field,
    stats: changeStats(field.diff, threshold),
    regions: findRegions(field.diff, W, H, threshold),
  };
};
const summary = (r, identical = false) => ({
  stats: r.stats,
  regions: r.regions,
  meanDifferencePercent: r.field.meanDifferencePercent,
  aspectMismatch: false,
  identical,
});

test('identical images: no changed pixels, no regions', () => {
  const r = local(base.slice());
  assert.equal(r.stats.changed, 0);
  assert.equal(r.stats.similarityPercent, 100);
  assert.equal(r.regions.regions.length, 0);
  const f = buildFindings({ local: summary(r, true), server: null, names: ['Image A', 'Image B'] });
  assert.equal(f[0].title, 'The files are identical');
});

test('a local edit is reported as concentrated in the right area', () => {
  const edited = image((x, y) => (x < 12 && y < 10 ? [255, 255, 255] : [(x * 4) % 256, (y * 5) % 256, 120]));
  const r = local(edited);
  assert.ok(r.stats.changed > 0 && r.stats.changedPercent < 10);
  assert.equal(r.regions.concentrated, true);
  assert.equal(r.regions.regions[0].label, 'top left');
  assert.equal(r.regions.regions.length, 1); // the edit spans several grid cells but is one area
  assert.ok(r.regions.regions[0].w > 1 / 8); // merged box covers more than one cell
  const f = buildFindings({ local: summary(r), server: null, names: ['Image A', 'Image B'] });
  assert.ok(f.some((x) => x.title === 'Changes are concentrated in specific areas'));
  assert.ok(f.some((x) => x.title === 'Further verification is recommended'));
});

test('a global brightness change is widespread, not regional', () => {
  const brighter = image((x, y) => [Math.min(255, ((x * 4) % 256) + 60), Math.min(255, ((y * 5) % 256) + 60), 180]);
  const r = local(brighter);
  assert.ok(r.stats.changedPercent > 40);
  assert.equal(r.regions.regions.length, 0);
  const server = { exact_match: false, structure: { ssim: 0.93, phash_distance: 2, same_scene_likely: true }, images: [{}, {}], metadata_differences: [] };
  const f = buildFindings({ local: summary(r), server, names: ['Image A', 'Image B'] });
  assert.ok(f.some((x) => x.title === 'Differences are spread across the whole image'));
});

test('sensitivity: a lower threshold never finds fewer changed pixels', () => {
  const noisy = image((x, y) => [((x * 4) % 256) + ((x * y) % 40) - 20, (y * 5) % 256, 120]);
  const field = differenceField(base, noisy);
  let previous = Infinity;
  for (const t of [8, 16, 32, 64, 96]) {
    const c = changeStats(field.diff, t).changed;
    assert.ok(c <= previous);
    previous = c;
  }
  assert.equal(sensitivityLabel(8), 'High');
  assert.equal(sensitivityLabel(32), 'Standard');
  assert.equal(sensitivityLabel(80), 'Low');
});

test('map modes paint every pixel and mark changed pixels', () => {
  const edited = image((x, y) => (x < 12 && y < 10 ? [255, 255, 255] : [(x * 4) % 256, (y * 5) % 256, 120]));
  const field = differenceField(base, edited);
  const prep = { diff: field.diff, dataA: base, width: W, height: H };
  for (const mode of ['highlight', 'heatmap', 'overlay', 'mask']) {
    const out = paintMap(mode, prep, 32);
    assert.equal(out.length, W * H * 4);
    assert.ok(out.every((v, i) => i % 4 !== 3 || v === 255));
  }
  const hl = paintMap('highlight', prep, 32);
  assert.deepEqual([hl[0], hl[1], hl[2]], CHANGE_RGB); // pixel (0,0) was edited
  const mask = paintMap('mask', prep, 32);
  assert.equal(mask[(40 * W + 60) * 4], 0); // untouched pixel is black in the mask
});

test('percent formatting never shows 100% while pixels differ', () => {
  assert.equal(formatPercent(99.9999, true), '99.99%');
  assert.equal(formatPercent(100, false), '100.00%');
});

const det = (p) => ({ available: true, status: 'success', prediction: p, ai_score: p === 'LIKELY_AI_GENERATED' ? 0.9 : 0.1 });
const serverWith = (a, b) => ({
  exact_match: false,
  structure: { ssim: 0.91, phash_distance: 4, same_scene_likely: true, phash_a: 'AAA', phash_b: 'BBB' },
  metadata_differences: [{ field: 'EXIF Software', a: 'Camera', b: null }],
  images: [
    { sha256: 'a', ai_assessment: a },
    { sha256: 'b', ai_assessment: b },
  ],
});
const authentic = { verdict: 'likely_authentic', label: 'Likely authentic', reason: '3 of 3 …', agreement: 'agree', detectors: { detectra: det('LIKELY_AUTHENTIC'), smaug: det('LIKELY_AUTHENTIC'), univfd: det('LIKELY_AUTHENTIC') } };
const modified = { verdict: 'possible_ai_modification', label: 'Possible AI modification', reason: 'Both images appear to show the same scene…', agreement: 'disagree', detectors: { detectra: det('LIKELY_AI_GENERATED'), smaug: det('LIKELY_AI_GENERATED'), univfd: det('LIKELY_AUTHENTIC') } };
const mixed = { verdict: 'mixed_signals', label: 'Mixed signals', reason: 'The detectors disagree', agreement: 'disagree', detectors: { detectra: det('LIKELY_AI_GENERATED'), smaug: det('LIKELY_AUTHENTIC'), univfd: det('LIKELY_AUTHENTIC') } };

test('server evidence: modification, disagreement, metadata and fingerprints are reported', () => {
  const edited = image((x, y) => (x > 50 && y > 36 ? [0, 0, 0] : [(x * 4) % 256, (y * 5) % 256, 120]));
  const r = local(edited);
  const f = buildFindings({ local: summary(r), server: serverWith(authentic, modified), names: ['Image A', 'Image B'] });
  const titles = f.map((x) => x.title);
  assert.ok(titles.includes('The digital fingerprints are different'));
  assert.ok(titles.includes('Image B may be an AI-modified version'));
  assert.ok(titles.includes('Image information differs'));
  const g = buildFindings({ local: summary(r), server: serverWith(authentic, mixed), names: ['Image A', 'Image B'] });
  assert.ok(g.some((x) => x.title === 'AI detectors disagree about Image B'));
});

test('no finding turns pixel differences into a fake/deepfake percentage', () => {
  const edited = image((x, y) => (x < 30 ? [0, 0, 0] : [(x * 4) % 256, (y * 5) % 256, 120]));
  const r = local(edited);
  const text = JSON.stringify(buildFindings({ local: summary(r), server: serverWith(authentic, mixed), names: ['Image A', 'Image B'] }))
    + overallSummary({ local: summary(r), server: serverWith(authentic, mixed), names: ['Image A', 'Image B'] });
  assert.doesNotMatch(text, /\d+(\.\d+)?% (fake|deepfake|AI-generated|manipulated)/i);
});

test('swapping a server result swaps per-image data without new analysis', () => {
  const s = serverWith(authentic, modified);
  const swapped = swapServerResult(s);
  assert.equal(swapped.images[0].sha256, 'b');
  assert.equal(swapped.structure.phash_a, 'BBB');
  assert.equal(swapped.metadata_differences[0].a, null);
  assert.deepEqual(swapServerResult(swapped).images, s.images);
});

test('the Weave AI question carries numbers only, no names or hashes', () => {
  const r = local(base.slice());
  const q = weaveQuestion({ local: summary(r), server: serverWith(authentic, mixed) });
  assert.match(q, /without changing any of the results/);
  assert.doesNotMatch(q, /sha|AAA|BBB/i);
  assert.ok(q.length < 1000);
});

test('detector votes reflect the actual predictions', () => {
  const v = detectorVotes(modified);
  assert.deepEqual([v.ai, v.real, v.unsure, v.none, v.total], [2, 1, 0, 0, 3]);
  assert.equal(votesSentence(v), '2 of 3 say AI-generated, 1 of 3 say authentic.');
  const partial = { detectors: { ...authentic.detectors, univfd: { available: false, status: 'unavailable', prediction: null } } };
  assert.equal(votesSentence(detectorVotes(partial)), '2 of 2 say authentic, 1 unavailable.');
});

test('SSIM and similarity words describe the measured values without changing them', () => {
  assert.equal(ssimExplanation(0.97).label, 'Nearly identical structure');
  assert.equal(ssimExplanation(0.8).label, 'Same scene, some differences');
  assert.equal(ssimExplanation(0.6).label, 'Partly similar structure');
  assert.equal(ssimExplanation(0.2).label, 'Different structure');
  assert.equal(ssimExplanation(undefined), null);
  assert.equal(similarityBand(99.9).label, 'Almost identical');
  assert.equal(similarityBand(50).label, 'Major differences');
});

test('overall findings explain authenticity, differences and fingerprints in plain words', () => {
  const edited = image((x, y) => (x < 12 && y < 10 ? [255, 255, 255] : [(x * 4) % 256, (y * 5) % 256, 120]));
  const r = local(edited);
  const names = ['Image A', 'Image B'];
  const before = overallFindings({ local: summary(r), server: null, names });
  assert.deepEqual(before.map((i) => i.key), ['auth', 'visual', 'fingerprint']);
  assert.equal(overallHeadline({ local: summary(r), server: null, names }).title, 'Visual comparison ready');
  const server = serverWith(authentic, modified);
  const after = overallFindings({ local: summary(r), server, names });
  assert.deepEqual(after.map((i) => i.key), ['auth-0', 'auth-1', 'visual', 'fingerprint']);
  assert.match(after[1].text, /2 of 3 say AI-generated/);
  assert.match(after[2].text, /SSIM 0\.910/);
  assert.match(after[2].text, /not whether either one is fake/);
  assert.equal(overallHeadline({ local: summary(r), server, names }).title, 'AI signs detected in Image B');
  assert.equal(overallHeadline({ local: summary(r), server: serverWith(authentic, authentic), names }).tone, 'ok');
  const text = JSON.stringify(after);
  assert.doesNotMatch(text, /\d+(\.\d+)?% (fake|deepfake|AI-generated|manipulated)/i);
});

test('PDF report is generated with the brand header, findings and both images', async () => {
  // A real 8 x 6 JPEG, embedded so the test needs no file outside the repository.
  const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAGAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCWiiitzA//2Q==';
  globalThis.Image = class {
    naturalWidth = 8;
    naturalHeight = 6;
    async decode() {}
  };
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, drawImage() {}, set fillStyle(v) {} }), toDataURL: () => jpeg }),
  };
  const { buildComparisonPdf } = await import('../src/features/photo-compare/report.js');
  const edited = image((x, y) => (x < 12 && y < 10 ? [255, 255, 255] : [(x * 4) % 256, (y * 5) % 256, 120]));
  const r = local(edited);
  const server = { ...serverWith(authentic, modified), limitations: ['Test limitation.'] };
  const findings = buildFindings({ local: summary(r), server, names: ['Image A', 'Image B'] });
  const photo = (name) => ({ url: 'blob:x', width: 8, height: 6, file: { name, size: 1234 } });
  const pdf = await buildComparisonPdf({ photos: [photo('a.jpg'), photo('b.jpg')], local: summary(r), server, findings, threshold: 32, mapUrl: 'blob:map', mapModeLabel: 'Highlighted changes' });
  const bytes = Buffer.from(pdf.output('arraybuffer'));
  assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
  const raw = bytes.toString('latin1');
  for (const text of ['Smart Photo Comparison report', 'Overall findings', 'Detector votes', 'What we found', 'Possible AI modification', 'AI detection insights', 'Digital fingerprint verification']) {
    assert.ok(raw.includes(text), text);
  }
  // two previews + the change map are drawn (identical stub images share one image object in the file)
  assert.ok((raw.match(/\/I\d+ Do/g) || []).length >= 3);
});
