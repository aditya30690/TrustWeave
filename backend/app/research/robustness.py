"""Robustness testing (Research Lab, offline): how detector answers change when an image is degraded.

Every transform works on an in-memory copy (PIL); dataset files are only read, never modified or written.
Parameters are fixed and listed in the saved result, and the Gaussian noise uses a seed per image, so a run can be
repeated exactly. The social-media transform is a *simulation* (downscale to 1080 px + JPEG 4:2:0 + a second JPEG
pass), not any platform's real pipeline.
"""

from __future__ import annotations

import io
import math
import random
from dataclasses import dataclass, field

DEFAULT_SEED = 20261220


@dataclass(frozen=True)
class Transform:
    key: str
    label: str
    family: str
    params: dict = field(default_factory=dict)


def _jpeg(image, quality: int, subsampling: int = 0):
    from PIL import Image

    buffer = io.BytesIO()
    image.convert("RGB").save(buffer, format="JPEG", quality=quality, subsampling=subsampling)
    buffer.seek(0)
    with Image.open(buffer) as decoded:
        return decoded.convert("RGB")


def _rescale(image, scale: float):
    from PIL import Image

    width, height = image.size
    small = image.resize((max(1, round(width * scale)), max(1, round(height * scale))), Image.Resampling.BICUBIC)
    return small.resize((width, height), Image.Resampling.BICUBIC)


def _noise(image, sigma: float, seed: int):
    import numpy as np
    from PIL import Image

    rng = np.random.default_rng(seed)
    pixels = np.asarray(image.convert("RGB"), dtype=np.float32)
    noisy = pixels + rng.normal(0.0, sigma, pixels.shape)
    return Image.fromarray(np.clip(noisy, 0, 255).astype(np.uint8))


def _blur(image, radius: float):
    from PIL import ImageFilter

    return image.filter(ImageFilter.GaussianBlur(radius))


def _crop(image, keep: float):
    width, height = image.size
    w, h = max(1, round(width * keep)), max(1, round(height * keep))
    left, top = (width - w) // 2, (height - h) // 2
    return image.crop((left, top, left + w, top + h))


def _rotate(image, degrees: float):
    from PIL import Image

    # rotate, then crop the largest centred area without empty corners
    rotated = image.rotate(degrees, resample=Image.Resampling.BICUBIC, expand=False)
    a = math.radians(abs(degrees))
    width, height = image.size
    keep = 1 / (math.cos(a) + math.sin(a) * max(width / height, height / width))
    return _crop(rotated, keep)


def _enhance(image, kind: str, factor: float):
    from PIL import ImageEnhance

    return getattr(ImageEnhance, kind)(image).enhance(factor)


def _social(image, max_side: int, first_quality: int, second_quality: int):
    from PIL import Image

    width, height = image.size
    scale = min(1.0, max_side / max(width, height))
    if scale < 1:
        image = image.resize((round(width * scale), round(height * scale)), Image.Resampling.LANCZOS)
    return _jpeg(_jpeg(image, first_quality, subsampling=2), second_quality, subsampling=2)


TRANSFORMS: tuple[Transform, ...] = (
    Transform("jpeg_90", "JPEG quality 90", "compression", {"quality": 90}),
    Transform("jpeg_70", "JPEG quality 70", "compression", {"quality": 70}),
    Transform("jpeg_50", "JPEG quality 50", "compression", {"quality": 50}),
    Transform("jpeg_30", "JPEG quality 30", "compression", {"quality": 30}),
    Transform("resize_75", "Resolution 75%", "resize", {"scale": 0.75}),
    Transform("resize_50", "Resolution 50%", "resize", {"scale": 0.5}),
    Transform("resize_25", "Resolution 25%", "resize", {"scale": 0.25}),
    Transform("noise_5", "Gaussian noise σ=5", "noise", {"sigma": 5}),
    Transform("noise_15", "Gaussian noise σ=15", "noise", {"sigma": 15}),
    Transform("blur_1", "Gaussian blur r=1", "blur", {"radius": 1.0}),
    Transform("blur_2", "Gaussian blur r=2", "blur", {"radius": 2.0}),
    Transform("crop_90", "Centre crop 90%", "crop", {"keep": 0.9}),
    Transform("crop_70", "Centre crop 70%", "crop", {"keep": 0.7}),
    Transform("rotate_5", "Rotation 5°", "rotation", {"degrees": 5}),
    Transform("rotate_15", "Rotation 15°", "rotation", {"degrees": 15}),
    Transform("brightness_70", "Brightness 70%", "colour", {"kind": "Brightness", "factor": 0.7}),
    Transform("brightness_130", "Brightness 130%", "colour", {"kind": "Brightness", "factor": 1.3}),
    Transform("contrast_70", "Contrast 70%", "colour", {"kind": "Contrast", "factor": 0.7}),
    Transform("contrast_130", "Contrast 130%", "colour", {"kind": "Contrast", "factor": 1.3}),
    Transform("social_media", "Simulated social-media upload", "social",
              {"max_side": 1080, "first_quality": 75, "second_quality": 85, "chroma_subsampling": "4:2:0"}),
)
BY_KEY = {t.key: t for t in TRANSFORMS}
# A small default set (each transform repeats the full analysis of every image).
QUICK = ("jpeg_70", "jpeg_30", "resize_50", "noise_15", "blur_2", "crop_70", "rotate_15", "contrast_70", "social_media")


def select(keys: str | None) -> list[Transform]:
    """`None`/"quick" -> QUICK, "all" -> every transform, else a comma-separated list of keys."""
    if not keys or keys == "quick":
        names = QUICK
    elif keys == "all":
        names = tuple(BY_KEY)
    else:
        names = tuple(k.strip() for k in keys.split(",") if k.strip())
    unknown = [n for n in names if n not in BY_KEY]
    if unknown:
        raise ValueError(f"unknown transform(s): {', '.join(unknown)}; choose from {', '.join(BY_KEY)}")
    return [BY_KEY[n] for n in names]


def sample_seed(seed: int, index: int, key: str) -> int:
    return random.Random(f"{seed}:{index}:{key}").randrange(2**32)


def apply(transform: Transform, image, *, seed: int = DEFAULT_SEED, index: int = 0):
    """A new, degraded copy of `image` (the input is never changed)."""
    p = transform.params
    image = image.copy()
    match transform.family:
        case "compression":
            return _jpeg(image, p["quality"])
        case "resize":
            return _rescale(image, p["scale"])
        case "noise":
            return _noise(image, p["sigma"], sample_seed(seed, index, transform.key))
        case "blur":
            return _blur(image, p["radius"])
        case "crop":
            return _crop(image, p["keep"])
        case "rotation":
            return _rotate(image, p["degrees"])
        case "colour":
            return _enhance(image, p["kind"], p["factor"])
        case "social":
            return _social(image, p["max_side"], p["first_quality"], p["second_quality"])
    raise ValueError(f"unknown transform family {transform.family!r}")


def settings(transforms: list[Transform], seed: int) -> dict:
    return {
        "seed": seed,
        "transforms": [{"key": t.key, "label": t.label, "family": t.family, "params": t.params} for t in transforms],
        "note": "Transforms are applied in memory to copies of the images; the dataset files are not modified.",
    }


def prediction_change_rate(original: list[str], modified: list[str]) -> float | None:
    """Share of images whose answer changed (an abstention counts as an answer)."""
    return sum(a != b for a, b in zip(original, modified)) / len(original) if original else None


def mean_abs_shift(original: list[float | None], modified: list[float | None]) -> float | None:
    pairs = [(a, b) for a, b in zip(original, modified) if a is not None and b is not None]
    return sum(abs(a - b) for a, b in pairs) / len(pairs) if pairs else None


def degradation(original_metrics: dict, modified_metrics: dict) -> dict:
    """Change of accuracy and F1 versus the original images (negative = worse), in fraction points."""
    def delta(key):
        a, b = original_metrics.get(key), modified_metrics.get(key)
        return None if a is None or b is None else b - a

    return {"accuracy": delta("accuracy"), "f1": delta("f1"), "coverage": delta("coverage")}

