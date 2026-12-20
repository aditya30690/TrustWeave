"""Research Phase 6 - experimental partial-manipulation screening (region-based AI signals), on demand only.

The production detectors are run, unchanged, on overlapping patches of the image (plus the whole image). A patch
score is the detector's own AI score for that crop. Patch scores are spread onto a cell grid (each cell = mean of
the patches covering its centre) to draw a heatmap.

What this is NOT: a validated localiser. The detectors were trained on whole images, not on patches or on partially
edited images; patch scores are out-of-distribution, no localisation accuracy has been measured, and a high regional
score is a signal to inspect, not a confirmed manipulated region.
"""

from __future__ import annotations

import time
from typing import Callable

from PIL import Image

THRESHOLD = 0.5  # the production decision threshold of all three detectors
MIN_PATCH = 224  # no patch smaller than the detectors' input size
CELLS = 8
DENSITIES = {
    "coarse": {"positions": 3, "window": 0.5, "label": "3×3 patches, 50% of the image each"},
    "fine": {"positions": 4, "window": 0.4, "label": "4×4 patches, 40% of the image each"},
}
MAX_DETECTORS = 3

LIMITATIONS = [
    "Experimental. The detectors were trained on whole images; scores on patches are outside their training "
    "conditions, and no localisation accuracy has been measured for TrustWeave.",
    "A high regional score is a regional AI signal to inspect, not a confirmed manipulated or generated region.",
    "Scores are the detectors' raw outputs on a 0–1 scale with a 0.5 decision threshold; they are not calibrated "
    "probabilities, and the distance from 0.5 is not a measure of reliability.",
    "Patches overlap, so neighbouring cells share evidence; small edits can be missed and textured or blurred areas "
    "can score high without any manipulation.",
]


def patch_boxes(width: int, height: int, density: str) -> list[tuple[int, int, int, int]]:
    """Overlapping patches (row-major). Each side is at least MIN_PATCH px (or the whole side, if shorter)."""
    spec = DENSITIES[density]
    n = spec["positions"]
    pw = min(width, max(MIN_PATCH, round(width * spec["window"])))
    ph = min(height, max(MIN_PATCH, round(height * spec["window"])))
    lefts = sorted({round(i * (width - pw) / (n - 1)) for i in range(n)})
    tops = sorted({round(i * (height - ph) / (n - 1)) for i in range(n)})
    return [(x, y, x + pw, y + ph) for y in tops for x in lefts]


def cell_map(boxes: list[tuple[int, int, int, int]], scores: list[float], width: int, height: int, cells: int = CELLS):
    grid = []
    for r in range(cells):
        cy = (r + 0.5) * height / cells
        row = []
        for c in range(cells):
            cx = (c + 0.5) * width / cells
            covering = [s for (x0, y0, x1, y1), s in zip(boxes, scores) if x0 <= cx < x1 and y0 <= cy < y1]
            row.append(sum(covering) / len(covering) if covering else None)
        grid.append(row)
    return grid


def summarise(whole: dict[str, float], patches: list[dict]) -> dict:
    """Structured findings (the UI turns these into plain language)."""
    per = {}
    for det, overall in whole.items():
        scores = [p["scores"][det] for p in patches]
        top = max(range(len(scores)), key=scores.__getitem__)
        per[det] = {
            "whole": overall,
            "max": scores[top], "max_patch": top,
            "min": min(scores), "mean": sum(scores) / len(scores),
            "spread": max(scores) - min(scores),
            "patches_above": sum(s >= THRESHOLD for s in scores),
            "regional_signal": scores[top] >= THRESHOLD and overall < THRESHOLD,
        }
    detectors = list(whole)
    agreed = disagreed = 0
    for p in patches:
        flagged = [d for d in detectors if p["scores"][d] >= THRESHOLD]
        p["flagged_by"] = flagged
        if len(detectors) > 1 and 0 < len(flagged) < len(detectors):
            disagreed += 1
        elif flagged and len(flagged) == len(detectors):
            agreed += 1
    return {
        "detectors": per,
        "patches": len(patches),
        "patches_all_detectors_above": agreed,
        "patches_detectors_disagree": disagreed if len(detectors) > 1 else None,
        "any_regional_signal": any(v["regional_signal"] for v in per.values()),
    }


def scan(image: Image.Image, scorers: dict[str, Callable[[Image.Image], float]], density: str = "coarse",
         check: Callable[[int, int], None] | None = None) -> dict:
    if density not in DENSITIES:
        raise ValueError(f"density must be one of {list(DENSITIES)}")
    if not 1 <= len(scorers) <= MAX_DETECTORS:
        raise ValueError("choose 1 to 3 detectors")
    check = check or (lambda done, total: None)
    started = time.perf_counter()
    image = image.convert("RGB")
    width, height = image.size
    boxes = patch_boxes(width, height, density)
    total = len(scorers) * (len(boxes) + 1)
    done = 0
    whole: dict[str, float] = {}
    patches = [{"box": [x0 / width, y0 / height, x1 / width, y1 / height], "scores": {}} for x0, y0, x1, y1 in boxes]
    for det, score in scorers.items():
        check(done, total)
        whole[det] = float(score(image))
        done += 1
        for patch, box in zip(patches, boxes):
            check(done, total)
            patch["scores"][det] = float(score(image.crop(box)))
            done += 1
    check(done, total)
    heatmaps = {det: cell_map(boxes, [p["scores"][det] for p in patches], width, height) for det in scorers}
    return {
        "density": density,
        "density_label": DENSITIES[density]["label"],
        "patch_px": [boxes[0][2] - boxes[0][0], boxes[0][3] - boxes[0][1]],
        "image_size": [width, height],
        "threshold": THRESHOLD,
        "whole": whole,
        "patches": patches,
        "heatmaps": {"rows": CELLS, "cols": CELLS, "values": heatmaps},
        "findings": summarise(whole, patches),
        "runs": total,
        "seconds": round(time.perf_counter() - started, 2),
        "limitations": LIMITATIONS,
        "experimental": True,
    }
