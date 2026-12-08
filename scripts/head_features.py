"""
Anatomical features for the landing-page head (used by build_landing_head.py). Everything is derived from the CC0
MakeHuman source itself, so it always matches the geometry:

  landmarks(...)          ~30 facial tracking landmarks (brows, eye corners/lids, nose, lips, mouth corners, cheekbones,
                          jaw, chin, forehead). Located from the source's own shape-morph displacements (e.g. the mouth
                          corners are the vertices that "face_mouth_width_incr" moves most), from the eyebrow mesh and
                          from the blink morphs - not hand-placed guesses.
  surface_paths(...)      landmark-to-landmark connections as shortest paths over the skin mesh (Dijkstra on the mesh
                          edges), so the tracking lines lie ON the face and deform with it (they are vertex indices).
  expression_targets(...) small procedural morph targets for micro-expressions: brow_raise, brow_furrow, smile_hint.
                          Smooth Gaussian fields of at most ~2-3 mm, applied identically to skin, eyebrows and lashes.
  skin_tint(...)          per-vertex RGB multipliers: natural redness (nose, cheeks, ears, lips), slightly cooler
                          under-eyes, and a hair-coloured scalp tint under and along the hairline (no white scalp gaps).

Coordinates: metres, +y up, +z towards the camera, +x = the model's left = the viewer's right (the synthetic half).
"""
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra
from scipy.spatial import cKDTree


def _gauss(r2, sigma):
    return np.exp(-r2 / (2.0 * sigma * sigma))


def _smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def landmarks(pos, deltas, eyebrow_pos, eye_pos):
    """3D landmark positions on the synthetic side (x >= 0). `deltas`: name -> (N,3) morph displacement of `pos`."""
    side = pos[:, 0] > 0.002
    front = pos[:, 2] > 0.06

    def peak(name, mask):
        d = np.linalg.norm(deltas[name], axis=1)
        idx = np.where(mask)[0]
        return pos[idx[np.argmax(d[idx])]]

    def surface(x, y):
        """Front-most skin point near (x, y)."""
        near = np.where((np.abs(pos[:, 0] - x) < 0.004) & (np.abs(pos[:, 1] - y) < 0.004) & front)[0]
        return pos[near[np.argmax(pos[near, 2])]]

    out = {}
    lips = np.linalg.norm(deltas["face_lips_incr"], axis=1)
    lip_zone = np.where((lips > 0.5 * lips.max()) & (np.abs(pos[:, 0] - 0.007) < 0.003) & front)[0]
    out["upper_lip"] = pos[lip_zone[np.argmax(pos[lip_zone, 1])]]
    out["lower_lip"] = pos[lip_zone[np.argmin(pos[lip_zone, 1])]]
    out["mouth_corner"] = peak("face_mouth_width_incr", side & front)
    out["nose_tip"] = surface(0.007, peak("face_nose_length_incr", front)[1])
    out["nose_wing"] = peak("face_nose_width_incr", side & front)
    out["nose_bridge"] = surface(0.007, 1.548)
    out["chin"] = surface(0.007, peak("face_chin_incr", front)[1])
    out["jaw"] = peak("face_jaw_width_incr", side)
    out["cheekbone"] = peak("face_cheekbones_incr", side)
    out["forehead"] = surface(0.007, 1.605)
    out["temple"] = surface(0.060, 1.580) if ((np.abs(pos[:, 0] - 0.060) < 0.004) & (np.abs(pos[:, 1] - 1.58) < 0.004) & front).any() else surface(0.055, 1.58)

    blink = np.linalg.norm(deltas["blink_left"], axis=1)
    lid = np.where(blink > 0.15 * blink.max())[0]
    out["eye_top"] = pos[lid[np.argmax(blink[lid])]]
    out["eye_inner"] = pos[lid[np.argmin(pos[lid, 0])]]
    out["eye_outer"] = pos[lid[np.argmax(pos[lid, 0])]]
    eye = eye_pos[eye_pos[:, 0] > 0]
    out["eye_bottom"] = surface(float(eye[:, 0].mean()), float(eye[:, 1].min()) + 0.001)

    brow = eyebrow_pos[eyebrow_pos[:, 0] > 0]
    order = np.argsort(brow[:, 0])
    k = max(3, len(order) // 8)
    for name, part in (("brow_inner", order[:k]), ("brow_mid", order[len(order) // 2 - k // 2:len(order) // 2 + k // 2 + 1]),
                       ("brow_outer", order[-k:])):
        c = brow[part].mean(0)
        out[name] = surface(float(c[0]), float(c[1]))
    return out


# Contours of a face-tracking mesh (all on the synthetic half).
EDGES = [
    ("brow_inner", "brow_mid"), ("brow_mid", "brow_outer"),
    ("eye_inner", "eye_top"), ("eye_top", "eye_outer"), ("eye_outer", "eye_bottom"), ("eye_bottom", "eye_inner"),
    ("nose_bridge", "nose_tip"), ("nose_tip", "nose_wing"), ("nose_bridge", "eye_inner"),
    ("upper_lip", "mouth_corner"), ("mouth_corner", "lower_lip"), ("nose_wing", "upper_lip"),
    ("lower_lip", "chin"), ("chin", "jaw"), ("jaw", "cheekbone"), ("cheekbone", "temple"), ("temple", "brow_outer"),
    ("cheekbone", "eye_outer"), ("cheekbone", "nose_wing"), ("mouth_corner", "jaw"), ("mouth_corner", "cheekbone"),
    ("forehead", "brow_inner"), ("forehead", "temple"), ("brow_inner", "nose_bridge"),
]


def snap(pos, points, mask=None):
    """Nearest vertex index for every landmark (optionally among `mask` vertices only)."""
    idx = np.arange(len(pos)) if mask is None else np.where(mask)[0]
    tree = cKDTree(pos[idx])
    return {name: int(idx[tree.query(p)[1]]) for name, p in points.items()}


def surface_paths(pos, tri, index_of):
    """Shortest paths over the mesh between connected landmarks -> list of vertex-index polylines."""
    e = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
    w = np.linalg.norm(pos[e[:, 0]] - pos[e[:, 1]], axis=1)
    n = len(pos)
    graph = coo_matrix((np.concatenate([w, w]), (np.concatenate([e[:, 0], e[:, 1]]), np.concatenate([e[:, 1], e[:, 0]]))),
                       shape=(n, n)).tocsr()
    paths = []
    for a, b in EDGES:
        start, goal = index_of[a], index_of[b]
        _, pred = dijkstra(graph, indices=start, return_predecessors=True)
        path = [goal]
        while path[-1] != start and pred[path[-1]] >= 0:
            path.append(int(pred[path[-1]]))
        if path[-1] == start:
            paths.append([int(i) for i in reversed(path)])
    return paths


def expression_targets(pos, marks):
    """Micro-expression morph deltas for any mesh of the head (skin, eyebrows, lashes), symmetric on both halves."""
    out = {}
    x = pos[:, 0]
    ax = np.abs(x)
    sgn = np.where(x >= 0, 1.0, -1.0)
    y = pos[:, 1]
    z = pos[:, 2]

    def field(centre, sx, sy, sz=0.03):
        cx, cy, cz = centre
        g = _gauss((ax - abs(cx)) ** 2 / (sx / sy) ** 2 + (y - cy) ** 2, sy) * _gauss((z - cz) ** 2, sz)
        # smooth cut-off of the Gaussian tail at 1 %: the morph then only touches the vertices it visibly moves
        return np.clip((g - 0.01) / 0.99, 0.0, 1.0)

    lid_top = marks["eye_top"][1]
    above_eye = _smoothstep(lid_top + 0.002, lid_top + 0.010, y)  # the eyelids and eyes themselves never move

    w = field(marks["brow_mid"], 0.030, 0.020) * above_eye
    out["brow_raise"] = np.stack([np.zeros_like(x), 0.0028 * w, -0.0003 * w], 1)

    w = field(marks["brow_inner"], 0.014, 0.012) * above_eye
    out["brow_furrow"] = np.stack([-sgn * 0.0012 * w, -0.0010 * w, 0.0002 * w], 1)

    w_mouth = field(marks["mouth_corner"], 0.014, 0.011)
    w_cheek = field(marks["cheekbone"] * np.array([0.85, 1.0, 1.0]) + np.array([0.0, -0.012, 0.01]), 0.020, 0.014)
    out["smile_hint"] = (np.stack([sgn * 0.0008 * w_mouth, 0.0015 * w_mouth, -0.0005 * w_mouth], 1)
                         + np.stack([np.zeros_like(x), 0.0009 * w_cheek, 0.0004 * w_cheek], 1))
    return out


def skin_tint(pos, marks, hair_pos):
    """RGB multipliers (linear, ~0.3..1) per skin vertex."""
    x, y, z = pos[:, 0], pos[:, 1], pos[:, 2]
    ax = np.abs(x)
    tint = np.ones((len(pos), 3))

    def zone(c, s, factor):
        r2 = (ax - abs(c[0])) ** 2 + (y - c[1]) ** 2 + (z - c[2]) ** 2
        w = _gauss(r2, s)[:, None]
        tint[:] *= 1.0 - w * (1.0 - np.asarray(factor))

    zone(marks["nose_tip"], 0.010, (1.0, 0.90, 0.88))    # warmer nose tip
    zone(marks["nose_wing"], 0.008, (1.0, 0.92, 0.90))
    zone(marks["cheekbone"] + np.array([-0.012, -0.012, 0.015]), 0.018, (1.0, 0.92, 0.90))  # cheeks
    zone(marks["mouth_corner"] + np.array([-0.0235, -0.007, 0.01]), 0.012, (0.98, 0.90, 0.90))  # around the lips
    zone(marks["chin"], 0.012, (1.0, 0.95, 0.94))
    zone(marks["eye_bottom"] + np.array([0.0, -0.006, 0.0]), 0.008, (0.93, 0.92, 0.96))  # slightly cooler under-eyes
    ears = (ax > 0.065) & (y > 1.50) & (y < 1.58) & (z < 0.06)
    tint[ears] *= np.array([1.0, 0.88, 0.86])

    # scalp under the hair: hair-coloured, fading out over ~1 cm with a little irregularity (natural hairline)
    d, _ = cKDTree(hair_pos).query(pos)
    rng = np.random.default_rng(7)
    jitter = rng.normal(0.0, 0.0015, len(pos))
    under = _smoothstep(0.012, 0.002, d + jitter) * _smoothstep(1.575, 1.600, y + 0.02 * (z < 0.02))
    hair_rgb = np.array([0.34, 0.25, 0.19])
    under = under * 0.7  # a soft shadowed hairline, not painted-on hair
    tint = tint * (1 - under[:, None]) + hair_rgb[None, :] * under[:, None]
    return np.clip(tint, 0.0, 1.0)


# ---------------------------------------------------------------------------------------------- subdivision
def loop_subdivide(arrays, tri, weld_decimals=6):
    """One step of Loop subdivision for a triangle mesh with UV seams and open boundaries.

    arrays[0] = positions (smoothed with Loop's rules, computed on the position-welded mesh so duplicated seam
    vertices stay together and no crack opens); every other array (normals, UVs, morph deltas, ...) is interpolated
    linearly (edge midpoints), which keeps UV seams exact and morph targets consistent. Boundary edges (eye openings,
    mouth, neck cut) use the cubic B-spline boundary rule, so openings keep their shape instead of shrinking.
    Returns (new_arrays, new_tri).
    """
    pos = arrays[0]
    n = len(pos)
    tri = np.asarray(tri, np.int64)
    key = np.round(pos, weld_decimals)
    _, weld, inverse = np.unique(key, axis=0, return_index=True, return_inverse=True)
    inverse = inverse.reshape(-1)
    wpos = pos[weld]
    wtri = inverse[tri]
    m = len(wpos)

    e = np.concatenate([wtri[:, [0, 1]], wtri[:, [1, 2]], wtri[:, [2, 0]]])
    opp = np.concatenate([wtri[:, 2], wtri[:, 0], wtri[:, 1]])
    ekey = np.sort(e, axis=1)
    uniq, einv, ecount = np.unique(ekey, axis=0, return_inverse=True, return_counts=True)
    einv = einv.reshape(-1)
    boundary_edge = ecount == 1

    a, b = wpos[uniq[:, 0]], wpos[uniq[:, 1]]
    opp_sum = np.zeros((len(uniq), 3))
    np.add.at(opp_sum, einv, wpos[opp])
    edge_point = np.where(boundary_edge[:, None], (a + b) / 2, 3 / 8 * (a + b) + 1 / 8 * opp_sum)

    neighbours = [set() for _ in range(m)]
    boundary_nb = [[] for _ in range(m)]
    for (i, j), is_b in zip(uniq, boundary_edge):
        neighbours[i].add(j)
        neighbours[j].add(i)
        if is_b:
            boundary_nb[i].append(j)
            boundary_nb[j].append(i)
    new_w = wpos.copy()
    for v in range(m):
        if boundary_nb[v]:
            if len(boundary_nb[v]) == 2:
                new_w[v] = 3 / 4 * wpos[v] + 1 / 8 * (wpos[boundary_nb[v][0]] + wpos[boundary_nb[v][1]])
            continue  # unusual boundary vertices stay put
        k = len(neighbours[v])
        if k < 3:
            continue
        beta = 3 / 16 if k == 3 else 3 / (8 * k)
        new_w[v] = (1 - k * beta) * wpos[v] + beta * wpos[list(neighbours[v])].sum(0)

    ue = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
    uk = np.sort(ue, axis=1)
    uu, uinv = np.unique(uk, axis=0, return_inverse=True)
    uinv = uinv.reshape(-1)
    wkey = np.sort(inverse[uu], axis=1)
    lookup = {tuple(k): idx for idx, k in enumerate(uniq.tolist())}
    welded_of = np.array([lookup[tuple(k)] for k in wkey.tolist()])

    out = []
    for idx, arr in enumerate(arrays):
        if idx == 0:
            out.append(np.concatenate([new_w[inverse], edge_point[welded_of]]))
        else:
            out.append(np.concatenate([arr, (arr[uu[:, 0]] + arr[uu[:, 1]]) / 2]))
    t = len(tri)
    e01, e12, e20 = n + uinv[:t], n + uinv[t:2 * t], n + uinv[2 * t:]
    new_tri = np.concatenate([
        np.stack([tri[:, 0], e01, e20], 1),
        np.stack([tri[:, 1], e12, e01], 1),
        np.stack([tri[:, 2], e20, e12], 1),
        np.stack([e01, e12, e20], 1),
    ])
    return out, new_tri
