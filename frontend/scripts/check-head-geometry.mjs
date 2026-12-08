// Validates the landing-page character without a browser: loads the GLB with the real three.js GLTFLoader, applies every
// animation (blink, eye look) on its own and combined through cpuMorph.js, compares against three's own morph maths and
// fails on any stretched triangle (> 5 cm). Usage: node scripts/check-head-geometry.mjs <stripped.glb>
// (strip images first with E:/TrustWave/temp/geomcheck/strip.py, Node has no image decoder).
import fs from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { takeOverMorphs } from '../src/components/cpuMorph.js';
const buf = fs.readFileSync(process.argv[2]);
const load = () => new Promise((res, rej) => new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res, rej));
const tests = [['all off', {}], ['blink both', { blink_left: 1, blink_right: 1 }], ['blink_left', { blink_left: 1 }], ['look_left .6', { look_left: 0.6 }],
  ['look_right .6', { look_right: 0.6 }], ['look_up .45', { look_up: 0.45 }], ['look_down .45', { look_down: 0.45 }],
  ['combined', { blink_left: 0.7, blink_right: 0.7, look_right: 0.5, look_down: 0.3 }],
  ['brow_raise', { brow_raise: 1 }], ['brow_furrow', { brow_furrow: 1 }], ['smile_hint', { smile_hint: 1 }],
  ['expressions+', { brow_raise: 0.6, smile_hint: 0.8, blink_left: 0.4, blink_right: 0.4, look_left: 0.4 }]];
const ref = await load(); const cpu = await load();
const meshes = (g) => { const a = []; g.scene.traverse((o) => o.isMesh && a.push(o)); return a; };
const R = meshes(ref.scene ? ref : ref); const C = meshes(cpu);
const ctl = C.map((m) => takeOverMorphs(m));
console.log('GPU morph attributes left:', C.filter((m) => Object.keys(m.geometry.morphAttributes).length).length,
  '| affected verts:', ctl.map((c, i) => c ? `${C[i].name}:${c.data.affected.length}` : null).filter(Boolean).join(' '));
let ok = true;
for (const [label, w] of tests) {
  let maxDiff = 0, worst = 0;
  R.forEach((r, mi) => {
    const c = C[mi];
    for (const m of [r, c]) if (m.morphTargetInfluences) { m.morphTargetInfluences.fill(0); for (const [k, v] of Object.entries(w)) if (k in m.morphTargetDictionary) m.morphTargetInfluences[m.morphTargetDictionary[k]] = v; }
    if (ctl[mi]) ctl[mi].apply();
    const p = c.geometry.attributes.position, v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) { r.getVertexPosition(i, v); maxDiff = Math.max(maxDiff, Math.abs(v.x - p.getX(i)), Math.abs(v.y - p.getY(i)), Math.abs(v.z - p.getZ(i))); }
    const idx = c.geometry.index.array, a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
    for (let i = 0; i < idx.length; i += 3) { a.fromBufferAttribute(p, idx[i]); b.fromBufferAttribute(p, idx[i+1]); d.fromBufferAttribute(p, idx[i+2]); worst = Math.max(worst, a.distanceTo(b), b.distanceTo(d), d.distanceTo(a)); }
  });
  const pass = maxDiff < 1e-5 && worst < 0.05; ok &&= pass;
  console.log(`${label.padEnd(14)} cpu-vs-three max diff ${maxDiff.toExponential(1)} m, longest edge ${(worst*100).toFixed(2)} cm ${pass ? 'PASS' : 'FAIL'}`);
}
ctl.forEach((c) => c && c.reset());
// tracking landmarks (mesh extras): valid vertex indices on the synthetic half, paths of connected neighbours
const skin = C.find((m) => m.userData && m.userData.landmarks);
if (skin) {
  const lm = skin.userData.landmarks;
  const p = skin.geometry.attributes.position;
  const badIndex = lm.index.filter((i) => !(i >= 0 && i < p.count) || p.getX(i) <= 0).length;
  let longest = 0;
  for (const path of lm.paths) for (let i = 1; i < path.length; i++) {
    const a = new THREE.Vector3().fromBufferAttribute(p, path[i - 1]); const b = new THREE.Vector3().fromBufferAttribute(p, path[i]);
    longest = Math.max(longest, a.distanceTo(b));
  }
  const pass = lm.names.length >= 16 && badIndex === 0 && lm.paths.length >= 20 && longest < 0.02; ok &&= pass;
  console.log(`landmarks      ${lm.names.length} points, ${lm.paths.length} surface paths, bad ${badIndex}, longest step ${(longest*1000).toFixed(1)} mm ${pass ? 'PASS' : 'FAIL'}`);
} else { ok = false; console.log('landmarks      missing FAIL'); }
console.log(ok ? 'ALL PASS' : 'FAILURES');
