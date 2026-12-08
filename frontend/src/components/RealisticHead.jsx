/* eslint-disable react-hooks/immutability -- three.js scene objects (uniforms, materials, morph weights) are mutable
   GPU-side state that React Three Fiber updates every frame in useFrame; they are not React state. */
import { useEffect, useMemo, useRef } from 'react';
import { useFrame, useLoader, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { HEAD_MODEL_URL } from './headModelAsset.js';
import { takeOverMorphs } from './cpuMorph.js';
import { createFaceAnimator } from './faceAnimation.js';

// Landing-page character: ONE continuous human head (one mesh), shown as an authentic human on its left half (on
// screen) and as an AI reconstruction of the very same face on its right half. Both halves are the same geometry, so
// forehead, nose, lips, chin and neck always line up, blink and move together.
//
// Asset: public/models/trustweave-head/trustweave-head.<content-hash>.glb, built by scripts/build_landing_head.py from
// CC0 MakeHuman assets (see LICENSE.txt there and ASSETS.md). The skin is Loop-subdivided once (smooth silhouettes),
// carries per-vertex skin tones (redness, cooler under-eyes, hair-coloured scalp at the hairline) and 9 morph targets:
// blink_left/right, look_left/right/up/down and the procedural micro-expressions brow_raise, brow_furrow, smile_hint.
// Its mesh extras hold ~18 anatomical tracking landmarks and the shortest surface paths between them
// (scripts/head_features.py), used for the reconstruction overlay so it follows the real facial geometry.
//
// Cost control: one load (three.js cache), deformation on the CPU at most 30x per second and only when a weight
// changes (cpuMorph.js), all effects in shaders, low-power devices skip the particle layer, everything created here is
// disposed on unmount. Validated offline with frontend/scripts/check-head-geometry.mjs.

const MODEL_URL = HEAD_MODEL_URL;
const MODEL_SCALE = 7.6; // head + neck + shoulders (~0.45 m) -> clearly the main visual, whole head in view
const PIVOT_Y = 1.5; // rotate around the middle of the head and neck (model space, metres)
// The clothing dissolves into the background with real alpha between these heights, so only the neck and the top of
// the shoulders remain: a portrait, not a mannequin bust. (render_fallback.py uses the same values.)
const FADE_FROM = 1.33;
const FADE_TO = 1.43;
const MORPH_INTERVAL = 1 / 30; // seconds between CPU morph updates

// Manual test switches (no effect unless present in the page URL), e.g. /?head=still  /?head=blink  /?head=look,motion
//   still = no animation;  blink | look | motion | scan | expression = enable only the listed animations.
const HEAD_FLAGS = (() => {
  const all = { blink: true, look: true, motion: true, scan: true, expression: true };
  if (typeof window === 'undefined') return all;
  const raw = new URLSearchParams(window.location.search).get('head');
  if (!raw) return all;
  const list = raw.split(',').map((item) => item.trim());
  return Object.fromEntries(Object.keys(all).map((key) => [key, list.includes(key)]));
})();

// Geometry guard: no triangle of this character is longer than ~4.4 cm (hair strand cards). Anything far longer means
// broken geometry; the error boundary then shows the static picture instead of a damaged 3D head.
const MAX_EDGE_M = 0.12;
function checkGeometry(mesh) {
  const pos = mesh.geometry.attributes.position;
  const index = mesh.geometry.index;
  if (!pos || !index) return;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const idx = index.array;
  for (let i = 0; i < idx.length; i += 3) {
    a.fromBufferAttribute(pos, idx[i]);
    b.fromBufferAttribute(pos, idx[i + 1]);
    c.fromBufferAttribute(pos, idx[i + 2]);
    if (Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) > MAX_EDGE_M || !Number.isFinite(a.x + b.x + c.x)) {
      throw new Error(`TrustWeave character: invalid geometry in ${mesh.name}`);
    }
  }
}

const CYAN = new THREE.Color('#2fd6e6');
const VIOLET = new THREE.Color('#8b6cf6');

const LOW_POWER =
  typeof navigator !== 'undefined' &&
  (Boolean(navigator.connection && navigator.connection.saveData) ||
    (navigator.hardwareConcurrency || 8) <= 4 ||
    (navigator.deviceMemory || 8) <= 4);

// ------------------------------------------------------------------------------------------------ skin micro-detail
// A small tileable height texture (soft mottling + fine pores), generated once in the browser (no download). The skin
// shader samples it tri-planar in object space (metres), so the detail has the same physical size everywhere and no
// UV seams; mip-mapping keeps it from shimmering when the face is small on screen.
function createDetailTexture(size = 128) {
  let seed = 1337;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const grid = (cells) => Array.from({ length: cells * cells }, random);
  const smooth = (t) => t * t * (3 - 2 * t);
  const sample = (values, cells, u, v) => {
    const x = u * cells;
    const y = v * cells;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = smooth(x - x0);
    const fy = smooth(y - y0);
    const at = (i, j) => values[(((j % cells) + cells) % cells) * cells + (((i % cells) + cells) % cells)];
    const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
    const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
    return top * (1 - fy) + bottom * fy;
  };
  const octaves = [[8, 0.45], [16, 0.3], [32, 0.25]].map(([cells, weight]) => ({ cells, weight, values: grid(cells) }));
  // pores: small dark dots at jittered positions on a 24 x 24 grid (tileable)
  const poreCells = 24;
  const pores = Array.from({ length: poreCells * poreCells }, () => [random(), random(), 0.25 + random() * 0.35]);
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j += 1) {
    for (let i = 0; i < size; i += 1) {
      const u = (i + 0.5) / size;
      const v = (j + 0.5) / size;
      let h = 0;
      for (const o of octaves) h += sample(o.values, o.cells, u, v) * o.weight;
      const px = u * poreCells;
      const py = v * poreCells;
      let pore = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const ci = Math.floor(px) + dx;
          const cj = Math.floor(py) + dy;
          const [ox, oy, r] = pores[(((cj % poreCells) + poreCells) % poreCells) * poreCells + (((ci % poreCells) + poreCells) % poreCells)];
          const d = Math.hypot(px - (ci + ox), py - (cj + oy));
          pore = Math.max(pore, 1 - Math.min(1, d / r));
        }
      }
      const value = Math.max(0, Math.min(1, h - pore * pore * 0.45));
      const o = (j * size + i) * 4;
      data[o] = data[o + 1] = data[o + 2] = Math.round(value * 255);
      data[o + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// ------------------------------------------------------------------------------------------------ shader patches
// x > uSplit (object space, metres) is the synthetic half; the change happens over ~2.4 cm, not along a hard line.
const COMMON = `
varying vec3 vObjPos;
varying vec3 vObjNormal;
uniform float uTime;
uniform float uSplit;
uniform vec3 uCyan;
uniform vec3 uViolet;
float twSide() { return smoothstep(uSplit - 0.012, uSplit + 0.012, vObjPos.x); }
float twFadeIn() { return smoothstep(${FADE_FROM.toFixed(3)}, ${FADE_TO.toFixed(3)}, vObjPos.y); }
// fine x/y grid on the head only (no depth axis: that drew contour curves), never on the clothing
float twGrid(float scale, float width) {
  vec2 g = abs(fract(vObjPos.xy * scale) - 0.5);
  return (1.0 - smoothstep(0.0, width, min(g.x, g.y))) * step(1.43, vObjPos.y);
}
float twBand() {
  float y = 1.69 - mod(uTime * 0.045, 0.42);
  return 1.0 - smoothstep(0.0, 0.014, abs(vObjPos.y - y));
}`;

// skin-only additions: tri-planar micro-detail (mottling, pores) and an oilier T-zone (forehead, nose, chin)
const SKIN_COMMON = `
uniform sampler2D uDetail;
float twDetail() {
  vec3 w = pow(abs(normalize(vObjNormal)), vec3(4.0));
  w /= (w.x + w.y + w.z);
  vec3 p = vObjPos * 55.0; // one tile = 18 mm
  return texture2D(uDetail, p.yz).r * w.x + texture2D(uDetail, p.xz).r * w.y + texture2D(uDetail, p.xy).r * w.z;
}
float twTZone() {
  float forehead = exp(-pow((vObjPos.y - 1.598) / 0.022, 2.0) - pow(vObjPos.x / 0.035, 2.0));
  float nose = exp(-pow((vObjPos.y - 1.522) / 0.026, 2.0) - pow(vObjPos.x / 0.012, 2.0));
  float chin = exp(-pow((vObjPos.y - 1.452) / 0.012, 2.0) - pow(vObjPos.x / 0.018, 2.0));
  return clamp(forehead + nose + chin * 0.6, 0.0, 1.0) * step(0.08, vObjPos.z);
}`;

// Efficient subsurface-scattering approximation for skin: per-channel "wrapped" diffuse lighting. Red light reaches
// further around the light/shadow edge than green and blue, as it does in real skin, which removes the hard grey
// terminator of plastic-looking materials. Only the skin's copy of the lighting code is changed.
const LAMBERT_LINE = 'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );';
const WRAPPED_LINE = `{
    float twNL = dot( geometryNormal, directLight.direction );
    vec3 twWrapW = vec3( 0.46, 0.2, 0.13 );
    vec3 twWrapped = clamp( ( vec3( twNL ) + twWrapW ) / ( 1.0 + twWrapW ), 0.0, 1.0 ) / ( 1.0 + twWrapW * 0.5 );
    reflectedLight.directDiffuse += twWrapped * directLight.color * BRDF_Lambert( material.diffuseContribution ) * ( 1.0 - F );
  }`;
const SKIN_LIGHTING = (() => {
  const chunk = THREE.ShaderChunk.lights_physical_pars_fragment;
  return chunk && chunk.includes(LAMBERT_LINE) ? chunk.replace(LAMBERT_LINE, WRAPPED_LINE) : null; // null: keep standard
})();

// How strongly each surface turns holographic, and how much of the real surface stays visible underneath.
// Restrained on purpose (tuned with scripts/render_fallback.py, which mirrors these values).
const SURFACE = {
  skin: { holo: '0.5', grid: '90.0', gridGlow: '0.08', scatter: true },
  hair: { holo: '0.5', grid: '90.0', gridGlow: '0.0', scatter: false },
  detail: { holo: '0.35', grid: '90.0', gridGlow: '0.0', scatter: false },
  iris: { holo: '0.2', grid: '90.0', gridGlow: '0.0', scatter: false },
  cloth: { holo: '0.45', grid: '60.0', gridGlow: '0.0', scatter: false },
};

const OBJECT_VARYINGS = (shader) =>
  shader.vertexShader
    .replace('#include <common>', '#include <common>\nvarying vec3 vObjPos;\nvarying vec3 vObjNormal;')
    .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjPos = position;\nvObjNormal = normal;');

function patch(material, uniforms, surface, key) {
  const s = SURFACE[surface];
  const skin = surface === 'skin';
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = OBJECT_VARYINGS(shader);
    let fragment = shader.fragmentShader.replace('#include <common>', `#include <common>\n${COMMON}${skin ? SKIN_COMMON : ''}`);
    if (skin && SKIN_LIGHTING) fragment = fragment.replace('#include <lights_physical_pars_fragment>', SKIN_LIGHTING);
    if (skin) {
      fragment = fragment
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
roughnessFactor = clamp(roughnessFactor * mix(1.0, 0.72, twTZone()) * (0.86 + 0.28 * twDetail()), 0.2, 1.0);`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
{
  // fine bump from the micro-detail height (screen-space derivatives; strength fades with distance via mip-mapping)
  float h = twDetail();
  vec3 dpx = dFdx(-vViewPosition);
  vec3 dpy = dFdy(-vViewPosition);
  float dhx = dFdx(h);
  float dhy = dFdy(h);
  vec3 r1 = cross(dpy, normal);
  vec3 r2 = cross(normal, dpx);
  float det = dot(dpx, r1);
  vec3 grad = sign(det) * (dhx * r1 + dhy * r2) * 0.0009;
  normal = normalize(abs(det) * normal - grad * (1.0 / max(abs(det), 1e-8)) * abs(det));
}`,
        );
    }
    fragment = fragment
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
${skin ? '  diffuseColor.rgb *= 0.95 + 0.1 * twDetail(); // subtle natural mottling' : ''}
{
  float side = twSide();
  float luma = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  // synthetic: the same surface, cooled into a deep blue-teal reconstruction that still shows its structure
  vec3 holo = mix(vec3(0.03, 0.06, 0.11), vec3(0.12, 0.27, 0.36), clamp(luma * 1.4, 0.0, 1.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, holo, side * ${s.holo});
}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  float side = twSide();
  float head = step(1.43, vObjPos.y);
  float grid = twGrid(${s.grid}, 0.03);
  float band = twBand() * head;
  float seam = (1.0 - smoothstep(0.0, 0.01, abs(vObjPos.x - uSplit))) * head;
  totalEmissiveRadiance += (uCyan * grid * ${s.gridGlow} + mix(uViolet, uCyan, 0.6) * band * 0.22) * side;
  totalEmissiveRadiance += mix(uCyan, uViolet, 0.35) * seam * 0.06;
  ${surface === 'iris' ? 'totalEmissiveRadiance += uCyan * side * 0.08;' : ''}
  ${s.scatter ? '// a little warm light scattered back out of the skin (authentic half only)\n  totalEmissiveRadiance += diffuseColor.rgb * vec3(0.9, 0.32, 0.22) * 0.035 * (1.0 - side);' : ''}
}`,
      )
      .replace(
        '#include <dithering_fragment>',
        `#include <dithering_fragment>
{
  float side = twSide();
  float rim = pow(1.0 - clamp(dot(normalize(normal), vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 2.6);
  gl_FragColor.rgb += mix(uCyan, uViolet, 0.3) * rim * 0.14 * side;
  ${surface === 'cloth' ? 'gl_FragColor.a *= twFadeIn(); // real transparency (material is transparent), not darkening' : ''}
}`,
      );
    shader.fragmentShader = fragment;
    if (skin) shader.uniforms.uDetail = uniforms.uDetail;
  };
  material.customProgramCacheKey = () => key;
}

// ------------------------------------------------------------------------------------------------ reconstruction layers
// The overlays share the face's position/normal buffers (deformed on the CPU), so every landmark, path and wireframe
// line moves, blinks and smiles exactly with the face. They sit 0.3-0.7 mm above the skin along the normal, which
// avoids z-fighting without visibly floating.
const OVERLAY_VERTEX = `
attribute float aPhase;
uniform float uSize;
uniform float uLift;
varying float vPhase;
varying vec3 vObjPos;
void main() {
  vPhase = aPhase;
  vObjPos = position;
  vec3 lifted = position + normal * uLift;
  vec4 mv = modelViewMatrix * vec4(lifted, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = uSize * (1.0 / -mv.z);
}`;

const POINT_FRAGMENT = `
uniform float uTime;
uniform float uSplit;
uniform vec3 uColor;
varying float vPhase;
varying vec3 vObjPos;
void main() {
  if (vObjPos.x < uSplit + 0.001) discard;
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  float twinkle = 0.7 + 0.3 * sin(uTime * 1.3 + vPhase * 6.2831);
  float core = 1.0 - smoothstep(0.12, 0.22, d);
  float halo = (1.0 - smoothstep(0.2, 0.5, d)) * 0.35;
  gl_FragColor = vec4(uColor, (core + halo) * twinkle * 0.9);
}`;

const LINE_FRAGMENT = `
uniform float uTime;
uniform float uSplit;
uniform vec3 uColor;
uniform float uOpacity;
varying vec3 vObjPos;
void main() {
  if (vObjPos.x < uSplit + 0.003 || vObjPos.y < 1.42) discard;
  float pulse = 0.55 + 0.45 * pow(0.5 + 0.5 * sin(vObjPos.y * 70.0 - uTime * 1.6), 6.0);
  gl_FragColor = vec4(uColor, uOpacity * pulse);
}`;

const PARTICLE_VERTEX = `
attribute float aPhase;
uniform float uTime;
varying float vAlpha;
void main() {
  vec3 p = position;
  float t = fract(aPhase + uTime * 0.022);
  p.y = 1.40 + t * 0.36;
  p.x += sin(uTime * 0.4 + aPhase * 12.0) * 0.006;
  vAlpha = smoothstep(0.0, 0.2, t) * (1.0 - smoothstep(0.7, 1.0, t));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = (1.5 + aPhase * 1.8) * (6.0 / -mv.z);
}`;

const PARTICLE_FRAGMENT = `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  gl_FragColor = vec4(uColor, vAlpha * (1.0 - d * 2.0) * 0.4);
}`;

const GLOW_FRAGMENT = `
uniform float uTime;
uniform vec3 uCyan;
uniform vec3 uViolet;
varying vec2 vUv;
void main() {
  vec2 c = vUv - 0.5;
  float d = length(c * vec2(1.0, 1.15));
  float pulse = 0.92 + 0.08 * sin(uTime * 0.5);
  vec3 color = mix(vec3(0.55, 0.45, 0.4), mix(uViolet, uCyan, 0.6), smoothstep(-0.25, 0.25, c.x));
  gl_FragColor = vec4(color, (1.0 - smoothstep(0.0, 0.5, d)) * 0.12 * pulse);
}`;

// A geometry that reuses the face's (CPU-deformed) position and normal buffers with its own index list.
function sharedGeometry(base, indices, phase) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', base.attributes.position);
  geometry.setAttribute('normal', base.attributes.normal);
  geometry.setAttribute('aPhase', phase);
  geometry.setIndex(indices);
  return geometry;
}

function buildLayers(baseMesh, uniforms, withParticles) {
  const base = baseMesh.geometry;
  const count = base.attributes.position.count;
  const phase = new THREE.Float32BufferAttribute(Float32Array.from({ length: count }, (_, i) => (i * 0.618034) % 1), 1);
  const landmarks = baseMesh.userData.landmarks;
  const pos = base.attributes.position;
  const created = [];

  // 1. tracking landmarks (anatomical points) plus a few evenly spaced points along the surface paths
  let pointGeometry = null;
  let pathGeometry = null;
  if (landmarks && Array.isArray(landmarks.index)) {
    const points = new Set(landmarks.index);
    const segments = [];
    (landmarks.paths || []).forEach((path) => {
      for (let i = 1; i < path.length; i += 1) {
        // skip the stretch along the face's centre line: it would only repeat the seam
        if (Math.max(pos.getX(path[i - 1]), pos.getX(path[i])) < 0.012) continue;
        segments.push(path[i - 1], path[i]);
      }
      for (let i = 6; i < path.length - 5; i += 8) points.add(path[i]);
    });
    pointGeometry = sharedGeometry(base, [...points], phase);
    pathGeometry = sharedGeometry(base, segments, phase);
    created.push(pointGeometry, pathGeometry);
  }

  // 2. fine reconstruction mesh: the edges of the original (pre-subdivision) face topology. Loop subdivision writes,
  //    for every original triangle, three corner triangles (original vertex first) before the centre ones, so the
  //    corner-to-midpoint edges of those triangles are exactly the original edges, split in half.
  const corner = baseMesh.userData.subdivision ? baseMesh.userData.subdivision.cornerTriangles : 0;
  const index = base.index.array;
  const seen = new Set();
  const wire = [];
  const addEdge = (a, b) => {
    const key = a < b ? a * count + b : b * count + a;
    if (seen.has(key)) return;
    seen.add(key);
    wire.push(a, b);
  };
  const triangles = corner || index.length / 3;
  for (let t = 0; t < triangles; t += 1) {
    const a = index[t * 3];
    const b = index[t * 3 + 1];
    const c = index[t * 3 + 2];
    if (pos.getX(a) < 0.008 || pos.getY(a) < 1.42) continue; // synthetic half of the head only
    if (corner) {
      addEdge(a, b);
      addEdge(a, c);
    } else {
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
    }
  }
  const wireGeometry = sharedGeometry(base, wire, phase);
  created.push(wireGeometry);

  const additive = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending };
  const lineMaterial = (opacity, lift, color) =>
    new THREE.ShaderMaterial({
      vertexShader: OVERLAY_VERTEX,
      fragmentShader: LINE_FRAGMENT,
      uniforms: { uTime: uniforms.uTime, uSplit: uniforms.uSplit, uSize: { value: 1 }, uLift: { value: lift }, uOpacity: { value: opacity }, uColor: { value: new THREE.Color(color) } },
      ...additive,
    });
  const layers = {
    wireGeometry,
    wireMaterial: lineMaterial(0.07, 0.0003, '#7ee8f5'),
    pointGeometry,
    pathGeometry,
    pointMaterial: pointGeometry
      ? new THREE.ShaderMaterial({
          vertexShader: OVERLAY_VERTEX,
          fragmentShader: POINT_FRAGMENT,
          uniforms: { uTime: uniforms.uTime, uSplit: uniforms.uSplit, uSize: { value: 10 }, uLift: { value: 0.0007 }, uColor: { value: new THREE.Color('#c8f7fc') } },
          ...additive,
        })
      : null,
    pathMaterial: pathGeometry ? lineMaterial(0.34, 0.0005, '#5fe3f0') : null,
    particleGeometry: null,
    particleMaterial: null,
    created,
  };

  if (withParticles) {
    // a few slow data particles beside the synthetic half
    const particles = [];
    const particlePhase = [];
    for (let i = 0; i < 28; i += 1) {
      particles.push(0.07 + (((i * 37) % 100) / 100) * 0.16, 1.42, -0.04 + (((i * 53) % 100) / 100) * 0.2);
      particlePhase.push((i * 0.381966) % 1);
    }
    const particleGeometry = new THREE.BufferGeometry();
    particleGeometry.setAttribute('position', new THREE.Float32BufferAttribute(particles, 3));
    particleGeometry.setAttribute('aPhase', new THREE.Float32BufferAttribute(particlePhase, 1));
    layers.particleGeometry = particleGeometry;
    layers.particleMaterial = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX,
      fragmentShader: PARTICLE_FRAGMENT,
      uniforms: { uTime: uniforms.uTime, uColor: { value: new THREE.Color('#7ee8f5') } },
      ...additive,
    });
    created.push(particleGeometry);
  }
  return layers;
}

// ------------------------------------------------------------------------------------------------ component
export default function RealisticHead({ reducedMotion = false, interactive = true }) {
  const gltf = useLoader(GLTFLoader, MODEL_URL);
  const gl = useThree((state) => state.gl);
  const pivot = useRef(null);
  const pointer = useRef({ x: 0, y: 0, at: 0 });
  const morphClock = useRef(0);
  const lite = LOW_POWER || reducedMotion;

  const uniforms = useMemo(
    () => ({
      uTime: { value: 0 },
      uSplit: { value: 0 }, // fixed: a moving split line made the seam and the overlays flicker
      uCyan: { value: CYAN.clone() },
      uViolet: { value: VIOLET.clone() },
      uDetail: { value: null },
    }),
    [],
  );

  const detail = useMemo(() => createDetailTexture(), []);
  useEffect(() => {
    uniforms.uDetail.value = detail;
    return () => detail.dispose();
  }, [detail, uniforms]);
  uniforms.uDetail.value = detail;

  // Soft studio reflections (skin sheen, eye catchlights). Built once, disposed on unmount.
  const environment = useMemo(() => {
    const generator = new THREE.PMREMGenerator(gl);
    const target = generator.fromScene(new RoomEnvironment(), 0.04);
    generator.dispose();
    return target;
  }, [gl]);

  const built = useMemo(() => {
    const created = [];
    const morphMeshes = new Set();
    let baseMesh = null;
    gltf.scene.traverse((node) => {
      if (!node.isMesh) return;
      const original = node.userData.originalMaterial || node.material;
      node.userData.originalMaterial = original;
      const name = original.name || '';
      let material;
      if (name === 'Skin') {
        baseMesh = node;
        material = new THREE.MeshPhysicalMaterial({
          map: original.map,
          normalMap: original.normalMap,
          normalScale: new THREE.Vector2(0.5, 0.5),
          vertexColors: Boolean(node.geometry.attributes.color), // regional skin tones from the build
          roughness: 0.56,
          metalness: 0,
          specularIntensity: 0.36,
          specularColor: new THREE.Color('#ffe8dc'),
          sheen: 0.18,
          sheenRoughness: 0.75,
          sheenColor: new THREE.Color('#ffc9b0'),
          envMap: environment.texture,
          envMapIntensity: 0.24,
        });
        patch(material, uniforms, 'skin', 'tw-head-skin-v6');
      } else if (name === 'Cornea') {
        material = new THREE.MeshPhysicalMaterial({
          color: '#ffffff',
          transparent: true,
          opacity: 0.1,
          roughness: 0.02,
          metalness: 0,
          clearcoat: 1,
          envMap: environment.texture,
          envMapIntensity: 2.4,
          depthWrite: false,
        });
      } else {
        material = original.clone();
        material.envMap = environment.texture;
        let surface = 'detail';
        if (name.startsWith('Hair')) {
          surface = 'hair';
          material.color = new THREE.Color('#5b4433'); // natural dark brown (the texture carries the strands)
          material.roughness = 0.5;
          material.envMapIntensity = 0.32;
          material.side = THREE.DoubleSide;
          material.alphaToCoverage = true; // soft strand edges with multisampling (no hard cut-out "wig" outline)
        } else if (name === 'Iris') {
          surface = 'iris';
          material.color = new THREE.Color('#8a6a3c'); // hazel
          material.roughness = 0.35;
          material.envMapIntensity = 0.6;
        } else if (name === 'Eye') {
          material.color = new THREE.Color('#ece4dc'); // natural, slightly warm sclera
          material.roughness = 0.28;
          material.envMapIntensity = 0.55;
        } else if (name.startsWith('Cloth')) {
          // charcoal ribbed high-neck top; its lower part fades out through alpha, so it must blend
          surface = 'cloth';
          material.roughness = 0.88;
          material.envMapIntensity = 0.12;
          material.normalScale = new THREE.Vector2(0.7, 0.7);
          material.transparent = true;
          material.depthWrite = true;
        } else {
          if (name.startsWith('Eyelash') || name.startsWith('Eyebrow')) material.alphaToCoverage = true;
          material.envMapIntensity = 0.2;
        }
        patch(material, uniforms, surface, `tw-head-${name}-v6`);
      }
      node.material = material;
      node.frustumCulled = false;
      created.push(material);
      checkGeometry(node);
      // blink / eye-look / micro-expression deformation runs on the CPU (see cpuMorph.js)
      const controller = takeOverMorphs(node);
      if (controller) morphMeshes.add(controller);
    });

    const layers = baseMesh ? buildLayers(baseMesh, uniforms, !lite) : null;
    return { created, morphs: [...morphMeshes], baseMesh, layers };
  }, [gltf, uniforms, environment, lite]);

  // Release everything created here; the loaded model and its textures stay in three.js's cache for reuse.
  useEffect(
    () => () => {
      built.morphs.forEach((morph) => morph.reset()); // cached geometry goes back to its rest pose
      built.created.forEach((material) => material.dispose());
      if (built.layers) {
        built.layers.created.forEach((geometry) => geometry.dispose());
        [built.layers.wireMaterial, built.layers.pointMaterial, built.layers.pathMaterial, built.layers.particleMaterial]
          .filter(Boolean)
          .forEach((material) => material.dispose());
      }
    },
    [built],
  );
  useEffect(() => () => environment.dispose(), [environment]);

  // the face's behaviour (blinks, gaze, micro-expressions, idle head motion); see faceAnimation.js
  const animator = useMemo(() => createFaceAnimator(), []);

  // Cursor (or finger) tracking; the pose eases back to rest 2.5 s after the last movement.
  useEffect(() => {
    if (!interactive || reducedMotion) return undefined;
    const onMove = (event) => {
      pointer.current = {
        x: (event.clientX / window.innerWidth) * 2 - 1,
        y: (event.clientY / window.innerHeight) * 2 - 1,
        at: performance.now(),
      };
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, [interactive, reducedMotion]);

  useFrame((state, delta) => {
    if (!pivot.current) return;
    const t = state.clock.elapsedTime;
    const flags = HEAD_FLAGS;
    uniforms.uTime.value = reducedMotion || !flags.scan ? 0 : t; // scan band + data layers
    if (reducedMotion) {
      pivot.current.rotation.set(0.01, 0, 0);
      return;
    }

    const idle = performance.now() - pointer.current.at > 2500;
    const pose = animator.step(t, Math.min(delta, 0.1), idle ? null : pointer.current, flags);

    pivot.current.rotation.set(pose.head.x, pose.head.y, pose.head.z);
    pivot.current.position.y = pose.head.lift;

    morphClock.current += delta;
    if (morphClock.current < MORPH_INTERVAL) return;
    morphClock.current = 0;
    for (const [name, value] of Object.entries(pose.morphs)) built.morphs.forEach((morph) => morph.set(name, value));
    // one CPU update, only for meshes whose weights changed (both halves are one mesh: always in sync)
    built.morphs.forEach((morph) => morph.apply());
  });

  const layers = built.layers;
  return (
    <group>
      {/* Cinematic portrait lighting, fixed while the head moves: large soft warm key on the authentic side, cool
          sky fill, restrained cyan rim and a faint violet accent on the synthetic side, a small frontal light for
          natural catchlights in both eyes. */}
      <directionalLight position={[-3.2, 2.2, 4]} intensity={1.6} color="#fff0e4" />
      <hemisphereLight args={['#cbd5e6', '#140e0b', 0.46]} />
      <directionalLight position={[3.6, 1.2, -2.6]} intensity={1.35} color="#2fd6e6" />
      <directionalLight position={[2.2, -1.4, 1.5]} intensity={0.3} color="#8b6cf6" />
      <pointLight position={[0.2, 0.4, 6]} intensity={0.5} distance={14} color="#ffffff" />

      <group ref={pivot}>
        <group scale={MODEL_SCALE} position={[0, -PIVOT_Y * MODEL_SCALE, 0]}>
          {/* soft atmospheric glow behind the head (warm on the human side, cyan-violet on the synthetic side) */}
          <mesh position={[0, 1.5, -0.2]} renderOrder={-1}>
            <planeGeometry args={[1.05, 0.95]} />
            <shaderMaterial
              transparent
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              uniforms={uniforms}
              vertexShader="varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }"
              fragmentShader={GLOW_FRAGMENT}
            />
          </mesh>

          <primitive object={gltf.scene} />
          {layers && (
            <>
              <lineSegments geometry={layers.wireGeometry} material={layers.wireMaterial} renderOrder={2} frustumCulled={false} />
              {layers.pathGeometry && (
                <lineSegments geometry={layers.pathGeometry} material={layers.pathMaterial} renderOrder={3} frustumCulled={false} />
              )}
              {layers.pointGeometry && (
                <points geometry={layers.pointGeometry} material={layers.pointMaterial} renderOrder={4} frustumCulled={false} />
              )}
              {layers.particleGeometry && (
                <points geometry={layers.particleGeometry} material={layers.particleMaterial} renderOrder={5} frustumCulled={false} />
              )}
            </>
          )}
        </group>
      </group>
    </group>
  );
}
