"""
TrustWeave brand mark: one geometry definition -> SVG + PNG favicons, Apple touch icon, manifest icons.
Concept: a protective shield (security) holding a woven "TW" path (a T bar joined to a W) whose joints are nodes
(interconnected digital evidence, AI). Midnight shield, teal edge, cyan weave. A simplified version (thicker strokes,
no nodes) is used at 16-32 px so the mark stays recognisable in a browser tab.

Usage: python build_brand.py   (writes frontend/public/brand/ and prints the version hash)
"""
import hashlib
import json
import os

from PIL import Image, ImageDraw

OUT = "E:/TrustWave/frontend/public/brand"

MIDNIGHT_TOP, MIDNIGHT_BOTTOM = (16, 36, 58), (8, 18, 32)
TEAL = (45, 212, 191)
CYAN = (126, 232, 245)
NODE = (230, 252, 255)

# geometry in a 64 x 64 box
SHIELD = "M32 4 L53 11.5 V29 C53 43.5 44 53.5 32 60 C20 53.5 11 43.5 11 29 V11.5 Z"
T_BAR = [(20.5, 21), (43.5, 21)]
W_PATH = [(21, 26), (26.2, 42.5), (32, 31), (37.8, 42.5), (43, 26)]
NODES = [(32, 21), (26.2, 42.5), (32, 31), (37.8, 42.5)]


def shield_points(steps=24):
    """Shield outline as polygon points (cubic curves sampled), matching SHIELD."""
    def cubic(p0, p1, p2, p3):
        return [tuple((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t ** 2 * c + t ** 3 * d
                      for a, b, c, d in zip(p0, p1, p2, p3)) for t in [i / steps for i in range(1, steps + 1)]]
    pts = [(32, 4), (53, 11.5), (53, 29)]
    pts += cubic((53, 29), (53, 43.5), (44, 53.5), (32, 60))
    pts += cubic((32, 60), (20, 53.5), (11, 43.5), (11, 29))
    pts += [(11, 11.5)]
    return pts


def svg(small=False):
    weave_w = 4.2 if small else 3.2
    edge_w = 3.4 if small else 2.6
    nodes = "" if small else "".join(f'<circle cx="{x}" cy="{y}" r="2.3" fill="#e6fcff"/>' for x, y in NODES)
    w = " ".join(f"{x},{y}" for x, y in W_PATH)
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="TrustWeave">'
        '<defs><linearGradient id="twg" x1="0" y1="0" x2="0" y2="1">'
        '<stop offset="0" stop-color="#10243a"/><stop offset="1" stop-color="#081220"/></linearGradient></defs>'
        f'<path d="{SHIELD}" fill="url(#twg)" stroke="#2dd4bf" stroke-width="{edge_w}" stroke-linejoin="round"/>'
        f'<g fill="none" stroke="#7ee8f5" stroke-width="{weave_w}" stroke-linecap="round" stroke-linejoin="round">'
        f'<path d="M{T_BAR[0][0]} {T_BAR[0][1]} H{T_BAR[1][0]}"/><path d="M32 21 V31"/>'
        f'<polyline points="{w}"/></g>{nodes}</svg>'
    )


def png(size, small=None, background=None, padding=0.0):
    """Rasterise the mark (8x supersampled). background: RGB tuple for a filled rounded square (Apple/maskable)."""
    small = size <= 32 if small is None else small
    ss = 8
    big = size * ss
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    if background:
        draw.rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * 0.22), fill=background + (255,))
    inner = big * (1 - 2 * padding)
    off = big * padding
    k = inner / 64.0

    def tp(p):
        return (off + p[0] * k, off + p[1] * k)

    poly = [tp(p) for p in shield_points()]
    # vertical midnight gradient clipped to the shield
    mask = Image.new("L", (big, big), 0)
    ImageDraw.Draw(mask).polygon(poly, fill=255)
    grad = Image.new("RGBA", (big, big))
    gd = ImageDraw.Draw(grad)
    for y in range(big):
        t = y / max(big - 1, 1)
        gd.line([(0, y), (big, y)], fill=tuple(int(a + (b - a) * t) for a, b in zip(MIDNIGHT_TOP, MIDNIGHT_BOTTOM)) + (255,))
    image.paste(grad, (0, 0), mask)
    edge = (3.4 if small else 2.6) * k
    draw.line(poly + [poly[0], poly[1]], fill=TEAL + (255,), width=max(1, int(round(edge))), joint="curve")
    weave = max(1, int(round((4.2 if small else 3.2) * k)))
    for line in ([T_BAR[0], T_BAR[1]], [(32, 21), (32, 31)], W_PATH):
        pts = [tp(p) for p in line]
        draw.line(pts, fill=CYAN + (255,), width=weave, joint="curve")
        for p in (pts[0], pts[-1]):  # round caps
            r = weave / 2
            draw.ellipse([p[0] - r, p[1] - r, p[0] + r, p[1] + r], fill=CYAN + (255,))
    if not small:
        for p in NODES:
            x, y = tp(p)
            r = 2.3 * k
            draw.ellipse([x - r, y - r, x + r, y + r], fill=NODE + (255,))
    return image.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    files = {
        "trustweave-mark.svg": svg().encode(),
        "favicon.svg": svg(small=True).encode(),
    }
    for name, data in files.items():
        open(os.path.join(OUT, name), "wb").write(data)
    png(16).save(os.path.join(OUT, "favicon-16.png"))
    png(32).save(os.path.join(OUT, "favicon-32.png"))
    png(180, small=False, background=(8, 15, 27), padding=0.12).save(os.path.join(OUT, "apple-touch-icon.png"))
    png(192, small=False, background=(8, 15, 27), padding=0.14).save(os.path.join(OUT, "icon-192.png"))
    png(512, small=False, background=(8, 15, 27), padding=0.14).save(os.path.join(OUT, "icon-512.png"))
    png(48).save(os.path.join(OUT, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
    manifest = {
        "name": "TrustWeave — Digital Trust Infrastructure",
        "short_name": "TrustWeave",
        "icons": [
            {"src": "/brand/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any maskable"},
            {"src": "/brand/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
        ],
        "theme_color": "#090e18",
        "background_color": "#090e18",
        "display": "standalone",
        "start_url": "/",
    }
    open(os.path.join(OUT, "site.webmanifest"), "w", encoding="utf-8").write(json.dumps(manifest, indent=2, ensure_ascii=False))
    digest = hashlib.sha256()
    for name in sorted(os.listdir(OUT)):
        digest.update(open(os.path.join(OUT, name), "rb").read())
    print(digest.hexdigest()[:10])


if __name__ == "__main__":
    main()
