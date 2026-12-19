// Landing-page 3D avatar (three.js, loaded only when WebGL is available; see AvatarHero.jsx).
//
// Model: Microsoft Rocketbox "Business_Female_04" (MIT), textured head with eyes, hair and shoulders, prepared by
// scripts/build_landing_avatar.py (about 0.85 MB). One half (the model's right, the viewer's left from the front)
// is the natural human; the other half is the same geometry re-rendered as a "synthetic reconstruction": cool tint,
// the actual face mesh as a wireframe and landmark points. The split is a clipping plane through the model's
// sagittal plane that turns with the model, so front, side and back views all show real geometry.
//
// Motion: slow 360° turn, drag (mouse / touch; vertical page scrolling stays possible on phones), blinking with the
// model's own eyelid bones (closing offsets measured at build time) and subtle breathing. With reduced motion the
// avatar stays still (drag still works). Rendering stops while the canvas is off screen or the tab is hidden.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const FRAME = { top: 1.82, bottom: 1.2, halfWidth: 0.27 }; // metres: head, neck and shoulders
const FOV = 20;
const AUTO_SPEED = 0.3; // rad/s, one turn in about 21 s
const RESUME_AFTER = 2.5; // s after a drag
const LOAD_TIMEOUT_MS = 25000;
const CYAN = new THREE.Color('#7dd3fc');

function dotTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.35, 'rgba(200,235,255,0.8)');
  grad.addColorStop(1, 'rgba(125,211,252,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Mounts the avatar into `host`. Calls onReady() after the first rendered frame and onFail(reason) if WebGL or the
 * model is unavailable. Returns a dispose function.
 */
export function mountAvatar(host, { modelUrl, reducedMotion = false, onReady, onFail }) {
  let disposed = false;
  let failed = false;
  const fail = (reason) => {
    if (disposed || failed) return;
    failed = true;
    onFail?.(reason);
  };

  const coarse = window.matchMedia?.('(pointer: coarse)').matches;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    fail('webgl');
    return () => {};
  }
  const lowPower = coarse && (navigator.hardwareConcurrency || 4) <= 4;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowPower ? 1.25 : coarse ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.localClippingEnabled = true;
  const canvas = renderer.domElement;
  canvas.className = 'avatar-hero__canvas';
  host.appendChild(canvas);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const envMap = pmrem.fromScene(room, 0.04).texture;
  room.dispose?.();
  scene.environment = envMap;
  scene.environmentIntensity = 0.45;

  // Studio lighting: warm soft key from the upper left, cool fill, cyan rim from behind.
  const key = new THREE.DirectionalLight('#fff1e6', 2.4);
  key.position.set(-1.4, 2.6, 2.2);
  const fill = new THREE.DirectionalLight('#dfe8ff', 0.55);
  fill.position.set(1.8, 1.4, 1.6);
  const rim = new THREE.DirectionalLight('#9be7ff', 1.6);
  rim.position.set(1.2, 2.2, -2.4);
  const rim2 = new THREE.DirectionalLight('#b9a6ff', 0.8);
  rim2.position.set(-1.6, 1.8, -2.0);
  scene.add(key, fill, rim, rim2, new THREE.HemisphereLight('#c9d4e6', '#1a1410', 0.35));

  const camera = new THREE.PerspectiveCamera(FOV, 0.8, 0.1, 20);
  const centreY = (FRAME.top + FRAME.bottom) / 2;
  const fit = (aspect) => {
    const t = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const dist = Math.max((FRAME.top - FRAME.bottom) / 2 / t, FRAME.halfWidth / (t * aspect));
    camera.aspect = aspect;
    camera.position.set(0, centreY + 0.02, dist);
    camera.lookAt(0, centreY, 0);
    camera.updateProjectionMatrix();
  };

  const pivot = new THREE.Group();
  scene.add(pivot);
  // Natural half keeps x < 0 (model space), synthetic half keeps x > 0. Planes are turned with the model each frame.
  const naturalPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  const syntheticPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);

  const owned = { geometries: new Set(), materials: new Set(), textures: new Set([envMap]) };
  let lids = [];
  let shoulders = [];
  let wireMaterial = null;
  let pointsMaterial = null;

  const resize = () => {
    const w = host.clientWidth;
    const h = host.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    fit(w / h);
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  // ---- interaction ----
  let yaw = 0;
  let velocity = 0;
  let dragging = false;
  let lastX = 0;
  let lastMoveT = 0;
  let resumeAt = 0;
  let autoBlend = reducedMotion ? 0 : 1;
  const clock = new THREE.Clock();
  const onDown = (e) => {
    dragging = true;
    lastX = e.clientX;
    lastMoveT = performance.now();
    velocity = 0;
    canvas.setPointerCapture?.(e.pointerId);
    canvas.classList.add('is-dragging');
  };
  const onMove = (e) => {
    if (!dragging) return;
    const now = performance.now();
    const dx = e.clientX - lastX;
    const delta = (dx / Math.max(host.clientWidth, 1)) * Math.PI * 1.6;
    yaw += delta;
    velocity = delta / Math.max((now - lastMoveT) / 1000, 1 / 120);
    lastX = e.clientX;
    lastMoveT = now;
  };
  const onUp = (e) => {
    if (!dragging) return;
    dragging = false;
    canvas.releasePointerCapture?.(e.pointerId);
    canvas.classList.remove('is-dragging');
    resumeAt = clock.elapsedTime + RESUME_AFTER;
    autoBlend = 0;
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);

  // ---- animation ----
  let nextBlink = 1.5 + Math.random() * 2;
  let blinkStart = -1;
  let first = true;
  const turnPlanes = () => {
    naturalPlane.normal.set(-1, 0, 0).applyQuaternion(pivot.quaternion);
    syntheticPlane.normal.set(1, 0, 0).applyQuaternion(pivot.quaternion);
  };
  const frame = () => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;
    if (!dragging) {
      velocity *= Math.exp(-dt * 3.5);
      yaw += velocity * dt;
      if (!reducedMotion && t >= resumeAt) {
        autoBlend = Math.min(1, autoBlend + dt * 0.6);
        yaw += AUTO_SPEED * autoBlend * dt;
      }
    }
    pivot.rotation.y = yaw;
    if (!reducedMotion) {
      const breath = Math.sin((t / 4.6) * Math.PI * 2);
      pivot.position.y = breath * 0.0012;
      for (const s of shoulders) s.bone.position.copy(s.rest).addScaledVector(s.up, (breath + 1) * 0.0009);
      if (wireMaterial) wireMaterial.opacity = 0.38 + 0.1 * Math.sin(t * 1.3);
    }
    // Blinks: ~150 ms, every 2.5-6 s, sometimes twice.
    if (blinkStart < 0 && t >= nextBlink) blinkStart = t;
    let amount = 0;
    if (blinkStart >= 0) {
      const p = (t - blinkStart) / 0.16;
      if (p >= 1) {
        blinkStart = -1;
        nextBlink = t + (Math.random() < 0.15 ? 0.25 : 2.5 + Math.random() * 3.5);
      } else {
        amount = Math.sin(p * Math.PI);
      }
    }
    for (const l of lids) l.bone.position.copy(l.rest).addScaledVector(l.offset, amount);
    pivot.updateMatrixWorld();
    turnPlanes();
    renderer.render(scene, camera);
    if (first) {
      first = false;
      onReady?.();
    }
  };

  // Run only while visible.
  let inView = true;
  let running = false;
  const update = () => {
    const should = !disposed && !failed && inView && document.visibilityState !== 'hidden' && pivot.children.length > 0;
    if (should && !running) {
      clock.getDelta();
      renderer.setAnimationLoop(frame);
      running = true;
    } else if (!should && running) {
      renderer.setAnimationLoop(null);
      running = false;
    }
  };
  const io = new IntersectionObserver((entries) => {
    inView = entries.some((e) => e.isIntersecting);
    update();
  });
  io.observe(host);
  document.addEventListener('visibilitychange', update);

  const onLost = (e) => {
    e.preventDefault();
    fail('context-lost');
  };
  canvas.addEventListener('webglcontextlost', onLost);

  // ---- model ----
  const timer = setTimeout(() => fail('timeout'), LOAD_TIMEOUT_MS);
  new GLTFLoader().load(
    modelUrl,
    (gltf) => {
      clearTimeout(timer);
      if (disposed || failed) return;
      const model = gltf.scene;
      const skinned = [];
      model.traverse((o) => {
        if (o.isSkinnedMesh) skinned.push(o);
      });
      if (!skinned.length) {
        fail('model');
        return;
      }
      const dot = dotTexture();
      owned.textures.add(dot);
      wireMaterial = new THREE.MeshBasicMaterial({
        color: CYAN, wireframe: true, transparent: true, opacity: 0.42, depthWrite: false,
        blending: THREE.AdditiveBlending, clippingPlanes: [syntheticPlane],
      });
      owned.materials.add(wireMaterial);

      for (const mesh of skinned) {
        mesh.frustumCulled = false;
        const natural = mesh.material;
        owned.geometries.add(mesh.geometry);
        owned.materials.add(natural);
        for (const k of ['map', 'normalMap', 'roughnessMap']) if (natural[k]) owned.textures.add(natural[k]);
        natural.clippingPlanes = [naturalPlane];
        if (natural.name === 'hair') {
          natural.alphaToCoverage = true;
          natural.side = THREE.DoubleSide;
        }
        if (natural.name === 'head') natural.envMapIntensity = 0.7;

        // Synthetic half: same surface, cooler and faintly self-lit, pushed back slightly so the wireframe wins.
        const synthetic = natural.clone();
        synthetic.clippingPlanes = [syntheticPlane];
        synthetic.color = new THREE.Color('#a9c9e8');
        synthetic.emissive = new THREE.Color('#0c2f4d');
        synthetic.emissiveIntensity = 0.8;
        synthetic.metalness = 0.15;
        synthetic.polygonOffset = true;
        synthetic.polygonOffsetFactor = 1;
        synthetic.polygonOffsetUnits = 1;
        owned.materials.add(synthetic);
        const twin = new THREE.SkinnedMesh(mesh.geometry, synthetic);
        twin.bind(mesh.skeleton, mesh.bindMatrix);
        twin.frustumCulled = false;
        mesh.parent.add(twin);

        if (natural.name === 'head') {
          const wire = new THREE.SkinnedMesh(mesh.geometry, wireMaterial);
          wire.bind(mesh.skeleton, mesh.bindMatrix);
          wire.frustumCulled = false;
          wire.renderOrder = 2;
          mesh.parent.add(wire);

          // Landmark points on the synthetic half (rest pose; the head itself does not move relative to the body).
          const pos = mesh.geometry.getAttribute('position');
          const nor = mesh.geometry.getAttribute('normal');
          const pts = [];
          for (let i = 0; i < pos.count; i += 3) {
            if (pos.getX(i) <= 0.004 || pos.getY(i) < 1.42) continue;
            pts.push(pos.getX(i) + nor.getX(i) * 0.0008, pos.getY(i) + nor.getY(i) * 0.0008, pos.getZ(i) + nor.getZ(i) * 0.0008);
          }
          const pg = new THREE.BufferGeometry();
          pg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
          pointsMaterial = new THREE.PointsMaterial({
            size: 0.0042, map: dot, color: '#e0f2fe', transparent: true, depthWrite: false,
            blending: THREE.AdditiveBlending, clippingPlanes: [syntheticPlane],
          });
          owned.geometries.add(pg);
          owned.materials.add(pointsMaterial);
          const points = new THREE.Points(pg, pointsMaterial);
          points.renderOrder = 3;
          model.add(points);
        }
      }

      model.updateMatrixWorld(true);
      const blink = model.userData?.trustweave?.blink || {};
      lids = Object.entries(blink)
        .map(([name, { offset }]) => {
          const bone = model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name));
          return bone && { bone, rest: bone.position.clone(), offset: new THREE.Vector3(...offset) };
        })
        .filter(Boolean);
      // Breathing: lift the clavicles a little along world "up", expressed in each bone's parent space.
      shoulders = ['Bip01 L Clavicle', 'Bip01 R Clavicle']
        .map((name) => model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(name)))
        .filter(Boolean)
        .map((bone) => {
          const inv = new THREE.Matrix3().setFromMatrix4(bone.parent.matrixWorld).invert();
          return { bone, rest: bone.position.clone(), up: new THREE.Vector3(0, 1, 0).applyMatrix3(inv).normalize() };
        });

      model.position.z = 0.02; // turn around the middle of the skull, not the feet
      pivot.add(model);
      if (reducedMotion) yaw = -0.35; // a still three-quarter view shows both halves and the face in depth
      update();
    },
    undefined,
    () => {
      clearTimeout(timer);
      fail('model');
    },
  );

  return () => {
    disposed = true;
    clearTimeout(timer);
    renderer.setAnimationLoop(null);
    ro.disconnect();
    io.disconnect();
    document.removeEventListener('visibilitychange', update);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('webglcontextlost', onLost);
    owned.geometries.forEach((g) => g.dispose());
    owned.materials.forEach((m) => m.dispose());
    owned.textures.forEach((t) => t.dispose());
    pmrem.dispose();
    renderer.dispose();
    canvas.remove();
  };
}
