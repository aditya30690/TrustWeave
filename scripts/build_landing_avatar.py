"""
Builds the landing-page 3D avatar (frontend/public/models/trustweave-avatar/avatar.<hash>.glb) from a Microsoft
Rocketbox avatar (MIT licence, https://github.com/microsoft/Microsoft-Rocketbox), converted from FBX to glTF with
FBX2glTF beforehand (the converted file has placeholder textures; the real textures are read from the TGA files).

What it does:
- Y-up metres; the skeleton is kept (bind matrices recomputed so rest pose == bind pose) for blinking and breathing.
- Removes the 175 baked morph targets, the animation, vertex colours (all white) and everything below the waist.
- Real textures, resized and re-encoded as WebP (EXT_texture_webp): colour, normal map, roughness from the specular map.
- Measures the eyelid offset that closes the eyes and stores it in scene.extras.trustweave (no guessing in the
  browser).

Usage: python build_landing_avatar.py <converted.glb> <Textures dir> <output dir>
"""
import hashlib
import io
import json
import os
import struct
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(__file__))
import build_landing_head as bh  # noqa: E402  (GLB reading helpers)

bh.COMPONENTS["MAT4"] = 16
CUT_Y = 0.92  # metres: triangles entirely below this height are removed (never in the head-and-shoulders view)


# Relaxed pose (world-space rotations about each bone's own origin, degrees about the viewer's Z axis, parents first):
# the source stands in an A-pose with the upper arms 48 degrees out from vertical; this lowers them to about 14
# degrees and drops the shoulders a little.
POSE = [("Bip01 L Clavicle", -4.0), ("Bip01 R Clavicle", 4.0), ("Bip01 L UpperArm", -34.0), ("Bip01 R UpperArm", 34.0)]
FACE_POINTS = 75  # landmarks of the facial-recognition mesh on the synthetic half


def m2q(m):
    t = np.trace(m)
    if t > 0:
        s = 0.5 / np.sqrt(t + 1)
        q = [(m[2, 1] - m[1, 2]) * s, (m[0, 2] - m[2, 0]) * s, (m[1, 0] - m[0, 1]) * s, 0.25 / s]
    else:
        i = int(np.argmax(np.diag(m)))
        j, k = (i + 1) % 3, (i + 2) % 3
        s = 2 * np.sqrt(1 + m[i, i] - m[j, j] - m[k, k])
        q = [0.0, 0.0, 0.0, (m[k, j] - m[j, k]) / s]
        q[i] = 0.25 * s
        q[j] = (m[j, i] + m[i, j]) / s
        q[k] = (m[k, i] + m[i, k]) / s
    q = np.array(q)
    return (q / np.linalg.norm(q)).tolist()


def rot_z(deg):
    a = np.radians(deg)
    return np.array([[np.cos(a), -np.sin(a), 0], [np.sin(a), np.cos(a), 0], [0, 0, 1]])


def apply_pose(skel, name_to_node):
    for name, deg in POSE:
        i = name_to_node[name]
        world = skel.world(i)
        new_world = rot_z(deg) @ world[:3, :3]
        parent = skel.world(skel.parent[i])[:3, :3]
        local = np.linalg.solve(parent, new_world)
        skel.nodes[i]["rotation"] = m2q(local / np.linalg.norm(local, axis=0))


def face_mesh(p, n, jj, ww, eye_joints):
    """Sparse, evenly spaced landmarks on visible facial skin of the synthetic half, Delaunay-triangulated."""
    from scipy.spatial import Delaunay
    skull = p[p[:, 1] > 1.6]
    zc = skull[:, 2].min() + 0.45 * np.ptp(skull[:, 2])  # roughly the middle of the skull front-to-back
    theta = np.arctan2(p[:, 0], p[:, 2] - zc)
    near_eye = (ww * np.isin(jj, eye_joints)).sum(1) > 0.05
    ok = (p[:, 0] >= -0.0005) & (p[:, 1] > 1.528) & (p[:, 1] < 1.693) & (theta < np.radians(78)) & ~near_eye & (n[:, 2] > -0.2)
    cand = np.nonzero(ok)[0]
    uv = np.c_[theta[cand] * 0.085, p[cand, 1]]  # unrolled cylinder, metres
    chosen = [int(np.argmax(p[cand, 2]))]  # start at the tip of the nose
    dist = np.linalg.norm(uv - uv[chosen[0]], axis=1)
    while len(chosen) < FACE_POINTS:
        k = int(np.argmax(dist))
        chosen.append(k)
        dist = np.minimum(dist, np.linalg.norm(uv - uv[k], axis=1))
    pts2 = uv[chosen]
    tri = Delaunay(pts2).simplices
    edges = {tuple(sorted((int(a), int(b)))) for t in tri for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))}
    lengths = {e: np.linalg.norm(pts2[e[0]] - pts2[e[1]]) for e in edges}
    limit = 2.0 * np.median(list(lengths.values()))
    edges = sorted(e for e, length in lengths.items() if length <= limit)
    idx = cand[chosen]
    pos = p[idx] + n[idx] * 0.0012  # just above the skin
    return {"points": [round(float(v), 5) for v in pos.reshape(-1)], "edges": [i for e in edges for i in e]}


def q2m(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


class Skeleton:
    def __init__(self, nodes):
        self.nodes = nodes
        self.parent = {c: i for i, n in enumerate(nodes) for c in n.get("children", [])}

    def local(self, i, extra=None):
        n = self.nodes[i]
        r = q2m(n.get("rotation", [0, 0, 0, 1]))
        if extra is not None:
            r = r @ extra
        m = np.eye(4)
        m[:3, :3] = r * np.array(n.get("scale", [1, 1, 1]))
        m[:3, 3] = n.get("translation", [0, 0, 0])
        return m

    def world(self, i, extra=None):
        extra = extra or {}
        m = self.local(i, extra.get(i))
        p = self.parent.get(i)
        return (self.world(p, extra) if p is not None else np.eye(4)) @ m


def texture(path, size, mode="RGB", quality=85, transform=None):
    img = Image.open(path).convert(mode)
    if transform:
        img = transform(img)
    if size and img.width > size:
        img = img.resize((size, int(img.height * size / img.width)), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, "WEBP", quality=quality, method=6, exact=(mode == "RGBA"))
    return buf.getvalue()


def roughness_from_specular(img):
    # Rocketbox specular maps: bright = shiny. glTF metallicRoughness: G = roughness, B = metalness (0).
    s = np.asarray(img.convert("L"), np.float32) / 255
    r = np.clip(0.82 - 0.5 * s, 0.35, 0.9)
    out = np.zeros((*s.shape, 3), np.uint8)
    out[..., 1] = (r * 255).round()
    out[..., 0] = 255
    return Image.fromarray(out)


class Writer:
    def __init__(self):
        self.blob = bytearray()
        self.views, self.accessors = [], []

    def view(self, data, target=None):
        while len(self.blob) % 4:
            self.blob.append(0)
        v = {"buffer": 0, "byteOffset": len(self.blob), "byteLength": len(data)}
        if target:
            v["target"] = target
        self.blob += data
        self.views.append(v)
        return len(self.views) - 1

    def accessor(self, arr, ctype, atype, target=None, minmax=False):
        arr = np.ascontiguousarray(arr)
        a = {"bufferView": self.view(arr.tobytes(), target), "componentType": ctype, "count": len(arr), "type": atype}
        if minmax:
            a["min"] = arr.min(0).tolist()
            a["max"] = arr.max(0).tolist()
        self.accessors.append(a)
        return len(self.accessors) - 1


def main(src_glb, tex_dir, out_dir):
    g, b = bh.load(src_glb)
    sk_src = g["skins"][0]
    joints = sk_src["joints"]
    skel = Skeleton(g["nodes"])
    ib = bh.accessor(g, b, sk_src["inverseBindMatrices"]).reshape(-1, 4, 4).transpose(0, 2, 1)
    # Every joint differs from its bind pose by the same rotation (FBX Z-up -> glTF Y-up): bake it into the vertices.
    d = skel.world(joints[0]) @ ib[0]
    for k, j in enumerate(joints):
        assert np.abs(skel.world(j) @ ib[k] - d).max() < 1e-3, "rest pose is not a rigid copy of the bind pose"
    name_to_node = {n.get("name"): i for i, n in enumerate(g["nodes"])}
    bind_world = np.stack([skel.world(j) for j in joints])  # skeleton as bound (A-pose)
    apply_pose(skel, name_to_node)
    posed = np.stack([skel.world(j) for j in joints])
    skin = posed @ ib  # per joint: mesh space -> posed world (== d for joints the pose does not move)
    new_ib = np.stack([np.linalg.inv(m) for m in posed])
    assert bind_world.shape == posed.shape

    w = Writer()
    prims = []
    head_data = None
    for prim in g["meshes"][0]["primitives"]:
        mat = g["materials"][prim["material"]]["name"].split("_", 1)[1]  # body / head / opacity
        at = prim["attributes"]
        jj0 = bh.accessor(g, b, at["JOINTS_0"]).astype(int)
        ww0 = bh.accessor(g, b, at["WEIGHTS_0"]).astype(np.float64)
        ww0 = ww0 / np.maximum(ww0.sum(1, keepdims=True), 1e-8)
        mats = (skin[jj0] * ww0[:, :, None, None]).sum(1)  # linear blend skinning into the relaxed pose
        p0 = bh.accessor(g, b, at["POSITION"]).astype(np.float64)
        n0 = bh.accessor(g, b, at["NORMAL"]).astype(np.float64)
        p = np.einsum("vij,vj->vi", mats[:, :3, :3], p0) + mats[:, :3, 3]
        n = np.einsum("vij,vj->vi", mats[:, :3, :3], n0)
        uv = bh.accessor(g, b, at["TEXCOORD_0"]).astype(np.float32)
        jj = bh.accessor(g, b, at["JOINTS_0"]).astype(np.uint16)
        ww = bh.accessor(g, b, at["WEIGHTS_0"]).astype(np.float32)
        tri = bh.accessor(g, b, prim["indices"]).reshape(-1, 3).astype(np.int64)
        tri = tri[(p[tri][:, :, 1] >= CUT_Y).any(1)]
        used = np.unique(tri)
        remap = np.full(len(p), -1)
        remap[used] = np.arange(len(used))
        p, n, uv, jj, ww, tri = p[used], n[used], uv[used], jj[used], ww[used], remap[tri]
        ww = ww / np.maximum(ww.sum(1, keepdims=True), 1e-8)
        if mat == "head":
            head_data = (p, jj, ww)
            eye_joints = [k for k, j in enumerate(joints) if "Eye" in g["nodes"][j].get("name", "") and "brow" not in g["nodes"][j].get("name", "")]
            face = face_mesh(p, n / np.linalg.norm(n, axis=1, keepdims=True), jj.astype(int), ww, eye_joints)
            print(f"face mesh: {len(face['points']) // 3} landmarks, {len(face['edges']) // 2} edges")
        prims.append({
            "attributes": {
                "POSITION": w.accessor(p.astype(np.float32), 5126, "VEC3", 34962, True),
                "NORMAL": w.accessor((n / np.linalg.norm(n, axis=1, keepdims=True)).astype(np.float32), 5126, "VEC3", 34962),
                "TEXCOORD_0": w.accessor(uv, 5126, "VEC2", 34962),
                "JOINTS_0": w.accessor(jj, 5123, "VEC4", 34962),
                "WEIGHTS_0": w.accessor(ww.astype(np.float32), 5126, "VEC4", 34962),
            },
            "indices": w.accessor(tri.astype(np.uint16 if len(p) < 65536 else np.uint32).reshape(-1),
                                  5123 if len(p) < 65536 else 5125, "SCALAR", 34963),
            "material": {"body": 0, "head": 1, "opacity": 2}[mat],
        })

    # Eyelids: Rocketbox blinks by moving the upper-lid bone down (the bone sits on the lid, so rotating it barely
    # moves the lid). Measure the gap between the upper-lid vertices and the lower lid, and store the closing offset
    # in the bone's parent space; the page moves the bone by (amount 0..1) * offset.
    name_to_k = {g["nodes"][j]["name"]: k for k, j in enumerate(joints)}
    hp, hj, hw = head_data
    blink = {}
    for side in "LR":
        kt = name_to_k[f"Bip01 {side}EyeBlinkTop"]
        kb = name_to_k[f"Bip01 {side}EyeBlinkBottom"]
        top = ((hw * (hj == kt)).sum(1)) > 0.5
        bottom = ((hw * (hj == kb)).sum(1)) > 0.05
        gap = hp[top][:, 1].mean() - hp[bottom][:, 1].mean()
        assert 0.004 < gap < 0.015, f"unexpected eyelid gap {gap}"
        world_offset = np.array([0.0, -0.95 * gap, 0.0006])
        jt = joints[kt]
        parent_rot = skel.world(skel.parent[jt])[:3, :3]
        local_offset = np.linalg.solve(parent_rot, world_offset)
        blink[g["nodes"][jt]["name"]] = {"offset": [round(float(x), 6) for x in local_offset]}
        print(f"{side} eyelid: gap {gap * 1000:.1f} mm, closing offset (parent space) {local_offset.round(5).tolist()}")

    # Textures
    tex = {
        "head_color": texture(f"{tex_dir}/f020_head_color.tga", 2048, quality=84),
        "head_normal": texture(f"{tex_dir}/f020_head_normal.tga", 1024, quality=88),
        "head_rough": texture(f"{tex_dir}/f020_head_specular.tga", 512, quality=80, transform=roughness_from_specular),
        "body_color": texture(f"{tex_dir}/f020_body_color.tga", 1024, quality=82),
        "body_normal": texture(f"{tex_dir}/f020_body_normal.tga", 512, quality=85),
        "opacity": texture(f"{tex_dir}/f020_opacity_color.tga", 1024, "RGBA", quality=88),
    }
    images, textures, tindex = [], [], {}
    for key, data in tex.items():
        images.append({"bufferView": w.view(data), "mimeType": "image/webp", "name": key})
        textures.append({"sampler": 0, "extensions": {"EXT_texture_webp": {"source": len(images) - 1}}})
        tindex[key] = len(textures) - 1
        print(f"texture {key}: {len(data) / 1024:.0f} KB")

    def material(name, color, normal=None, rough=None, alpha=False):
        m = {"name": name, "pbrMetallicRoughness": {"baseColorTexture": {"index": tindex[color]}, "metallicFactor": 0.0,
                                                    "roughnessFactor": 1.0 if rough else 0.7}}
        if rough:
            m["pbrMetallicRoughness"]["metallicRoughnessTexture"] = {"index": tindex[rough]}
        if normal:
            m["normalTexture"] = {"index": tindex[normal]}
        if alpha:
            m["alphaMode"] = "MASK"
            m["alphaCutoff"] = 0.4
            m["doubleSided"] = True
        return m

    # Nodes: the skeleton subtree under a fresh root, plus the skinned mesh node (identity transform).
    old_nodes = g["nodes"]
    keep = set()

    def collect(i):
        keep.add(i)
        for c in old_nodes[i].get("children", []):
            collect(c)
    root_joint = joints[0]
    while skel.parent.get(root_joint) is not None and skel.parent[root_joint] != 0:
        root_joint = skel.parent[root_joint]
    collect(root_joint)
    order = sorted(keep)
    idx = {o: i for i, o in enumerate(order)}
    nodes = []
    for o in order:
        n = {k: v for k, v in old_nodes[o].items() if k in ("name", "translation", "rotation", "scale")}
        kids = [idx[c] for c in old_nodes[o].get("children", []) if c in idx]
        if kids:
            n["children"] = kids
        nodes.append(n)
    root_world = skel.world(skel.parent[root_joint]) if skel.parent.get(root_joint) is not None else np.eye(4)
    assert np.abs(root_world - np.eye(4)).max() < 1e-6, "skeleton root has a parent transform"
    ib_acc = w.accessor(new_ib.transpose(0, 2, 1).reshape(-1, 16).astype(np.float32), 5126, "MAT4")
    nodes.append({"name": "Avatar", "mesh": 0, "skin": 0})

    gltf = {
        "asset": {"version": "2.0", "generator": "TrustWeave scripts/build_landing_avatar.py",
                  "copyright": "Microsoft Rocketbox avatar Business_Female_04, MIT License, (c) Microsoft Corporation"},
        "extensionsUsed": ["EXT_texture_webp"], "extensionsRequired": ["EXT_texture_webp"],
        "scene": 0,
        "scenes": [{"nodes": [idx[root_joint], len(nodes) - 1],
                    "extras": {"trustweave": {"blink": blink, "faceMesh": face, "source": "Microsoft Rocketbox Business_Female_04 (MIT)"}}}],
        "nodes": nodes,
        "skins": [{"joints": [idx[j] for j in joints], "inverseBindMatrices": ib_acc, "skeleton": idx[root_joint]}],
        "meshes": [{"name": "avatar", "primitives": prims}],
        "materials": [material("body", "body_color", "body_normal"),
                      material("head", "head_color", "head_normal", "head_rough"),
                      material("hair", "opacity", alpha=True)],
        "textures": textures, "images": images,
        "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
        "accessors": w.accessors, "bufferViews": w.views,
        "buffers": [{"byteLength": len(w.blob)}],
    }
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * (-len(js) % 4)
    blob = bytes(w.blob) + b"\0" * (-len(w.blob) % 4)
    glb = struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob))
    glb += struct.pack("<II", len(js), 0x4E4F534A) + js + struct.pack("<II", len(blob), 0x004E4942) + blob
    digest = hashlib.sha256(glb).hexdigest()[:10]
    os.makedirs(out_dir, exist_ok=True)
    for f in os.listdir(out_dir):
        if f.startswith("avatar.") and f.endswith(".glb"):
            os.remove(os.path.join(out_dir, f))
    out = os.path.join(out_dir, f"avatar.{digest}.glb")
    with open(out, "wb") as fh:
        fh.write(glb)
    print(f"wrote {out} ({len(glb) / 1024:.0f} KB)")
    asset_js = os.path.join(os.path.dirname(__file__), "..", "frontend", "src", "components", "avatarAsset.js")
    with open(asset_js, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("// Generated by scripts/build_landing_avatar.py: the hashed file name changes whenever the model changes,\n"
                 "// so browsers and Vercel can cache it forever (see the /models/ rule in vercel.json).\n"
                 f"export const AVATAR_URL = '/models/trustweave-avatar/avatar.{digest}.glb';\n")


if __name__ == "__main__":
    main(*sys.argv[1:4])
