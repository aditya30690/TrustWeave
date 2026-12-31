// Pure helpers for the landing avatar (avatarScene.js). No three.js or DOM, so they run in the Node test runner.

/** Small deterministic PRNG (mulberry32), so the generated texture is identical on every visit. */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Tangent-space normal map for hair cards, RGBA, `size` x `size`, tiling in both directions.
 *
 * The avatar's hair texture has no normal map. Its strands run along the U (x) axis of the hair UVs: measured from
 * the hair texture, brightness changes about twice as fast down the rows as along them. So the relief here is a set
 * of strands along x: the height varies from row to row (one strand per ~2 px, softened) and only slowly along a
 * row. The result tilts the normal across the strands, so light catches individual strands instead of a flat card.
 * Flat-ish on purpose (median tilt about 10 deg, 90 % under 22 deg at 256 px): stronger relief sparkles as the head turns.
 */
export function strandNormalPixels(size = 256, { seed = 20261231, strength = 2.4 } = {}) {
  const rnd = random(seed);
  const rows = new Float32Array(size);
  for (let y = 0; y < size; y += 1) rows[y] = rnd();
  // Soften with a circular [1, 2, 1] kernel twice (keeps the tiling seamless).
  for (let pass = 0; pass < 2; pass += 1) {
    const prev = rows.slice();
    for (let y = 0; y < size; y += 1) rows[y] = (prev[(y - 1 + size) % size] + 2 * prev[y] + prev[(y + 1) % size]) / 4;
  }
  const phase = Array.from({ length: size }, () => rnd() * Math.PI * 2);
  const height = (x, y) => {
    const yy = ((y % size) + size) % size;
    // Gentle variation along the strand: whole periods per tile, so it tiles in x as well.
    return rows[yy] + 0.08 * Math.sin((2 * Math.PI * x) / size + phase[yy]);
  };
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = (height(x + 1, y) - height(x - 1, y)) / 2;
      const dy = (height(x, y + 1) - height(x, y - 1)) / 2;
      let nx = -dx * strength;
      let ny = -dy * strength;
      let nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len;
      ny /= len;
      nz /= len;
      const i = (y * size + x) * 4;
      out[i] = Math.round((nx * 0.5 + 0.5) * 255);
      out[i + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      out[i + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      out[i + 3] = 255;
    }
  }
  return out;
}

/** Exponential approach of `current` to `target`; the same result at any frame rate for the same elapsed time. */
export function damp(current, target, rate, dt) {
  return target + (current - target) * Math.exp(-rate * dt);
}

/** Pointer position relative to a rectangle's centre, in [-1, 1] on both axes (y up). */
export function pointerOffset(clientX, clientY, rect) {
  if (!rect?.width || !rect?.height) return { x: 0, y: 0 };
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  return {
    x: clamp(((clientX - rect.left) / rect.width) * 2 - 1),
    y: clamp(-(((clientY - rect.top) / rect.height) * 2 - 1)),
  };
}
