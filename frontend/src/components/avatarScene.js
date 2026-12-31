// Landing-page 3D avatar (three.js, loaded only when WebGL is available; see AvatarHero.jsx).
//
// Model: Microsoft Rocketbox "Business_Female_04" (MIT), textured head with eyes, hair and shoulders, prepared by
// scripts/build_landing_avatar.py (about 0.85 MB). One half (the model's right, the viewer's left from the front)
// is the natural human; the other half is the same geometry re-rendered as a "synthetic reconstruction": cool tint
// and a sparse facial-recognition landmark mesh over the skin. The split is a clipping plane through the model's
// sagittal plane that turns with the model, so front, side and back views all show real geometry.
//
// Motion: slow 360° turn, drag (mouse / touch; vertical page scrolling stays possible on phones), blinking with the
// model's own eyelid bones (closing offsets measured at build time) and subtle breathing. With a mouse or trackpad
// the camera also drifts a few millimetres towards the pointer (damped parallax). With reduced motion the avatar
// stays still (drag still works). Rendering stops while the canvas is off screen or the tab is hidden.

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { damp, pointerOffset, strandNormalPixels } from './avatarDetail.js';

const FRAME = { top: 1.79, bottom: 1.32, halfWidth: 0.2 }; // metres: head, neck and shoulders (about 1.3x closer)
const FOV = 20;
const AUTO_SPEED = 0.3; // rad/s, one turn in about 21 s
const RESUME_AFTER = 2.5; // s after a drag
const LOAD_TIMEOUT_MS = 25000;
const PARALLAX = { x: 0.014, y: 0.008, rate: 3 }; // metres of camera drift at the edge of the hero (~0.6 deg); 1/s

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

// "Synthetic reconstruction" look for the manipulated half only (the natural half never gets this patch).
// Model-space cells give stable artifacts that rotate with the head: patchy skin-tone shifts (blending seams),
// compression-like block noise, slight desaturation, a faint reconstruction edge along the split and, during short
// glitch bursts, thin rows that slip sideways with a colour-channel shift. Subtle by design: no glow, no horror.
const FX_HEAD = `
uniform float uTime;
uniform float uGlitch;
varying vec3 vFxPos;
float fxHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
`;
const FX_VERTEX = `#include <skinning_vertex>
  vFxPos = position;
  float fxRow = floor(position.y * 70.0);
  float fxOn = step(0.86, fxHash(vec3(fxRow, floor(uTime * 9.0), 1.0))) * uGlitch;
  transformed.x += fxOn * 0.008 * (fxHash(vec3(fxRow, 2.0, 3.0)) - 0.35);`;
const FX_FRAGMENT = `#include <map_fragment>
  {
  #ifdef TW_SKIN
    vec3 cell = floor(vFxPos * 70.0);
    vec3 shift = mix(vec3(1.07, 0.96, 0.97), vec3(0.95, 1.0, 1.06), step(0.5, fxHash(cell + 11.0)));
    diffuseColor.rgb *= mix(vec3(1.0), shift, step(0.74, fxHash(cell)) * 0.85);
    diffuseColor.rgb += (fxHash(floor(vFxPos * 250.0)) - 0.5) * 0.03;
    float fxL = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(fxL), 0.18);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.85, 0.95), (1.0 - smoothstep(0.0, 0.003, abs(vFxPos.x))) * 0.35);
  #endif
    float fxBand = step(0.9, fxHash(vec3(floor(vFxPos.y * 160.0), floor(uTime * 14.0), 5.0))) * uGlitch;
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.brg * vec3(0.85, 1.0, 1.25), fxBand * 0.8);
  }`;

function manipulate(material, fx, skin) {
  material.defines = { ...(material.defines || {}), ...(skin ? { TW_SKIN: '' } : {}) };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = fx.uTime;
    shader.uniforms.uGlitch = fx.uGlitch;
    shader.vertexShader = FX_HEAD + shader.vertexShader.replace('#include <skinning_vertex>', FX_VERTEX);
    shader.fragmentShader = FX_HEAD + shader.fragmentShader.replace('#include <map_fragment>', FX_FRAGMENT);
  };
  material.customProgramCacheKey = () => (skin ? 'tw-synthetic-skin' : 'tw-synthetic');
}

/**
 * Mounts the avatar into `host`. Calls onReady() after the first rendered frame and onFail(reason) if WebGL or the
 * model is unavailable. Returns a dispose function.
 */
export function mountAvatar(host, { modelUrl, envUrl, reducedMotion = false, onReady, onFail }) {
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
    // 'default' lets the browser keep the GPU it already uses: asking for 'high-performance' can wake a laptop's
    // discrete GPU just for a decorative hero, which costs a start-up stall and battery.
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'default' });
  } catch {
    fail('webgl');
    return () => {};
  }
  const lowPower = coarse && (navigator.hardwareConcurrency || 4) <= 4;
  let pixelRatio = Math.min(window.devicePixelRatio || 1, lowPower ? 1.25 : coarse ? 1.5 : 2);
  renderer.setPixelRatio(pixelRatio);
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
  scene.environmentIntensity = 0.5;

  // Real studio HDRI (CC0 Poly Haven "Studio Small 08": front softboxes near eye level, neutral 6000 K) replaces the
  // procedural room once loaded, for more natural skin reflections. Its intensity was measured offline (three's
  // HDRLoader + ray-cast RoomEnvironment) so the camera-facing side of the face gets the same diffuse light as before:
  // 0.5 x 1.550 / 1.242 = 0.62. The room stays as the instant default and the fallback; low-power phones and
  // data-saver / 2G-3G connections keep it and never download the 1.5 MB file. Never shown as a background.
  const HDRI_ENV_INTENSITY = 0.62;
  let hdriTarget = null;
  const connection = navigator.connection || {};
  const saveData = connection.saveData || ['slow-2g', '2g', '3g'].includes(connection.effectiveType);
  const loadStudio = () => {
    if (!envUrl || lowPower || saveData) return;
    import('three/examples/jsm/loaders/HDRLoader.js')
      .then(({ HDRLoader }) => new HDRLoader().loadAsync(envUrl))
      .then((equirect) => {
        if (disposed || failed) {
          equirect.dispose();
          return;
        }
        equirect.mapping = THREE.EquirectangularReflectionMapping;
        hdriTarget = pmrem.fromEquirectangular(equirect);
        equirect.dispose();
        scene.environment = hdriTarget.texture;
        scene.environmentIntensity = HDRI_ENV_INTENSITY;
        envMap.dispose();
      })
      .catch(() => {}); // keep the procedural studio
  }; // called after the first frame, so the HDRI never competes with the model download

  // Studio lighting: warm soft key from the upper left, cool fill, cyan rim from behind.
  const key = new THREE.DirectionalLight('#fff1e6', 2.6);
  key.position.set(-1.4, 2.6, 2.2);
  key.target.position.set(0, 1.55, 0);
  scene.add(key.target);
  // Soft self-shadowing (jaw on neck, hair on face) on desktops and laptops; phones skip it to save power.
  renderer.shadowMap.enabled = !coarse;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  if (renderer.shadowMap.enabled) {
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    Object.assign(key.shadow.camera, { left: -0.32, right: 0.32, top: 0.32, bottom: -0.32, near: 1, far: 6 });
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.015;
    key.shadow.radius = 4;
  }
  const fill = new THREE.DirectionalLight('#dfe8ff', 0.55);
  fill.position.set(1.8, 1.4, 1.6);
  const rim = new THREE.DirectionalLight('#9be7ff', 1.6);
  rim.position.set(1.2, 2.2, -2.4);
  const rim2 = new THREE.DirectionalLight('#b9a6ff', 0.8);
  rim2.position.set(-1.6, 1.8, -2.0);
  scene.add(key, fill, rim, rim2, new THREE.HemisphereLight('#c9d4e6', '#1a1410', 0.35));

  const camera = new THREE.PerspectiveCamera(FOV, 0.8, 0.1, 20);
  const centreY = (FRAME.top + FRAME.bottom) / 2;
  const cameraBase = new THREE.Vector3();
  const fit = (aspect) => {
    const t = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const dist = Math.max((FRAME.top - FRAME.bottom) / 2 / t, FRAME.halfWidth / (t * aspect));
    camera.aspect = aspect;
    cameraBase.set(0, centreY + 0.02, dist);
    camera.position.copy(cameraBase);
    camera.lookAt(0, centreY, 0);
    camera.updateProjectionMatrix();
  };

  const pivot = new THREE.Group();
  scene.add(pivot);
  // Natural half keeps x < 0 (model space), synthetic half keeps x > 0. Planes are turned with the model each frame.
  const naturalPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  const syntheticPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
  const overlayPlane = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0.002);

  const owned = { geometries: new Set(), materials: new Set(), textures: new Set([envMap]) };
  let lids = [];
  let shoulders = [];
  let wireMaterial = null;
  let pointsMaterial = null;
  const fx = { uTime: { value: 0 }, uGlitch: { value: 0 } };
  let nextGlitch = 2.5;
  let glitchStart = -10;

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

  // Parallax: only with a fine pointer (mouse, trackpad) and without reduced motion. Reads the pointer position only;
  // the camera moves in the render loop, so nothing runs while the hero is off screen.
  const parallax = !reducedMotion && Boolean(window.matchMedia?.('(pointer: fine)').matches);
  const look = { x: 0, y: 0, tx: 0, ty: 0 };
  const onPointer = (e) => {
    if (dragging) return;
    const o = pointerOffset(e.clientX, e.clientY, host.getBoundingClientRect());
    look.tx = o.x;
    look.ty = o.y;
  };
  const onLeave = () => {
    look.tx = 0;
    look.ty = 0;
  };
  if (parallax) {
    window.addEventListener('pointermove', onPointer, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    window.addEventListener('blur', onLeave);
  }

  // ---- adaptive resolution ----
  // Slow GPUs (integrated laptop graphics at 2x pixel density, older phones) get a lower render resolution instead
  // of a stuttering page: after a warm-up, if the average frame interval over 90 frames is above 24 ms (below
  // ~42 fps), the pixel ratio drops by 0.25, down to 1. It never goes back up during the visit.
  let sampleStart = 0;
  let samples = -30; // skip the first frames (shader compilation, texture upload)
  const resetSampling = () => { samples = -30; };
  const adapt = () => {
    if (pixelRatio <= 1) return;
    samples += 1;
    if (samples === 0) sampleStart = performance.now();
    if (samples < 90) return;
    const mean = (performance.now() - sampleStart) / samples;
    if (mean > 24) {
      pixelRatio = Math.max(1, pixelRatio - 0.25);
      renderer.setPixelRatio(pixelRatio);
    }
    resetSampling();
  };

  // ---- animation ----
  let nextBlink = 1.5 + Math.random() * 2;
  let blinkStart = -1;
  let first = true;
  const turnPlanes = () => {
    naturalPlane.normal.set(-1, 0, 0).applyQuaternion(pivot.quaternion);
    syntheticPlane.normal.set(1, 0, 0).applyQuaternion(pivot.quaternion);
    overlayPlane.normal.copy(syntheticPlane.normal);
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
      if (wireMaterial) wireMaterial.opacity = 0.5 + 0.08 * Math.sin(t * 1.3);
      // Controlled glitch: a 0.22 s burst every 3.5-6.5 s (never with reduced motion).
      if (t >= nextGlitch) {
        glitchStart = t;
        nextGlitch = t + 3.5 + Math.random() * 3;
      }
      const gp = (t - glitchStart) / 0.22;
      fx.uGlitch.value = gp >= 0 && gp < 1 ? Math.sin(gp * Math.PI) : 0;
      fx.uTime.value = t;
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
    if (parallax) {
      look.x = damp(look.x, look.tx, PARALLAX.rate, dt);
      look.y = damp(look.y, look.ty, PARALLAX.rate, dt);
      camera.position.set(cameraBase.x + look.x * PARALLAX.x, cameraBase.y + look.y * PARALLAX.y, cameraBase.z);
      camera.lookAt(0, centreY, 0);
    }
    pivot.updateMatrixWorld();
    turnPlanes();
    renderer.render(scene, camera);
    if (first) {
      first = false;
      onReady?.();
      loadStudio();
    }
    adapt();
  };

  // Run only while visible.
  let inView = true;
  let running = false;
  const update = () => {
    const should = !disposed && !failed && inView && document.visibilityState !== 'hidden' && pivot.children.length > 0;
    if (should && !running) {
      clock.getDelta();
      resetSampling(); // a pause (scrolled away, hidden tab) must not count as slow frames
      renderer.setAnimationLoop(frame);
      running = true;
    } else if (!should && running) {
      renderer.setAnimationLoop(null);
      running = false;
    }
  };
  // Without IntersectionObserver (older browsers, some web views) the avatar simply always counts as visible.
  const io = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => {
      inView = entries.some((e) => e.isIntersecting);
      update();
    })
    : null;
  io?.observe(host);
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
      const hairNormal = () => {
        const size = 256;
        const texture = new THREE.DataTexture(strandNormalPixels(size), size, size, THREE.RGBAFormat);
        texture.colorSpace = THREE.NoColorSpace; // vectors, not colours
        texture.wrapS = THREE.RepeatWrapping;
        texture.wrapT = THREE.RepeatWrapping;
        texture.repeat.set(4, 1); // hair texture is 1024 x 512: about one strand per 2 texels across, tiles along
        texture.generateMipmaps = true; // mipmaps fade the relief with distance instead of letting it sparkle
        texture.minFilter = THREE.LinearMipmapLinearFilter;
        texture.magFilter = THREE.LinearFilter;
        texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
        texture.needsUpdate = true;
        owned.textures.add(texture);
        return texture;
      };
      const castShadows = renderer.shadowMap.enabled;
      const addTwin = (source, material, order = 0) => {
        const twin = new THREE.SkinnedMesh(source.geometry, material);
        twin.bind(source.skeleton, source.bindMatrix);
        twin.frustumCulled = false;
        twin.renderOrder = order;
        twin.castShadow = castShadows && !material.transparent;
        twin.receiveShadow = castShadows;
        source.parent.add(twin);
        owned.materials.add(material);
        return twin;
      };

      for (const mesh of skinned) {
        mesh.frustumCulled = false;
        let natural = mesh.material;
        owned.geometries.add(mesh.geometry);
        owned.materials.add(natural);
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap']) if (natural[k]) owned.textures.add(natural[k]);
        if (natural.name === 'head') {
          // Skin: soft sheen for the fine facial fuzz and a slightly softer highlight (no extra textures).
          const skin = new THREE.MeshPhysicalMaterial({
            name: 'head', map: natural.map, normalMap: natural.normalMap, roughnessMap: natural.roughnessMap,
            metalness: 0, roughness: 1, sheen: 0.35, sheenColor: new THREE.Color('#ffc9b0'), sheenRoughness: 0.6,
            envMapIntensity: 0.55,
          });
          skin.normalScale.set(0.8, 0.8);
          natural.dispose();
          natural = skin;
          mesh.material = skin;
          owned.materials.add(skin);
        }
        if (natural.name === 'hair' && !natural.normalMap) {
          // The hair cards ship without a normal map: add generated strand relief so light catches strands.
          natural.normalMap = hairNormal();
          natural.normalScale.set(0.5, 0.5);
          natural.needsUpdate = true;
        }
        natural.clippingPlanes = [naturalPlane];
        mesh.castShadow = castShadows;
        mesh.receiveShadow = castShadows;

        // Synthetic half: same surface with a cool, slightly self-lit cast; the skin texture stays visible.
        const synthetic = natural.clone();
        synthetic.clippingPlanes = [syntheticPlane];
        synthetic.color = new THREE.Color('#d6e2ee');
        synthetic.emissive = new THREE.Color('#061a2e');
        synthetic.emissiveIntensity = 0.25;
        if (synthetic.normalScale) synthetic.normalScale.set(0.3, 0.3); // over-smoothed, "generated" skin
        manipulate(synthetic, fx, natural.name !== 'hair');
        synthetic.polygonOffset = true;
        synthetic.polygonOffsetFactor = 1;
        synthetic.polygonOffsetUnits = 1;
        addTwin(mesh, synthetic);

        if (natural.name === 'hair') {
          synthetic.normalScale.set(0.15, 0.15); // the "generated" half: smoother, fewer distinct strands
          // Hair cards in two passes: solid core (alpha test) + soft blended strand edges without depth writes.
          natural.alphaTest = 0.5;
          natural.side = THREE.DoubleSide;
          synthetic.alphaTest = 0.5;
          synthetic.side = THREE.DoubleSide;
          for (const solid of [natural, synthetic]) {
            const soft = solid.clone();
            soft.alphaTest = 0.04;
            soft.transparent = true;
            soft.depthWrite = false;
            // Material.clone() copies clipping planes; use the shared planes that turn with the model.
            soft.clippingPlanes = [solid === natural ? naturalPlane : syntheticPlane];
            if (solid === synthetic) manipulate(soft, fx, false); // clone() does not copy the shader patch
            addTwin(mesh, soft, 1);
          }
        }
      }

      // Facial-recognition mesh: evenly spaced landmarks on visible facial skin of the synthetic half, measured at
      // build time (scene extras). Thin lines and small dots, depth-tested so they never show through the head.
      const face = model.userData?.trustweave?.faceMesh;
      if (face?.points?.length && face?.edges?.length) {
        const fg = new THREE.BufferGeometry();
        fg.setAttribute('position', new THREE.Float32BufferAttribute(face.points, 3));
        fg.setIndex(face.edges);
        const lineMaterial = new THREE.LineBasicMaterial({
          color: '#67e8f9', transparent: true, opacity: 0.55, depthWrite: false, clippingPlanes: [overlayPlane],
        });
        const lines = new THREE.LineSegments(fg, lineMaterial);
        lines.renderOrder = 2;
        const pointsGeometry = new THREE.BufferGeometry();
        pointsGeometry.setAttribute('position', fg.getAttribute('position'));
        pointsMaterial = new THREE.PointsMaterial({
          size: 0.0045, map: dot, color: '#cffafe', transparent: true, depthWrite: false,
          blending: THREE.AdditiveBlending, clippingPlanes: [overlayPlane],
        });
        const points = new THREE.Points(pointsGeometry, pointsMaterial);
        points.renderOrder = 3;
        owned.geometries.add(fg);
        owned.geometries.add(pointsGeometry);
        owned.materials.add(lineMaterial);
        owned.materials.add(pointsMaterial);
        wireMaterial = lineMaterial;
        model.add(lines, points);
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
    io?.disconnect();
    window.removeEventListener('pointermove', onPointer);
    document.documentElement.removeEventListener('pointerleave', onLeave);
    window.removeEventListener('blur', onLeave);
    document.removeEventListener('visibilitychange', update);
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointermove', onMove);
    canvas.removeEventListener('pointerup', onUp);
    canvas.removeEventListener('pointercancel', onUp);
    canvas.removeEventListener('webglcontextlost', onLost);
    owned.geometries.forEach((g) => g.dispose());
    owned.materials.forEach((m) => m.dispose());
    owned.textures.forEach((t) => t.dispose());
    hdriTarget?.dispose();
    pmrem.dispose();
    renderer.dispose();
    canvas.remove();
  };
}
