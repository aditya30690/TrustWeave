"""Research Phase 5 - explainability (XAI), on demand only; never part of normal verification.

Methods (each computed from the production model itself; nothing is drawn or estimated):

* occlusion  - occlusion sensitivity, for every detector. The image is split into a grid; each cell in turn is
               replaced by a heavily blurred copy of itself and the detector's own AI probability is measured again.
               value = baseline probability - probability with that cell hidden
               (> 0: the cell pushed the answer towards "AI-generated"; < 0: towards "authentic").
               Costs grid*grid + 1 detector runs.
* gradient   - gradient x input attribution of the AI logit, only where the model is differentiable end-to-end in
               PyTorch (UnivFD). One forward + backward pass. Covers the 224x224 centre crop that UnivFD analyses.

Unsupported (stated, not faked): Grad-CAM/gradients for Detectra-OpenFake (ONNX Runtime has no gradients) and for
Smaug (its multi-crop wrapper does not expose a differentiable input). A heatmap shows what influenced the model's
score; it is NOT a map of confirmed manipulated regions.
"""

from __future__ import annotations

import time
from typing import Callable

from PIL import Image, ImageFilter

DETECTORS = ("detectra", "smaug", "univfd")
GRID_CHOICES = (3, 4, 5, 6, 7)
DEFAULT_GRID = 5
UNIVFD_CROP = 224

SUPPORT = {
    "detectra": {
        "name": "Detectra-OpenFake",
        "methods": {"occlusion": True, "gradient": False},
        "unsupported_reason": "Gradient methods (Grad-CAM, saliency) are not possible: the model runs in ONNX Runtime, "
                              "which does not compute gradients.",
    },
    "smaug": {
        "name": "Smaug",
        "methods": {"occlusion": True, "gradient": False},
        "unsupported_reason": "Gradient methods are not supported: Smaug's multi-crop wrapper does not expose a "
                              "differentiable input.",
    },
    "univfd": {
        "name": "UnivFD",
        "methods": {"occlusion": True, "gradient": True},
        "unsupported_reason": "",
    },
}

METHODS = {
    "occlusion": "Occlusion sensitivity: each grid cell is blurred in turn and the change in the detector's AI "
                 "probability is measured. Model-agnostic; uses the production model and preprocessing.",
    "gradient": "Gradient x input: how strongly each pixel of the analysed 224x224 centre crop moves the model's AI "
                "logit. One pass; only for PyTorch models.",
}

LIMITATIONS = [
    "A heatmap shows which regions influenced this detector's score. It does not show where an image was edited "
    "or generated, and it is not proof of manipulation.",
    "Occlusion replaces regions with a blurred copy; the model may react to the blur itself. Small grids give "
    "coarse maps.",
    "Gradient maps are noisy and local; they describe the model's sensitivity, not image content.",
    "Different detectors look at different cues, so their maps are expected to differ.",
    "Scores are each detector's raw output on a 0-1 scale with a 0.5 decision threshold. They are not calibrated "
    "probabilities, so the distance from 0.5 is not a measure of how reliable an answer is.",
]


class Unsupported(ValueError):
    """The requested detector/method combination is not supported (the reason is user-facing)."""


def check_supported(detector: str, method: str) -> None:
    if detector not in SUPPORT:
        raise Unsupported(f"Unknown detector {detector!r}.")
    if method not in METHODS:
        raise Unsupported(f"Unknown method {method!r}.")
    if not SUPPORT[detector]["methods"][method]:
        raise Unsupported(SUPPORT[detector]["unsupported_reason"])


def cell_boxes(width: int, height: int, grid: int) -> list[tuple[int, int, int, int]]:
    """Row-major boxes covering the whole image (edges absorb the rounding)."""
    xs = [round(width * i / grid) for i in range(grid + 1)]
    ys = [round(height * i / grid) for i in range(grid + 1)]
    return [(xs[c], ys[r], xs[c + 1], ys[r + 1]) for r in range(grid) for c in range(grid)]


def occlusion_map(image: Image.Image, score: Callable[[Image.Image], float], grid: int = DEFAULT_GRID,
                  check: Callable[[int, int], None] | None = None) -> dict:
    if grid not in GRID_CHOICES:
        raise Unsupported(f"Grid must be one of {GRID_CHOICES}.")
    image = image.convert("RGB")
    width, height = image.size
    total = grid * grid + 1
    check = check or (lambda done, total: None)
    check(0, total)
    baseline = float(score(image))
    radius = max(4.0, max(width, height) / grid / 2)
    blurred = image.filter(ImageFilter.GaussianBlur(radius))
    flat = []
    for index, box in enumerate(cell_boxes(width, height, grid), start=1):
        check(index, total)
        occluded = image.copy()
        occluded.paste(blurred.crop(box), box[:2])
        flat.append(baseline - float(score(occluded)))
    return {
        "baseline": baseline,
        "rows": grid,
        "cols": grid,
        "values": [flat[r * grid:(r + 1) * grid] for r in range(grid)],
        "box": [0.0, 0.0, 1.0, 1.0],  # fractions of the image: left, top, right, bottom
        "passes": grid * grid + 1,
        "units": "change in AI probability",
        "params": {"grid": grid, "fill": "gaussian_blur", "blur_radius_px": round(radius, 1)},
    }


def centre_crop_box(width: int, height: int, size: int = UNIVFD_CROP) -> list[float]:
    """The region torchvision's CenterCrop(size) analyses, as fractions of the image. A side shorter than `size`
    is zero-padded by torchvision ((size - side) // 2 before the image), so the box then extends past the image."""
    def start(side: int) -> int:
        return -((size - side) // 2) if side < size else int(round((side - size) / 2.0))

    left, top = start(width), start(height)
    return [left / width, top / height, (left + size) / width, (top + size) / height]


def gradient_map(image: Image.Image, model, transform, lock, pool: int = 8) -> dict:
    """Gradient x input of the AI logit w.r.t. the preprocessed input (no parameter gradients are stored)."""
    import torch

    image = image.convert("RGB")
    tensor = transform(image).unsqueeze(0)
    tensor.requires_grad_(True)
    with lock, torch.enable_grad():
        logit = model(tensor).flatten()[0]
        if not logit.requires_grad:
            raise Unsupported("The model's output is not differentiable with respect to its input.")
        (grad,) = torch.autograd.grad(logit, tensor)
    attribution = (grad * tensor.detach()).sum(dim=1)[0]  # H x W, logit units
    pooled = torch.nn.functional.avg_pool2d(attribution[None, None], pool)[0, 0]
    return {
        "baseline": float(torch.sigmoid(logit.detach())),
        "rows": int(pooled.shape[0]),
        "cols": int(pooled.shape[1]),
        "values": [[float(v) for v in row] for row in pooled],
        "box": centre_crop_box(*image.size),
        "passes": 1,
        "units": "gradient x input (AI logit)",
        "params": {"crop": UNIVFD_CROP, "pool": pool},
    }


def production_scorer(detector: str) -> Callable[[Image.Image], float]:
    """The production detector's AI probability (lazy imports: tests never load a model)."""
    if detector == "detectra":
        from app.services.ai_image_detector import get_detector

        return lambda image: get_detector().analyse(image)["ai_score"]
    if detector == "smaug":
        from app.services.smaug_image_detector import get_smaug_detector

        return lambda image: get_smaug_detector().analyse(image)["ai_score"]
    from app.services.univfd_image_detector import get_univfd_detector

    return lambda image: get_univfd_detector().analyse(image)["ai_score"]


def explain(image: Image.Image, detector: str, method: str, grid: int = DEFAULT_GRID, scorer=None, gradient=None,
            check: Callable[[int, int], None] | None = None) -> dict:
    """Runs one explanation. `scorer`/`gradient` can be replaced in tests."""
    check_supported(detector, method)
    started = time.perf_counter()
    score = scorer or production_scorer(detector)
    if method == "occlusion":
        heatmap = occlusion_map(image, score, grid, check)
    else:
        if gradient is None:
            from app.services.univfd_image_detector import get_univfd_detector

            model = get_univfd_detector()
            score(image)  # loads the model through the production path (memory checks) and records the score
            if model.model is None:
                raise RuntimeError("UnivFD was unloaded to free memory; please try again.")
            gradient = lambda img: gradient_map(img, model.model, model.transform, model.inference_lock)  # noqa: E731
        if check:
            check(1, 2)
        heatmap = gradient(image)
    baseline = heatmap["baseline"]
    return {
        "detector": detector,
        "detector_name": SUPPORT[detector]["name"],
        "method": method,
        "method_description": METHODS[method],
        "ai_score": baseline,
        "prediction": "ai" if baseline >= 0.5 else "real",
        "threshold": 0.5,
        "heatmap": heatmap,
        "image_size": list(image.size),
        "seconds": round(time.perf_counter() - started, 2),
        "limitations": LIMITATIONS,
    }
