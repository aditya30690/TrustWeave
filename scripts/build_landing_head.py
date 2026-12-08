"""
Builds the optimised TrustWeave landing-page head from the CC0 MakeHuman assets (kblood/CharacterCreator output):
  - head, neck and upper shoulders only (body cropped at Y_CUT; the website also fades the cut edge out)
  - eyes, iris, cornea, eyebrows, eyelashes and bob hair kept; teeth/tongue (hidden behind closed lips) dropped
  - 6 of 92 morph targets kept: blink_left/right (blinking) and look_left/right/up/down (eye movement)
  - skeleton and skin weights removed (the head is animated as a whole in three.js)
  - textures re-encoded: skin albedo 2048 px JPEG, normal/eye 1024 px JPEG, hair/brows/lashes PNG with alpha
  - v4: no t-shirt. A charcoal ribbed high-neck top is generated from the body surface itself (offset outward, exact
    plane cuts, closed rolled collar edge); skin under it is removed. All cuts split triangles along a plane, so every
    cut edge is a straight line (no zig-zag). Output file name carries a content hash (cache busting) and
    frontend/src/components/headModelAsset.js is regenerated with the URL.
Usage: python build_landing_head.py [<out_dir>]
"""
import hashlib
import os
import io
import json
import struct
import sys

import numpy as np
from PIL import Image

SRC = "E:/TrustWave/temp/makehuman"  # downloaded CC0 source GLBs (CharacterCreator output/)
Y_CUT = 1.235  # lowest kept height (straight cut); the website fades it out with real alpha between 1.24 and 1.34 m
# Collar line of the high-neck top: y + COLLAR_TILT * z = COLLAR (just under the jaw at the front, a little higher at
# the back, like a real mock-neck collar).
COLLAR = 1.47
COLLAR_TILT = 0.30
SKIN_UNDER = 0.02  # skin continues 2 cm under the collar (hidden), everything lower is removed
KEEP_MORPHS = ["blink_left", "blink_right", "look_left", "look_right", "look_up", "look_down"]
# procedural micro-expression targets added by head_features.expression_targets (skin, eyebrows, lashes)
EXPRESSIONS = ["brow_raise", "brow_furrow", "smile_hint"]
EXPRESSION_MESHES = ("base", "Eyebrows", "Eyelashes")
SUBDIVIDE_SKIN = True
# source shape morphs used only to locate anatomical landmarks (not shipped)
LANDMARK_MORPHS = ["face_mouth_width_incr", "face_lips_incr", "face_nose_length_incr", "face_nose_width_incr",
                   "face_chin_incr", "face_jaw_width_incr", "face_cheekbones_incr", "blink_left"]
COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}
DTYPES = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8, 5122: np.int16, 5120: np.int8}
NORM = {5122: 32767.0, 5120: 127.0, 5123: 65535.0, 5121: 255.0}


def load(path):
    data = open(path, "rb").read()
    json_len = struct.unpack("<I", data[12:16])[0]
    gltf = json.loads(data[20:20 + json_len])
    binary = data[20 + json_len + 8:]
    return gltf, binary


def _read(binary, gltf, view_index, offset, count, ncomp, dtype):
    view = gltf["bufferViews"][view_index]
    start = view.get("byteOffset", 0) + offset
    return np.frombuffer(binary, dtype, count * ncomp, start).reshape(count, ncomp).copy()


def _accessor_raw(gltf, binary, index):
    acc = gltf["accessors"][index]
    count = acc["count"]
    ncomp = COMPONENTS[acc["type"]]
    dtype = DTYPES[acc["componentType"]]
    if "bufferView" not in acc:
        # Sparse accessor (common for morph targets): zeros, plus the listed values at the listed indices.
        arr = np.zeros((count, ncomp), dtype)
        sparse = acc.get("sparse")
        if sparse:
            idx = sparse["indices"]
            values = sparse["values"]
            ind = _read(binary, gltf, idx["bufferView"], idx.get("byteOffset", 0), sparse["count"], 1, DTYPES[idx["componentType"]]).reshape(-1)
            arr[ind] = _read(binary, gltf, values["bufferView"], values.get("byteOffset", 0), sparse["count"], ncomp, dtype)
        return arr
    view = gltf["bufferViews"][acc["bufferView"]]
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = view.get("byteStride")
    item = np.dtype(dtype).itemsize * ncomp
    if stride and stride != item:
        raw = np.frombuffer(binary, np.uint8, count * stride, start).reshape(count, stride)[:, :item]
        arr = np.frombuffer(raw.tobytes(), dtype).reshape(count, ncomp)
    else:
        arr = np.frombuffer(binary, dtype, count * ncomp, start).reshape(count, ncomp)
    return arr.copy()


def accessor(gltf, binary, index):
    acc = gltf["accessors"][index]
    arr = _accessor_raw(gltf, binary, index)
    if acc.get("normalized") and acc["componentType"] in NORM:
        # KHR_mesh_quantization: normalized integers stand for values in [-1, 1] (signed) or [0, 1] (unsigned)
        arr = np.maximum(arr.astype(np.float32) / NORM[acc["componentType"]], -1.0)
    return arr


def image_bytes(gltf, binary, index):
    view = gltf["bufferViews"][gltf["images"][index]["bufferView"]]
    start = view.get("byteOffset", 0)
    return binary[start:start + view["byteLength"]]


class Writer:
    def __init__(self):
        self.gltf = {"asset": {"version": "2.0", "generator": "TrustWeave build_head.py",
                               "copyright": "CC0-1.0, MakeHuman system assets via kblood/CharacterCreator"},
                     "buffers": [], "bufferViews": [], "accessors": [], "images": [], "samplers": [{"magFilter": 9729, "minFilter": 9987, "wrapS": 10497, "wrapT": 10497}],
                     "textures": [], "materials": [], "meshes": [], "nodes": [], "scenes": [{"nodes": []}], "scene": 0}
        self.blob = bytearray()

    def _view(self, data: bytes, target=None):
        while len(self.blob) % 4:
            self.blob.append(0)
        view = {"buffer": 0, "byteOffset": len(self.blob), "byteLength": len(data)}
        if target:
            view["target"] = target
        self.blob += data
        self.gltf["bufferViews"].append(view)
        return len(self.gltf["bufferViews"]) - 1

    def add_array(self, arr, kind, target=34962, minmax=False):
        arr = np.ascontiguousarray(arr)
        ctype = {np.float32: 5126, np.uint32: 5125, np.uint16: 5123}[arr.dtype.type]
        acc = {"bufferView": self._view(arr.tobytes(), target), "componentType": ctype, "count": int(arr.shape[0]), "type": kind}
        if minmax:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        self.gltf["accessors"].append(acc)
        return len(self.gltf["accessors"]) - 1

    def add_sparse(self, arr, kind, minmax=False):
        """Morph-target deltas as a glTF sparse accessor: only the vertices the target moves are stored."""
        arr = np.ascontiguousarray(arr, np.float32)
        moved = np.where(np.abs(arr).max(axis=1) > 1e-7)[0].astype(np.uint32)
        if moved.size == 0:
            moved = np.array([0], np.uint32)
        acc = {"componentType": 5126, "count": int(arr.shape[0]), "type": kind,
               "sparse": {"count": int(moved.size),
                          "indices": {"bufferView": self._view(moved.tobytes()), "componentType": 5125},
                          "values": {"bufferView": self._view(np.ascontiguousarray(arr[moved]).tobytes())}}}
        if minmax:
            acc["min"] = [float(x) for x in arr.min(axis=0)]
            acc["max"] = [float(x) for x in arr.max(axis=0)]
        self.gltf["accessors"].append(acc)
        return len(self.gltf["accessors"]) - 1

    def add_texture(self, png_or_jpeg: bytes, mime):
        self.gltf["images"].append({"bufferView": self._view(png_or_jpeg), "mimeType": mime})
        self.gltf["textures"].append({"sampler": 0, "source": len(self.gltf["images"]) - 1})
        return len(self.gltf["textures"]) - 1

    def save(self, path):
        while len(self.blob) % 4:
            self.blob.append(0)
        self.gltf["buffers"] = [{"byteLength": len(self.blob)}]
        js = json.dumps(self.gltf, separators=(",", ":")).encode()
        js += b" " * ((4 - len(js) % 4) % 4)
        total = 12 + 8 + len(js) + 8 + len(self.blob)
        with open(path, "wb") as f:
            f.write(struct.pack("<III", 0x46546C67, 2, total))
            f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
            f.write(struct.pack("<II", len(self.blob), 0x004E4942) + bytes(self.blob))


def grade_skin(image):
    """The exported MakeHuman albedo is washed out (almost white). Restore a natural warm skin tone while keeping the
    texture's own pore, lip and eye detail: filmic darkening of highlights, then a luminance-preserving blend toward a
    light-medium skin colour."""
    from PIL import ImageEnhance

    a = np.asarray(image.convert("RGB")).astype(np.float32) / 255.0
    a = np.clip(a, 0, 1) ** 1.55
    lum = (0.299 * a[..., 0] + 0.587 * a[..., 1] + 0.114 * a[..., 2])[..., None]
    tone = np.array([0.80, 0.56, 0.45], np.float32)
    a = np.clip(lum / max(float(lum.mean()), 1e-3) * tone * 0.92 * 0.55 + a * 0.45, 0, 1)
    out = Image.fromarray((a * 255).astype(np.uint8))
    out = ImageEnhance.Color(out).enhance(1.12)
    return ImageEnhance.Contrast(out).enhance(1.12)


def grade_cloth(image):
    """T-shirt re-coloured to a deep charcoal so the shoulders recede into the dark hero background."""
    from PIL import ImageEnhance

    out = ImageEnhance.Color(image.convert("RGB")).enhance(0.25)
    return ImageEnhance.Brightness(out).enhance(0.32)


GRADES = {"skin_albedo": grade_skin, "cloth_tshirt_albedo": grade_cloth}


def reencode(raw: bytes, size, fmt, name=""):
    image = Image.open(io.BytesIO(raw))
    if name in GRADES:
        image = GRADES[name](image)
    if image.size[0] > size:
        image = image.resize((size, size), Image.LANCZOS)
    out = io.BytesIO()
    if fmt == "JPEG":
        image.convert("RGB").save(out, "JPEG", quality=86, optimize=True, progressive=False)
        return out.getvalue(), "image/jpeg"
    image.save(out, "PNG", optimize=True)
    return out.getvalue(), "image/png"


TEXTURE_PLAN = {"skin_albedo": (2048, "JPEG"), "skin_normal": (1024, "JPEG"), "eye": (1024, "JPEG"),
                "eyebrow": (512, "PNG"), "eyelash": (512, "PNG"),
                "cloth_tshirt_albedo": (1024, "JPEG"), "cloth_tshirt_normal": (512, "JPEG")}
# (file, crop at Y_CUT?, size of textures not listed above)
SOURCES = (("base_body.glb", True, None), ("hair_ponytail01.glb", False, 1024))
FRONTEND = "E:/TrustWave/frontend"


# ------------------------------------------------------------------------------------------------ exact plane cuts
def clip(arrays, tri, normal, offset):
    """Keep the part of a triangle mesh where dot(position, normal) + offset >= 0. Triangles crossing the plane are
    split exactly (new vertices interpolated for every attribute, shared along each cut edge), so the cut is a clean
    straight line instead of a triangle zig-zag. arrays[0] is POSITION."""
    pos = arrays[0]
    d = pos @ np.asarray(normal, np.float64) + offset
    inside = d >= 0
    flags = inside[tri]
    keep = tri[flags.all(axis=1)]
    mixed = tri[flags.any(axis=1) & ~flags.all(axis=1)]
    extra = [[] for _ in arrays]
    cache = {}
    count = pos.shape[0]

    def cut(a, b):
        nonlocal count
        key = (min(a, b), max(a, b))
        if key not in cache:
            t = d[a] / (d[a] - d[b])
            for out, arr in zip(extra, arrays):
                out.append(arr[a] + (arr[b] - arr[a]) * t)
            cache[key] = count
            count += 1
        return cache[key]

    new = []
    for face in mixed:
        poly = []
        for i in range(3):
            a, b = int(face[i]), int(face[(i + 1) % 3])
            if inside[a]:
                poly.append(a)
            if inside[a] != inside[b]:
                poly.append(cut(a, b))
        for i in range(1, len(poly) - 1):
            new.append((poly[0], poly[i], poly[i + 1]))
    if extra[0]:
        arrays = [np.concatenate([arr, np.asarray(e, arr.dtype)]) for arr, e in zip(arrays, extra)]
    if new:
        keep = np.concatenate([keep, np.asarray(new, np.int64)])
    return arrays, keep


def compact(arrays, tri):
    used = np.unique(tri)
    remap = np.full(arrays[0].shape[0], -1, np.int64)
    remap[used] = np.arange(used.size)
    return [arr[used] for arr in arrays], remap[tri]


def smooth_normals(pos, tri):
    """Area-weighted vertex normals, welded by position so UV seams do not split the surface."""
    keys = np.round(pos * 1e5).astype(np.int64)
    _, weld = np.unique(keys, axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    face = np.cross(pos[tri[:, 1]] - pos[tri[:, 0]], pos[tri[:, 2]] - pos[tri[:, 0]])
    acc = np.zeros((weld.max() + 1, 3))
    for k in range(3):
        np.add.at(acc, weld[tri[:, k]], face)
    n = acc[weld]
    return n / (np.linalg.norm(n, axis=1, keepdims=True) + 1e-12)


def relax(pos, tri, weight, iterations):
    """Laplacian relaxation (welded by position): knit fabric bridges small body contours instead of hugging them."""
    keys = np.round(pos * 1e5).astype(np.int64)
    _, weld = np.unique(keys, axis=0, return_inverse=True)
    weld = weld.reshape(-1)
    count = weld.max() + 1
    wp = np.zeros((count, 3))
    wp[weld] = pos
    ww = np.zeros(count)
    ww[weld] = weight
    e = weld[np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])]
    e = np.unique(np.sort(e, axis=1), axis=0)
    e = e[e[:, 0] != e[:, 1]]
    degree = np.bincount(e.reshape(-1), minlength=count).astype(np.float64)
    for _ in range(iterations):
        acc = np.zeros_like(wp)
        np.add.at(acc, e[:, 0], wp[e[:, 1]])
        np.add.at(acc, e[:, 1], wp[e[:, 0]])
        avg = acc / np.maximum(degree, 1)[:, None]
        wp += (avg - wp) * ww[:, None]
    return wp[weld]


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def knit_textures(size=256, ribs=8):
    """Tileable fine-rib knit: charcoal albedo (JPEG) and matching normal map (JPEG), ribs running vertically."""
    rng = np.random.default_rng(7)
    u = (np.arange(size) + 0.5) / size
    rib = 0.5 + 0.5 * np.cos(2 * np.pi * ribs * u)  # 1 = rib crest, 0 = groove
    height = np.tile(rib ** 0.7, (size, 1))
    stitch = 0.5 + 0.5 * np.cos(2 * np.pi * 48 * ((np.arange(size) + 0.5) / size))[:, None]  # tiny loops along the rib
    height = height * (0.9 + 0.1 * stitch) + rng.normal(0, 0.025, (size, size))
    shade = 0.9 + 0.1 * height  # subtle in colour; the normal map carries the rib relief
    base = np.array([42, 44, 50], np.float64)  # charcoal #2a2c32
    albedo = np.clip(base[None, None, :] * shade[..., None], 0, 255).astype(np.uint8)
    gy, gx = np.gradient(height)
    strength = 2.2
    n = np.stack([-gx * strength * size / 64, gy * strength * size / 64, np.ones_like(height)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    normal = ((n * 0.5 + 0.5) * 255).astype(np.uint8)
    out = []
    for arr in (albedo, normal):
        buf = io.BytesIO()
        Image.fromarray(arr).save(buf, "JPEG", quality=90)
        out.append(buf.getvalue())
    return out


def build_garment(writer, pos, nor, uv_unused, tri):
    """Charcoal ribbed high-neck long-sleeve top made from the body's own surface below the collar line."""
    arrays, tri = clip([pos.astype(np.float64)], tri, (0, -1, -COLLAR_TILT), COLLAR)
    arrays, tri = compact(arrays, tri)
    base = arrays[0]
    n0 = smooth_normals(base, tri)
    y = base[:, 1]
    below_collar = COLLAR - (y + COLLAR_TILT * base[:, 2])
    offset = 0.008 - 0.0025 * smoothstep(1.37, 1.41, y)  # 8 mm on the torso, 5.5 mm on the neck
    offset += 0.0018 * (1 - smoothstep(0.0, 0.016, below_collar))  # slightly rolled collar edge
    outer = relax(base + n0 * offset[:, None], tri, smoothstep(1.41, 1.33, y) * smoothstep(Y_CUT, Y_CUT + 0.03, y) * 0.85, iterations=40)
    outer[np.abs(y - Y_CUT) < 1e-6, 1] = Y_CUT  # the lower cut stays one exact horizontal line after the offset
    n1 = smooth_normals(outer, tri)

    # close the collar: a thin rim from the outer surface back into the neck (top edge only)
    edges = np.concatenate([tri[:, [0, 1]], tri[:, [1, 2]], tri[:, [2, 0]]])
    key = np.sort(edges, axis=1)
    uniq, counts = np.unique(key, axis=0, return_counts=True)
    border = uniq[counts == 1]
    top = border[(below_collar[border] < 1e-6).all(axis=1)]
    nv = outer.shape[0]
    inner = base[top.reshape(-1)] - n0[top.reshape(-1)] * 0.0015
    up = np.array([0.0, 1.0, COLLAR_TILT])
    up /= np.linalg.norm(up)
    rim_n = n1[top.reshape(-1)] * 0.35 + up
    rim_n /= np.linalg.norm(rim_n, axis=1, keepdims=True)
    rim_tri = []
    for i, (a, b) in enumerate(top):
        ia, ib = nv + 2 * i, nv + 2 * i + 1
        rim_tri += [(a, b, ib), (a, ib, ia), (b, a, ib), (a, ia, ib)]  # both windings: visible from above and below
    positions = np.concatenate([outer, inner])
    normals = np.concatenate([n1, rim_n])
    all_tri = np.concatenate([tri, np.asarray(rim_tri, np.int64).reshape(-1, 3)])

    # cylindrical UVs around the body axis: ribs run vertically and wrap around the neck and torso
    angle = np.arctan2(positions[:, 0], positions[:, 2] - 0.03)
    uv = np.stack([angle / (2 * np.pi) * 15.0, positions[:, 1] * 12.0], 1)

    albedo, normal_map = knit_textures()
    material = {
        "name": "Cloth_knit",
        "pbrMetallicRoughness": {"baseColorTexture": {"index": writer.add_texture(albedo, "image/jpeg")},
                                 "metallicFactor": 0.0, "roughnessFactor": 0.9},
        "normalTexture": {"index": writer.add_texture(normal_map, "image/jpeg"), "scale": 1.0},
    }
    writer.gltf["materials"].append(material)
    prim = {
        "attributes": {
            "POSITION": writer.add_array(positions.astype(np.float32), "VEC3", minmax=True),
            "NORMAL": writer.add_array(normals.astype(np.float32), "VEC3"),
            "TEXCOORD_0": writer.add_array(uv.astype(np.float32), "VEC2"),
        },
        "indices": writer.add_array(all_tri.reshape(-1).astype(np.uint32), "SCALAR", target=34963),
        "material": len(writer.gltf["materials"]) - 1,
    }
    writer.gltf["meshes"].append({"name": "Garment", "primitives": [prim]})
    writer.gltf["nodes"].append({"name": "Garment", "mesh": len(writer.gltf["meshes"]) - 1})
    writer.gltf["scenes"][0]["nodes"].append(len(writer.gltf["nodes"]) - 1)
    return ("Garment", int(positions.shape[0]), int(all_tri.shape[0]), 0)


def source_features():
    """Landmarks (source coordinates; cropping never moves kept vertices) and all hair vertices, from the CC0 sources."""
    import head_features as hf

    gltf, binary = load(f"{SRC}/base_body.glb")
    parts = {}
    for node in gltf["nodes"]:
        if "mesh" not in node:
            continue
        mesh = gltf["meshes"][node["mesh"]]
        prim = mesh["primitives"][0]
        parts[mesh["name"]] = (mesh, prim, accessor(gltf, binary, prim["attributes"]["POSITION"]).astype(np.float64))
    mesh, prim, pos = parts["base"]
    names = mesh["extras"]["targetNames"]
    deltas = {n: accessor(gltf, binary, prim["targets"][names.index(n)]["POSITION"]).astype(np.float64) for n in LANDMARK_MORPHS}
    marks = hf.landmarks(pos, deltas, parts["Eyebrows"][2], parts["Eyes"][2])
    hair_gltf, hair_binary = load(f"{SRC}/hair_ponytail01.glb")
    hair = np.concatenate([accessor(hair_gltf, hair_binary, p["attributes"]["POSITION"]).astype(np.float64)
                           for m in hair_gltf["meshes"] for p in m["primitives"]])
    return marks, hair


def main(out_dir):
    import head_features as hf

    writer = Writer()
    summary = []
    marks, hair_pos = source_features()
    for file_name, crop, hair_texture_size in SOURCES:
        gltf, binary = load(f"{SRC}/{file_name}")
        texture_map = {}

        def texture(index):
            source = gltf["textures"][index]["source"]
            index = ("source", source)  # two materials sharing one image get one texture
            if index in texture_map:
                return texture_map[index]
            name = gltf["images"][source].get("name", "")
            size, fmt = TEXTURE_PLAN.get(name, (hair_texture_size or 1024, "PNG"))
            data, mime = reencode(image_bytes(gltf, binary, source), size, fmt, name)
            texture_map[index] = writer.add_texture(data, mime)
            return texture_map[index]

        for node in gltf["nodes"]:
            if "mesh" not in node:
                continue
            mesh = gltf["meshes"][node["mesh"]]
            if mesh.get("name") in ("Teeth", "Tongue"):
                continue
            names = mesh.get("extras", {}).get("targetNames", [])
            keep = [names.index(n) for n in KEEP_MORPHS if n in names]
            out_prims = []
            subdivision_extras = landmark_extras = None
            for prim in mesh["primitives"]:
                pos = accessor(gltf, binary, prim["attributes"]["POSITION"])
                nor = accessor(gltf, binary, prim["attributes"]["NORMAL"])
                uv = accessor(gltf, binary, prim["attributes"]["TEXCOORD_0"])
                tri = accessor(gltf, binary, prim["indices"]).reshape(-1, 3).astype(np.int64)
                morph = []  # (target index, attribute name) for every kept morph array
                arrays = [pos.astype(np.float64), nor.astype(np.float64), uv.astype(np.float64)]
                for t in keep:
                    for attr in ("POSITION", "NORMAL"):
                        if attr in prim["targets"][t]:
                            morph.append((t, attr))
                            arrays.append(accessor(gltf, binary, prim["targets"][t][attr]).astype(np.float64))
                if morph and all(np.abs(arr).max() < 1e-7 for arr in arrays[3:]):
                    morph, arrays, keep = [], arrays[:3], []  # targets that move nothing (hair) are dropped
                if crop:
                    arrays, tri = clip(arrays, tri, (0, 1, 0), -Y_CUT)
                if mesh.get("name") == "base":
                    summary.append(build_garment(writer, arrays[0], arrays[1], arrays[2], tri))
                    # skin ends (hidden) 2 cm under the collar; nothing of the body shows below it
                    arrays, tri = clip(arrays, tri, (0, 1, COLLAR_TILT), -(COLLAR - SKIN_UNDER))
                arrays, tri = compact(arrays, tri)
                subdivision_extras = None
                if mesh.get("name") == "base" and SUBDIVIDE_SKIN:
                    # one Loop step: smooth silhouettes (jaw, nose, ears, lips) instead of visible facets.
                    # The first 3 x (original triangles) output triangles are the corner triangles (original vertex
                    # first); the landing page draws its reconstruction mesh from their original-edge halves.
                    subdivision_extras = {"cornerTriangles": int(len(tri)) * 3}
                    arrays, tri = hf.loop_subdivide(arrays, tri)
                arrays[1] = arrays[1] / (np.linalg.norm(arrays[1], axis=1, keepdims=True) + 1e-12)
                tri = tri.astype(np.uint32)
                used = np.arange(arrays[0].shape[0])
                attributes = {
                    "POSITION": writer.add_array(arrays[0].astype(np.float32), "VEC3", minmax=True),
                    "NORMAL": writer.add_array(arrays[1].astype(np.float32), "VEC3"),
                    "TEXCOORD_0": writer.add_array(arrays[2].astype(np.float32), "VEC2"),
                }
                targets = []
                for t in keep:
                    entry = {}
                    for (mt, attr), arr in zip(morph, arrays[3:]):
                        if mt == t:
                            entry[attr] = writer.add_sparse(arr, "VEC3", minmax=(attr == "POSITION"))
                    targets.append(entry)
                extra_names = []
                if mesh.get("name") in EXPRESSION_MESHES:
                    base_normals = smooth_normals(arrays[0], tri.astype(np.int64)) if mesh.get("name") == "base" else None
                    for name, delta in hf.expression_targets(arrays[0], marks).items():
                        entry = {"POSITION": writer.add_sparse(delta, "VEC3", minmax=True)}
                        if base_normals is not None:
                            moved = smooth_normals(arrays[0] + delta, tri.astype(np.int64)) - base_normals
                            moved[np.linalg.norm(delta, axis=1) < 1e-7] = 0.0
                            entry["NORMAL"] = writer.add_sparse(moved, "VEC3")
                        targets.append(entry)
                        extra_names.append(name)
                landmark_extras = None
                if mesh.get("name") == "base":
                    tint = hf.skin_tint(arrays[0], marks, hair_pos)
                    attributes["COLOR_0"] = writer.add_array(tint.astype(np.float32), "VEC3")
                    index_of = hf.snap(arrays[0], marks, mask=(arrays[0][:, 0] > 0.0015) & (arrays[0][:, 2] > 0.04))
                    landmark_extras = {"names": list(index_of), "index": [index_of[n] for n in index_of],
                                       "paths": hf.surface_paths(arrays[0], tri.astype(np.int64), index_of)}
                material = json.loads(json.dumps(gltf["materials"][prim["material"]]))
                pbr = material.get("pbrMetallicRoughness", {})
                if "baseColorTexture" in pbr:
                    pbr["baseColorTexture"] = {"index": texture(pbr["baseColorTexture"]["index"])}
                if "normalTexture" in material:
                    material["normalTexture"] = {"index": texture(material["normalTexture"]["index"]), "scale": material["normalTexture"].get("scale", 1)}
                for drop in ("occlusionTexture", "metallicRoughnessTexture", "extensions"):
                    material.pop(drop, None)
                    pbr.pop(drop, None)
                writer.gltf["materials"].append(material)
                out_prim = {
                    "attributes": attributes,
                    "indices": writer.add_array(tri.reshape(-1), "SCALAR", target=34963),
                    "material": len(writer.gltf["materials"]) - 1,
                }
                if targets:
                    out_prim["targets"] = targets  # glTF forbids an empty targets array
                out_prims.append(out_prim)
                summary.append((mesh.get("name"), int(used.size), int(tri.shape[0]), len(targets)))
            out_mesh = {"name": mesh.get("name"), "primitives": out_prims}
            all_names = [names[i] for i in keep] + extra_names
            if all_names:
                out_mesh["weights"] = [0.0] * len(all_names)
                out_mesh["extras"] = {"targetNames": all_names}
            if landmark_extras:
                out_mesh.setdefault("extras", {})["landmarks"] = landmark_extras
            if subdivision_extras:
                out_mesh.setdefault("extras", {})["subdivision"] = subdivision_extras
            writer.gltf["meshes"].append(out_mesh)
            writer.gltf["nodes"].append({"name": node.get("name") or mesh.get("name"), "mesh": len(writer.gltf["meshes"]) - 1})
            writer.gltf["scenes"][0]["nodes"].append(len(writer.gltf["nodes"]) - 1)
    tmp = os.path.join(out_dir, "trustweave-head.tmp.glb")
    writer.save(tmp)
    digest = hashlib.sha256(open(tmp, "rb").read()).hexdigest()[:10]
    name = f"trustweave-head.{digest}.glb"
    final = os.path.join(out_dir, name)
    # versioned file name = cache busting: browsers/CDNs can never serve an older model under the new URL
    fallback = f"trustweave-head.{digest}.webp"
    for old in os.listdir(out_dir):
        if old.startswith("trustweave-head") and old.endswith((".glb", ".webp")) and old not in (name, fallback, os.path.basename(tmp)):
            os.remove(os.path.join(out_dir, old))
    os.replace(tmp, final)
    # static fallback picture rendered from this exact model (no WebGL / 3D failure); same hash = always a matching pair
    from preview_head import load_meshes
    import render_fallback
    render_fallback.render(load_meshes(final)).save(os.path.join(out_dir, fallback), "WEBP", quality=88, method=6)
    with open(f"{FRONTEND}/src/components/headModelAsset.js", "w", encoding="utf-8", newline="\n") as f:
        f.write("// Generated by scripts/build_landing_head.py - do not edit. The file names carry a content hash, so a\n"
                "// rebuilt model always gets new URLs and can never be served from an old browser or CDN cache.\n"
                f"export const HEAD_MODEL_URL = '/models/trustweave-head/{name}';\n"
                "// static picture of the same character (rendered from the model), used when WebGL / 3D is unavailable\n"
                f"export const HEAD_FALLBACK_URL = '/models/trustweave-head/{fallback}';\n")
    for row in summary:
        print("mesh %-14s verts %6d tris %6d morphs %d" % row)
    print("written", final, os.path.getsize(final) // 1024, "KB")


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main(sys.argv[1] if len(sys.argv) > 1 else f"{FRONTEND}/public/models/trustweave-head")
