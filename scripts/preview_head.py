"""
Offline preview of the landing-page head GLB: a small software rasteriser (NumPy + Pillow, no GPU, no browser).
Draws the real geometry with its real textures (alpha-tested hair/brows/lashes, z-buffer, simple key + fill light)
from the front, so geometry, hairstyle, face and shoulder edges can be checked as image files.
Usage: python preview_head.py <model.glb> <out.png> [yaw_degrees]
"""
import io
import math
import sys

import numpy as np
from PIL import Image

sys.path.insert(0, r"E:\TrustWave\scripts")
import build_landing_head as bh  # noqa: E402

W, H = 560, 700


def load_meshes(path):
    gltf, binary = bh.load(path)
    textures = {}

    def texture(index):
        if index not in textures:
            source = gltf["textures"][index]["source"]
            view = gltf["bufferViews"][gltf["images"][source]["bufferView"]]
            raw = binary[view["byteOffset"]:view["byteOffset"] + view["byteLength"]]
            textures[index] = np.asarray(Image.open(io.BytesIO(raw)).convert("RGBA")).astype(np.float32) / 255.0
        return textures[index]

    meshes = []
    for mesh in gltf["meshes"]:
        for prim in mesh["primitives"]:
            material = gltf["materials"][prim["material"]]
            pbr = material.get("pbrMetallicRoughness", {})
            tex = texture(pbr["baseColorTexture"]["index"]) if "baseColorTexture" in pbr else None
            meshes.append({
                "name": material.get("name", mesh["name"]),
                "pos": bh.accessor(gltf, binary, prim["attributes"]["POSITION"]).astype(np.float64),
                "nor": bh.accessor(gltf, binary, prim["attributes"]["NORMAL"]).astype(np.float64),
                "uv": bh.accessor(gltf, binary, prim["attributes"]["TEXCOORD_0"]).astype(np.float64),
                "tri": bh.accessor(gltf, binary, prim["indices"]).reshape(-1, 3),
                "tex": tex,
                "factor": np.array(pbr.get("baseColorFactor", [1, 1, 1, 1]), np.float64),
                "mask": material.get("alphaMode") in ("MASK", "BLEND"),
                "blend": material.get("alphaMode") == "BLEND",
                # per-vertex skin tones (COLOR_0) and mesh extras (landmarks, subdivision info), when present
                "col": (bh.accessor(gltf, binary, prim["attributes"]["COLOR_0"]).astype(np.float64)[:, :3]
                        if "COLOR_0" in prim["attributes"] else None),
                "extras": mesh.get("extras", {}),
            })
    return meshes


def render(meshes, yaw=0.0, colors=None):
    colors = colors or {}
    allpos = np.concatenate([m["pos"] for m in meshes])
    center = np.array([0.0, (allpos[:, 1].min() + allpos[:, 1].max()) / 2, 0.0])
    span = allpos[:, 1].max() - allpos[:, 1].min()
    scale = H * 0.9 / span
    c, s = math.cos(math.radians(yaw)), math.sin(math.radians(yaw))
    rot = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
    light = np.array([-0.45, 0.45, 0.77])
    light /= np.linalg.norm(light)

    image = np.zeros((H, W, 3)) + np.array([0.035, 0.045, 0.07])
    zbuf = np.full((H, W), -np.inf)
    order = sorted(meshes, key=lambda m: m["blend"])  # transparent cornea last
    for m in order:
        p = (m["pos"] - center) @ rot.T
        n = m["nor"] @ rot.T
        sx = W / 2 + p[:, 0] * scale
        sy = H / 2 - p[:, 1] * scale
        for tri in m["tri"]:
            x = sx[tri]
            y = sy[tri]
            z = p[tri, 2]
            x0, x1 = int(max(0, np.floor(x.min()))), int(min(W - 1, np.ceil(x.max())))
            y0, y1 = int(max(0, np.floor(y.min()))), int(min(H - 1, np.ceil(y.max())))
            if x0 > x1 or y0 > y1:
                continue
            area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0])
            if abs(area) < 1e-9:
                continue
            gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
            w0 = ((x[1] - gx) * (y[2] - gy) - (x[2] - gx) * (y[1] - gy)) / area
            w1 = ((x[2] - gx) * (y[0] - gy) - (x[0] - gx) * (y[2] - gy)) / area
            w2 = 1 - w0 - w1
            inside = (w0 >= 0) & (w1 >= 0) & (w2 >= 0)
            if not inside.any():
                continue
            zz = w0 * z[0] + w1 * z[1] + w2 * z[2]
            ys, xs = np.nonzero(inside)
            px, py = xs + x0, ys + y0
            zz = zz[inside]
            closer = zz > zbuf[py, px]
            if not closer.any():
                continue
            px, py, zz = px[closer], py[closer], zz[closer]
            b = np.stack([w0[inside][closer], w1[inside][closer], w2[inside][closer]], 1)
            uv = b @ m["uv"][tri]
            if m["tex"] is not None:
                th, tw = m["tex"].shape[:2]
                tu = np.clip((uv[:, 0] % 1) * (tw - 1), 0, tw - 1).astype(int)
                tv = np.clip((uv[:, 1] % 1) * (th - 1), 0, th - 1).astype(int)
                rgba = m["tex"][tv, tu] * m["factor"]
            else:
                rgba = np.tile(m["factor"], (len(px), 1))
            if m.get("col") is not None:
                rgba[:, :3] = rgba[:, :3] * (b @ m["col"][tri])
            if m["name"] in colors:
                rgba[:, :3] = rgba[:, :3] * np.array(colors[m["name"]])
            if m["mask"] and not m["blend"]:
                keep = rgba[:, 3] >= 0.5
                px, py, zz, rgba, b = px[keep], py[keep], zz[keep], rgba[keep], b[keep]
            nn = b @ n[tri]
            nn /= np.linalg.norm(nn, axis=1, keepdims=True) + 1e-9
            shade = 0.28 + 0.85 * np.clip(nn @ light, 0, 1)
            color = rgba[:, :3] * shade[:, None]
            if m["blend"]:
                a = np.clip(rgba[:, 3], 0.05, 0.3)[:, None]
                image[py, px] = image[py, px] * (1 - a) + color * a
            else:
                image[py, px] = color
                zbuf[py, px] = zz
    return Image.fromarray((np.clip(image, 0, 1) ** (1 / 1.6) * 255).astype(np.uint8))


if __name__ == "__main__":
    model, out = sys.argv[1], sys.argv[2]
    yaw = float(sys.argv[3]) if len(sys.argv) > 3 else 0.0
    render(load_meshes(model), yaw).save(out)
    print("saved", out)
