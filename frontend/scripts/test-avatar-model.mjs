// The landing avatar GLB must load with three.js's own GLTFLoader and contain what avatarScene.js relies on.
// Runs in Node: texture decoding is stubbed (no browser needed); geometry, skeleton and extras are real.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) =>
  String(url).startsWith('blob:') ? new Response(new Blob([new Uint8Array(4)])) : realFetch(url, opts);

const THREE = await import('three');
const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
const { AVATAR_URL } = await import('../src/components/avatarAsset.js');

test('avatar GLB loads with the skeleton, eyelid bones and blink data the page uses', async () => {
  const file = new URL(`../public${AVATAR_URL}`, import.meta.url);
  const data = readFileSync(file);
  assert.ok(data.length < 1.5 * 1024 * 1024, `model is ${data.length} bytes; keep it under 1.5 MB for phones`);
  const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  const gltf = await new GLTFLoader().parseAsync(buffer, '');
  const skinned = [];
  gltf.scene.traverse((o) => o.isSkinnedMesh && skinned.push(o));
  assert.deepEqual(skinned.map((m) => m.material.name).sort(), ['body', 'hair', 'head']);
  for (const m of skinned) assert.ok(m.material.map, `${m.material.name} has a colour texture`);
  assert.equal(skinned.find((m) => m.material.name === 'hair').material.alphaTest > 0, true);

  const blink = gltf.scene.userData.trustweave?.blink;
  assert.equal(Object.keys(blink).length, 2);
  for (const [name, { offset }] of Object.entries(blink)) {
    assert.ok(gltf.scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name)), `${name} bone exists`);
    const len = Math.hypot(...offset);
    assert.ok(len > 0.004 && len < 0.015, `${name} closes by ${len} m`);
  }
  // Facial-recognition mesh: a sparse landmark net on the synthetic half (x >= 0), on the face, valid edges.
  const face = gltf.scene.userData.trustweave?.faceMesh;
  const count = face.points.length / 3;
  assert.ok(count >= 40 && count <= 120, `${count} landmarks`);
  for (let i = 0; i < count; i += 1) {
    const [x, y] = [face.points[i * 3], face.points[i * 3 + 1]];
    assert.ok(x > -0.003 && y > 1.5 && y < 1.72, `landmark ${i} at x=${x}, y=${y}`);
  }
  assert.ok(face.edges.length % 2 === 0 && face.edges.every((i) => i >= 0 && i < count), 'edges reference landmarks');

  for (const name of ['Bip01 L Clavicle', 'Bip01 R Clavicle']) {
    assert.ok(gltf.scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name)), `${name} bone exists`);
  }

  // Head-and-shoulders framing in avatarScene.js assumes a standing adult, Y up, facing +Z.
  const box = new THREE.Box3();
  for (const m of skinned) {
    m.geometry.computeBoundingBox();
    box.union(m.geometry.boundingBox);
  }
  assert.ok(box.max.y > 1.65 && box.max.y < 1.85, `top of head at ${box.max.y} m`);
  const head = skinned.find((m) => m.material.name === 'head').geometry.boundingBox;
  assert.ok(head.max.z > 0.05 && Math.abs((head.min.x + head.max.x) / 2) < 0.01, 'face points to +Z and is centred on x = 0');

  // three.js skinning: rest pose must reproduce the stored vertices (no distortion), and the stored eyelid offset
  // must move the upper-lid vertices down by most of the measured gap (a real blink, not a guess).
  gltf.scene.updateMatrixWorld(true);
  const headMesh = skinned.find((m) => m.material.name === 'head');
  const pos = headMesh.geometry.getAttribute('position');
  const v = new THREE.Vector3();
  let worst = 0;
  for (let i = 0; i < pos.count; i += 7) {
    v.fromBufferAttribute(pos, i);
    const before = v.clone();
    headMesh.applyBoneTransform(i, v);
    worst = Math.max(worst, v.distanceTo(before));
  }
  assert.ok(worst < 1e-4, `rest pose moves vertices by ${worst} m`);

  const [lidName, { offset }] = Object.entries(blink)[0];
  const lid = gltf.scene.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(lidName));
  const lidIndex = headMesh.skeleton.bones.indexOf(lid);
  const skinIndex = headMesh.geometry.getAttribute('skinIndex');
  const skinWeight = headMesh.geometry.getAttribute('skinWeight');
  const lidVerts = [];
  for (let i = 0; i < pos.count; i += 1) {
    for (let k = 0; k < 4; k += 1) {
      if (skinIndex.getComponent(i, k) === lidIndex && skinWeight.getComponent(i, k) > 0.5) lidVerts.push(i);
    }
  }
  assert.ok(lidVerts.length >= 5, 'upper eyelid vertices found');
  const meanY = () => lidVerts.reduce((sum, i) => sum + headMesh.applyBoneTransform(i, v.fromBufferAttribute(pos, i)).y, 0) / lidVerts.length;
  const open = meanY();
  lid.position.add(new THREE.Vector3(...offset));
  gltf.scene.updateMatrixWorld(true);
  const drop = open - meanY();
  assert.ok(drop > 0.005 && drop < 0.012, `eyelid moves down ${drop} m when closed`);
});

test('studio HDRI: hashed name matches its content, decodes with three, small enough, CC0 attribution present', async () => {
  const { createHash } = await import('node:crypto');
  const { readFileSync, statSync } = await import('node:fs');
  const THREE = await import('three');
  const { HDRLoader } = await import('three/examples/jsm/loaders/HDRLoader.js');
  const { AVATAR_ENV_URL } = await import('../src/components/avatarAsset.js');
  const file = new URL(`../public${AVATAR_ENV_URL}`, import.meta.url);
  const bytes = readFileSync(file);
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 10);
  assert.match(AVATAR_ENV_URL, new RegExp(`studio\\.${hash}\\.hdr$`)); // cache busting stays honest
  assert.ok(statSync(file).size < 2 * 1024 * 1024, 'keep the HDRI small (1k)');
  const loader = new HDRLoader();
  loader.setDataType(THREE.FloatType);
  const { width, height, data } = loader.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.equal(width, 2 * height);
  assert.ok(data.every((v) => Number.isFinite(v) && v >= 0));
  const licence = readFileSync(new URL('../public/models/trustweave-avatar/LICENSE.txt', import.meta.url), 'utf8');
  assert.match(licence, /studio\.[0-9a-f]{10}\.hdr[\s\S]*Poly Haven[\s\S]*CC0/);
});
