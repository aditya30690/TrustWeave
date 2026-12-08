// CPU morph targets for the landing-page character.
//
// Why: three.js normally evaluates morph targets on the GPU (a float "morph texture" read in the vertex shader). The
// model data and three's own CPU evaluation (Mesh.getVertexPosition) were verified to be correct for every animation,
// yet the GPU path produced long stretched triangles from exactly the morphed meshes (head, hair, eyes) on the user's
// machine. Moving the few morphs we use (blink + eye look) to the CPU removes that path completely: the GPU then only
// draws plain static geometry, and the deformation is computed with the same formula three uses on the CPU.
//
// Cost: only vertices that any target actually moves are touched (eyelids, eyes: ~1-2k), and only when a weight
// changes. The position/normal buffers are partially re-uploaded (update ranges), no new allocations per frame.

const EPS = 1e-7;

/**
 * Takes over the morph targets of `mesh`: removes them from the geometry (so no GPU morphing happens) and returns a
 * controller. Idempotent: the baked data lives on geometry.userData, so re-running after a remount reuses it.
 */
export function takeOverMorphs(mesh) {
  const geometry = mesh.geometry;
  if (geometry.userData.cpuMorph) return makeController(mesh, geometry.userData.cpuMorph);

  const posTargets = geometry.morphAttributes.position;
  if (!posTargets || posTargets.length === 0) return null;
  const norTargets = geometry.morphAttributes.normal;
  const relative = geometry.morphTargetsRelative;
  const position = geometry.attributes.position;
  const normal = geometry.attributes.normal;
  const count = position.count;
  const basePos = Float32Array.from(position.array);
  const baseNor = normal ? Float32Array.from(normal.array) : null;

  // deltas per target (absolute targets converted to relative)
  const delta = (attr, base, i, k) => (relative ? attr.getComponent(i, k) : attr.getComponent(i, k) - base[i * 3 + k]);

  const affected = [];
  for (let i = 0; i < count; i += 1) {
    let moved = false;
    for (let t = 0; t < posTargets.length && !moved; t += 1) {
      for (let k = 0; k < 3; k += 1) {
        if (Math.abs(delta(posTargets[t], basePos, i, k)) > EPS) moved = true;
      }
    }
    if (moved) affected.push(i);
  }
  const n = affected.length;
  const posDeltas = posTargets.map((attr) => {
    const out = new Float32Array(n * 3);
    affected.forEach((i, j) => {
      for (let k = 0; k < 3; k += 1) out[j * 3 + k] = delta(attr, basePos, i, k);
    });
    return out;
  });
  const norDeltas =
    norTargets && baseNor
      ? norTargets.map((attr) => {
          const out = new Float32Array(n * 3);
          affected.forEach((i, j) => {
            for (let k = 0; k < 3; k += 1) out[j * 3 + k] = delta(attr, baseNor, i, k);
          });
          return out;
        })
      : null;

  const data = {
    affected: Int32Array.from(affected),
    first: n ? affected[0] : 0,
    last: n ? affected[n - 1] : -1,
    basePos,
    baseNor,
    posDeltas,
    norDeltas,
    names: { ...(mesh.morphTargetDictionary || {}) },
  };
  geometry.userData.cpuMorph = data;
  // no morph attributes left -> three compiles these materials without morph targets (no morph texture)
  geometry.morphAttributes = {};
  return makeController(mesh, data);
}

function makeController(mesh, data) {
  const geometry = mesh.geometry;
  const weights = new Float32Array(data.posDeltas.length);
  const applied = new Float32Array(data.posDeltas.length).fill(-1);
  // keep dictionary + influences on the mesh so callers can keep addressing morphs by name
  mesh.morphTargetDictionary = { ...data.names };
  mesh.morphTargetInfluences = Array.from(weights);

  function apply() {
    const influences = mesh.morphTargetInfluences;
    let changed = false;
    for (let t = 0; t < weights.length; t += 1) {
      const w = Math.min(1, Math.max(0, influences[t] || 0));
      weights[t] = w;
      if (Math.abs(w - applied[t]) > 1e-4) changed = true;
    }
    if (!changed || data.affected.length === 0) return false;
    applied.set(weights);
    write(geometry.attributes.position, data.basePos, data.posDeltas, false);
    if (data.norDeltas && geometry.attributes.normal) write(geometry.attributes.normal, data.baseNor, data.norDeltas, true);
    return true;
  }

  function write(attribute, base, deltas, normalize) {
    const out = attribute.array;
    const { affected } = data;
    for (let j = 0; j < affected.length; j += 1) {
      const o = affected[j] * 3;
      let x = base[o];
      let y = base[o + 1];
      let z = base[o + 2];
      for (let t = 0; t < deltas.length; t += 1) {
        const w = weights[t];
        if (w === 0) continue;
        const d = deltas[t];
        x += d[j * 3] * w;
        y += d[j * 3 + 1] * w;
        z += d[j * 3 + 2] * w;
      }
      if (normalize) {
        const len = Math.hypot(x, y, z) || 1;
        x /= len;
        y /= len;
        z /= len;
      }
      out[o] = x;
      out[o + 1] = y;
      out[o + 2] = z;
    }
    if (attribute.clearUpdateRanges) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(data.first * 3, (data.last - data.first + 1) * 3);
    }
    attribute.needsUpdate = true;
  }

  /** Restores the rest pose (used on unmount, so the cached geometry is clean for the next mount). */
  function reset() {
    mesh.morphTargetInfluences.fill(0);
    apply();
  }

  /** Sets one morph weight by name (applied on the next apply()). Unknown names are ignored. */
  function set(name, value) {
    const index = data.names[name];
    if (index !== undefined) mesh.morphTargetInfluences[index] = value;
  }

  return { apply, reset, set, data };
}
