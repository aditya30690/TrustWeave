"""
Static fallback picture of the landing-page character, rendered offline from the SAME GLB the 3D scene uses
(NumPy + Pillow; no browser, no GPU). Shown when WebGL is unavailable or the 3D head fails, so the fallback always
matches the 3D character.

The shading mirrors frontend/src/components/RealisticHead.jsx as closely as a small software renderer can: the same
lights (direction, colour, intensity), three.js conventions (sRGB textures/colours decoded to linear, Lambert BRDF =
albedo / pi, hemisphere + ambient light, ACES Filmic tone mapping as React Three Fiber uses by default), and the same
synthetic-half constants (holo tone, grid, seam, rim, wireframe). Keep SURFACE / LIGHTS in sync with the JSX.

Also usable as an approximate offline preview of the live look:  python render_fallback.py <model.glb> <out.webp|png>
"""
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, r"E:\TrustWave\scripts")
from preview_head import load_meshes  # noqa: E402

SS = 2  # supersampling factor (anti-aliasing)
W, H = 760 * SS, 960 * SS
Y_TOP, Y_BOTTOM = 1.705, 1.27  # framing, model metres
FADE_FROM, FADE_TO = 1.33, 1.43


def srgb_to_linear(c):
    c = np.asarray(c, np.float64)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def hex_linear(code):
    return srgb_to_linear([int(code[i:i + 2], 16) / 255 for i in (1, 3, 5)])


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def aces(color):
    """three.js ACESFilmicToneMapping (exposure 1)."""
    color = color / 0.6
    inp = np.array([[0.59719, 0.35458, 0.04823], [0.07600, 0.90834, 0.01566], [0.02840, 0.13383, 0.83777]])
    out = np.array([[1.60475, -0.53108, -0.07367], [-0.10208, 1.10813, -0.00605], [-0.00327, -0.07276, 1.07602]])
    v = color @ inp.T
    a = v * (v + 0.0245786) - 0.000090537
    b = v * (0.983729 * v + 0.4329510) + 0.238081
    return np.clip((a / b) @ out.T, 0, 1)


# ---- keep in sync with RealisticHead.jsx ----
def _dir(v):
    v = np.array(v, np.float64)
    return v / np.linalg.norm(v)


LIGHTS = [  # (direction towards the light, linear colour * intensity)
    (_dir([-3.2, 2.2, 4]), hex_linear("#fff0e4") * 1.6),
    (_dir([3.6, 1.2, -2.6]), hex_linear("#2fd6e6") * 1.35),
    (_dir([2.2, -1.4, 1.5]), hex_linear("#8b6cf6") * 0.3),
    (_dir([0.2, 0.4, 6]), hex_linear("#ffffff") * 0.33),  # point catchlight, approximated as directional
]
HEMI = (hex_linear("#cbd5e6"), hex_linear("#140e0b"), 0.46)
AMBIENT = 0.14
ENV = 0.55  # rough average radiance of three's RoomEnvironment, times each material's envMapIntensity
CYAN, VIOLET = hex_linear("#2fd6e6"), hex_linear("#8b6cf6")
SURFACE = {  # holo, grid scale, grid glow  (RealisticHead.jsx SURFACE)
    "skin": (0.5, 90.0, 0.08), "hair": (0.5, 90.0, 0.0), "detail": (0.35, 90.0, 0.0),
    "iris": (0.2, 90.0, 0.0), "cloth": (0.45, 60.0, 0.0),
}
SEAM, IRIS_GLOW, RIM, SCATTER = 0.06, 0.08, 0.14, 0.035
SKIN_WRAP = np.array([0.46, 0.2, 0.13])  # per-channel wrapped diffuse (the JSX's subsurface approximation)
MATERIALS = {  # name -> (surface, colour override (sRGB hex) or None = texture * factor, envMapIntensity, ignore factor)
    "Skin": ("skin", None, 0.24, True),
    "Hair_ponytail01": ("hair", "#5b4433", 0.32, False),
    "Iris": ("iris", "#8a6a3c", 0.6, False),
    "Eye": ("detail", "#ece4dc", 0.55, False),
    "Cloth_knit": ("cloth", None, 0.12, False),
}
WIRE_OPACITY, PATH_OPACITY = 0.07, 0.34


def configure(**overrides):
    globals().update(overrides)


def render(meshes):
    scale = H / (Y_TOP - Y_BOTTOM)
    cx = W / 2
    albedo = np.zeros((H, W, 3))
    normal = np.zeros((H, W, 3))
    position = np.zeros((H, W, 3))
    surface = np.full((H, W), "", dtype=object)
    env = np.zeros((H, W))
    alpha = np.zeros((H, W))
    zbuf = np.full((H, W), -np.inf)
    cornea = np.zeros((H, W))

    for m in sorted(meshes, key=lambda m: m["blend"]):
        p, n = m["pos"], m["nor"]
        sx = cx + p[:, 0] * scale
        sy = (Y_TOP - p[:, 1]) * scale
        kind, override, env_i, no_factor = MATERIALS.get(m["name"], ("detail", None, 0.2, False))
        tex = srgb_to_linear(m["tex"][..., :3]) if m["tex"] is not None else None
        factor = np.ones(3) if no_factor else m["factor"][:3]  # glTF factors are already linear
        if override:
            factor = hex_linear(override)
        for tri in m["tri"]:
            x, y, z = sx[tri], sy[tri], p[tri, 2]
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
            ys, xs = np.nonzero(inside)
            px, py = xs + x0, ys + y0
            b = np.stack([w0[inside], w1[inside], w2[inside]], 1)
            zz = b @ z
            closer = zz > zbuf[py, px]
            if not closer.any():
                continue
            px, py, zz, b = px[closer], py[closer], zz[closer], b[closer]
            if m["blend"]:  # cornea: only remembered for a small specular glint
                cornea[py, px] = 1.0
                continue
            uv = b @ m["uv"][tri]
            if tex is not None:
                th, tw = tex.shape[:2]
                tu = np.clip((uv[:, 0] % 1) * (tw - 1), 0, tw - 1).astype(int)
                tv = np.clip((uv[:, 1] % 1) * (th - 1), 0, th - 1).astype(int)
                rgb = tex[tv, tu] * factor
                a = m["tex"][tv, tu, 3]
            else:
                rgb = np.tile(factor, (len(px), 1))
                a = np.ones(len(px))
            if m.get("col") is not None:  # regional skin tones (vertexColors in the JSX)
                rgb = rgb * (b @ m["col"][tri])
            if m["mask"]:
                keep = a >= 0.5
                px, py, zz, b, rgb = px[keep], py[keep], zz[keep], b[keep], rgb[keep]
            nn = b @ n[tri]
            nn /= np.linalg.norm(nn, axis=1, keepdims=True) + 1e-9
            pos = b @ p[tri]
            albedo[py, px] = rgb
            normal[py, px] = nn
            position[py, px] = pos
            surface[py, px] = kind
            env[py, px] = env_i
            alpha[py, px] = smoothstep(FADE_FROM, FADE_TO, pos[:, 1]) if kind == "cloth" else 1.0
            zbuf[py, px] = zz

    covered = alpha > 0
    ox, oy = position[..., 0], position[..., 1]
    side = smoothstep(-0.012, 0.012, ox) * covered
    holo_amt = np.zeros((H, W))
    grid_scale = np.ones((H, W))
    grid_glow = np.zeros((H, W))
    for kind, (holo, gs, gg) in SURFACE.items():
        mask = surface == kind
        holo_amt[mask], grid_scale[mask], grid_glow[mask] = holo, gs, gg

    # map_fragment: the same surface, cooled into a deep blue-teal hologram
    luma = (albedo @ np.array([0.299, 0.587, 0.114]))[..., None]
    holo_col = np.array([0.03, 0.06, 0.11]) + (np.array([0.12, 0.27, 0.36]) - np.array([0.03, 0.06, 0.11])) * np.clip(luma * 1.4, 0, 1)
    diffuse = albedo + (holo_col - albedo) * (side * holo_amt)[..., None]

    # direct + hemisphere + ambient + env (Lambert: albedo / pi)
    irradiance = np.zeros((H, W, 3))
    is_skin = (surface == "skin")[..., None]
    for direction, colour in LIGHTS:
        nl = (normal @ direction)[..., None]
        lambert = np.clip(nl, 0, 1)
        wrapped = np.clip((nl + SKIN_WRAP) / (1 + SKIN_WRAP), 0, 1) / (1 + SKIN_WRAP * 0.5)
        irradiance += np.where(is_skin, wrapped, lambert) * colour
    sky, ground, hemi_i = HEMI
    w = (0.5 * normal[..., 1] + 0.5)[..., None]
    irradiance += (ground + (sky - ground) * w) * hemi_i + AMBIENT
    color = diffuse * irradiance / np.pi + diffuse * (env * ENV)[..., None]
    # small skin / eye specular from the key light
    half = _dir(LIGHTS[0][0] + np.array([0, 0, 1]))
    spec = np.clip(normal @ half, 0, 1)
    color += ((surface == "skin") * 0.035 * spec ** 30 + (surface == "detail") * 0.15 * spec ** 80)[..., None] * LIGHTS[0][1]
    color += (cornea * covered * 0.5 * spec ** 200)[..., None]

    # emissive: grid, seam, iris glow, warm scatter
    def grid_at(axis_values):
        g = np.abs(np.modf(axis_values * grid_scale)[0])
        return np.abs(g - 0.5)

    gmin = np.minimum(grid_at(position[..., 0]), grid_at(position[..., 1]))  # x/y lines only: no contour curves
    grid = (1 - smoothstep(0, 0.03, gmin)) * (oy > 1.43)  # face and head only, never the clothing
    color += (grid * grid_glow * side)[..., None] * CYAN
    seam = (1 - smoothstep(0.0, 0.01, np.abs(ox))) * covered
    color += (seam * (oy > 1.43))[..., None] * (CYAN + (VIOLET - CYAN) * 0.35) * SEAM
    color += ((surface == "iris") * side * IRIS_GLOW)[..., None] * CYAN
    color += diffuse * np.array([0.9, 0.32, 0.22]) * SCATTER * ((surface == "skin") * (1 - side))[..., None]
    # dithering_fragment: rim on the synthetic half
    rim = (1 - np.clip(normal[..., 2], 0, 1)) ** 2.6
    color += (rim * RIM * side)[..., None] * (CYAN + (VIOLET - CYAN) * 0.3)

    out = aces(color)
    # reconstruction overlay (RealisticHead.jsx buildLayers): fine mesh = the original (pre-subdivision) face edges,
    # tracking landmarks and the surface paths between them, synthetic half only, depth-tested
    skin = next(m for m in meshes if m["name"] == "Skin")
    p = skin["pos"]
    sx, sy = cx + p[:, 0] * scale, (Y_TOP - p[:, 1]) * scale
    extras = skin.get("extras", {})

    def visible(i, j):
        c = (p[i] + p[j]) / 2
        ix, iy = int(cx + c[0] * scale), int((Y_TOP - c[1]) * scale)
        return 0 <= ix < W and 0 <= iy < H and zbuf[iy, ix] <= c[2] + 0.002

    def layer(segments, width, blur, opacity):
        img = Image.new("L", (W, H), 0)
        draw = ImageDraw.Draw(img)
        for i, j in segments:
            if max(p[i, 0], p[j, 0]) < 0.012 or min(p[i, 0], p[j, 0]) < 0.003 or min(p[i, 1], p[j, 1]) < 1.42 or not visible(i, j):
                continue
            draw.line([(sx[i], sy[i]), (sx[j], sy[j])], fill=255, width=width)
        return np.asarray(img.filter(ImageFilter.GaussianBlur(blur))).astype(np.float64) / 255.0 * opacity

    corner = extras.get("subdivision", {}).get("cornerTriangles", 0)
    tris = skin["tri"][:corner] if corner else skin["tri"]
    edges = set()
    for tri in tris:
        a, b, c = (int(v) for v in tri)
        if p[a, 0] < 0.008 or p[a, 1] < 1.42:
            continue
        for e in ([(a, b), (a, c)] if corner else [(a, b), (b, c), (c, a)]):
            edges.add(tuple(sorted(e)))
    wire = layer(edges, SS, 0.5, WIRE_OPACITY)
    marks = extras.get("landmarks", {})
    path_segments = [(path[k - 1], path[k]) for path in marks.get("paths", []) for k in range(1, len(path))]
    paths = layer(path_segments, SS, 0.6, PATH_OPACITY)
    dots = Image.new("L", (W, H), 0)
    draw = ImageDraw.Draw(dots)
    points = set(marks.get("index", []))
    for path in marks.get("paths", []):
        points.update(path[6:len(path) - 5:8])
    for i in points:
        if p[i, 0] < 0.001 or not visible(i, i):
            continue
        r = 1.7 * SS
        draw.ellipse([sx[i] - r, sy[i] - r, sx[i] + r, sy[i] + r], fill=255)
    dots = np.asarray(dots.filter(ImageFilter.GaussianBlur(0.8))).astype(np.float64) / 255.0 * 0.85

    rgb = linear_to_srgb(out)
    for amount, code in ((wire, "#7ee8f5"), (paths, "#5fe3f0"), (dots, "#c8f7fc")):  # additive, like the JSX
        rgb = rgb + linear_to_srgb(hex_linear(code)) * amount[..., None]

    image = Image.fromarray((np.dstack([np.clip(rgb, 0, 1), alpha]) * 255).astype(np.uint8), "RGBA")
    return image.resize((W // SS, H // SS), Image.LANCZOS)


if __name__ == "__main__":
    image = render(load_meshes(sys.argv[1]))
    if sys.argv[2].endswith(".webp"):
        image.save(sys.argv[2], "WEBP", quality=88, method=6)
    else:
        image.save(sys.argv[2])
    print("saved", sys.argv[2], image.size)
