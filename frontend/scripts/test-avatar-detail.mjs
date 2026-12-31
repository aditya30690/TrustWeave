// Landing avatar helpers (src/components/avatarDetail.js): hair micro-normal map, damping, pointer parallax.
import assert from 'node:assert/strict';
import test from 'node:test';
import { damp, pointerOffset, strandNormalPixels } from '../src/components/avatarDetail.js';

const SIZE = 64;
const decode = (px, x, y) => {
  const i = (((y + SIZE) % SIZE) * SIZE + ((x + SIZE) % SIZE)) * 4;
  return [px[i], px[i + 1], px[i + 2]].map((v) => (v / 255) * 2 - 1);
};

test('hair normal map: unit normals facing out, strands along x (relief varies across rows), deterministic', () => {
  const px = strandNormalPixels(SIZE);
  assert.equal(px.length, SIZE * SIZE * 4);
  let sx = 0; let sy = 0; let maxTilt = 0;
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const [nx, ny, nz] = decode(px, x, y);
      assert.ok(Math.abs(Math.hypot(nx, ny, nz) - 1) < 0.02, 'unit length after 8-bit encoding');
      assert.ok(nz > 0.8, 'tilt stays moderate');
      sx += Math.abs(nx); sy += Math.abs(ny);
      maxTilt = Math.max(maxTilt, Math.acos(Math.min(1, nz)) * (180 / Math.PI));
    }
  }
  assert.ok(sy > 3 * sx, `normals tilt across the strands (|ny| ${sy.toFixed(1)} vs |nx| ${sx.toFixed(1)})`);
  assert.ok(maxTilt > 5 && maxTilt < 37, `max tilt ${maxTilt.toFixed(1)} deg`);
  assert.deepEqual(strandNormalPixels(SIZE), px);
  assert.notDeepEqual(strandNormalPixels(SIZE, { seed: 1 }), px);
});

test('hair normal map tiles: the wrap-around step is no larger than the steps inside the tile', () => {
  const px = strandNormalPixels(SIZE);
  const step = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));
  let inner = 0; let edge = 0;
  for (let i = 0; i < SIZE; i += 1) {
    for (let j = 0; j < SIZE - 1; j += 1) inner = Math.max(inner, step(decode(px, j, i), decode(px, j + 1, i)), step(decode(px, i, j), decode(px, i, j + 1)));
    edge = Math.max(edge, step(decode(px, SIZE - 1, i), decode(px, 0, i)), step(decode(px, i, SIZE - 1), decode(px, i, 0)));
  }
  assert.ok(edge <= inner + 1e-9, `edge ${edge.toFixed(3)} vs inner ${inner.toFixed(3)}`);
});

test('damp: frame-rate independent and converging', () => {
  let a = 0;
  for (let i = 0; i < 60; i += 1) a = damp(a, 1, 4, 1 / 60);
  let b = 0;
  for (let i = 0; i < 30; i += 1) b = damp(b, 1, 4, 1 / 30);
  assert.ok(Math.abs(a - b) < 1e-12);
  assert.ok(Math.abs(a - (1 - Math.exp(-4))) < 1e-12);
  assert.equal(damp(0.5, 0.5, 4, 0.016), 0.5);
});

test('pointerOffset: centre is 0, corners are +-1 (y up), outside is clamped, empty rect is safe', () => {
  const rect = { left: 100, top: 50, width: 200, height: 100 };
  assert.deepEqual(pointerOffset(200, 100, rect), { x: 0, y: -0 });
  assert.deepEqual(pointerOffset(300, 50, rect), { x: 1, y: 1 });
  assert.deepEqual(pointerOffset(100, 150, rect), { x: -1, y: -1 });
  assert.deepEqual(pointerOffset(9999, -9999, rect), { x: 1, y: 1 });
  assert.deepEqual(pointerOffset(1, 1, { width: 0, height: 0 }), { x: 0, y: 0 });
});
