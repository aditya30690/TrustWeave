"""
Smart Photo Comparison forensics.

1. Per-image AI assessment with the three existing detectors (Detectra, Smaug, UnivFD). The detectors are the
   shared, already-loaded instances used by /api/ai-image/analyze (no second model copy is created), and they run
   one after another, never in parallel, so a comparison never needs more GPU/RAM than one detector at a time.
   Model outputs are reported as returned; no combined score or new probability is invented.
2. Structural similarity (SSIM) and a perceptual hash (pHash) between the two images. Both describe how alike the
   pictures look. Neither says anything about authenticity.

The verdict wording is derived only from detector votes and, for "possible AI modification", from the measured
pHash/SSIM evidence that the two images show the same scene.
"""

from __future__ import annotations

import logging

import numpy as np
from PIL import Image, ImageOps

from app.services.inference_guard import INFERENCE_LOCK  # noqa: F401  (re-exported)

logger = logging.getLogger(__name__)

# One heavy comparison at a time across the whole server (two images x three detectors). A second request waits
# instead of loading work onto the GPU in parallel. The lock (services/inference_guard.py) is shared with every
# other AI endpoint; it is imported above and re-exported here for api/image_analysis.py.

SSIM_MAX_SIDE = 512
SAME_SCENE_PHASH_MAX_DISTANCE = 12  # of 64 bits; a common perceptual-hash threshold for "same picture"
SAME_SCENE_SSIM = 0.8  # flat backgrounds alone give unrelated pictures ~0.5

VERDICTS = {
    "likely_authentic": "Likely authentic",
    "likely_ai_generated": "Likely AI-generated",
    "possible_ai_modification": "Possible AI modification",
    "mixed_signals": "Mixed signals",
    "inconclusive": "Inconclusive",
}

DETECTOR_KEYS = ("detectra", "smaug", "univfd")


# ---------------------------------------------------------------------------------------------------------------
# AI assessment
# ---------------------------------------------------------------------------------------------------------------


def _unavailable(model: str, message: str) -> dict:
    return {
        "available": False,
        "status": "unavailable",
        "model": model,
        "prediction": "UNAVAILABLE",
        "ai_score": None,
        "authentic_score": None,
        "error": message,
    }


def _slim(result: dict) -> dict:
    """The fields the comparison page shows for one detector (no internal views or device details)."""
    keys = ("available", "status", "model", "model_id", "prediction", "ai_score", "authentic_score", "error")
    slim = {key: result.get(key) for key in keys if key in result}
    slim.setdefault("available", result.get("status", "success") == "success" and result.get("prediction") != "UNAVAILABLE")
    return slim


def _run_detectra(image) -> dict:
    # Imported here: the API module imports this package's siblings, so a top-level import would be circular.
    from app.services.ai_image_detector import DetectorUnavailable, get_detector

    try:
        import torch  # noqa: PLC0415  (only for the OOM type)

        oom = torch.cuda.OutOfMemoryError
    except Exception:  # pragma: no cover - torch is installed with the detectors
        oom = MemoryError
    try:
        result = get_detector().analyse(image)
        return {"status": "success", "available": True, **result}
    except DetectorUnavailable:
        logger.warning("Detectra unavailable for photo comparison")
        return _unavailable("Detectra-OpenFake", "The Detectra model is not available on this server.")
    except oom:
        try:
            import torch  # noqa: PLC0415

            torch.cuda.empty_cache()
        except Exception:
            pass
        logger.exception("Detectra ran out of GPU memory during photo comparison")
        return _unavailable("Detectra-OpenFake", "Detectra ran out of graphics memory.")
    except Exception:
        logger.exception("Detectra failed during photo comparison")
        return _unavailable("Detectra-OpenFake", "Detectra analysis could not be completed.")


def _counts(detectors: dict) -> tuple[int, int, int, int]:
    from app.services.ai_image_detector import LIKELY_AI, LIKELY_AUTHENTIC

    available = [d for d in detectors.values() if d.get("available") and d.get("prediction") not in (None, "UNAVAILABLE")]
    ai = sum(d["prediction"] == LIKELY_AI for d in available)
    authentic = sum(d["prediction"] == LIKELY_AUTHENTIC for d in available)
    return len(available), ai, authentic, len(available) - ai - authentic


def image_verdict(detectors: dict) -> tuple[str, str]:
    """Verdict key and a plain explanation from the detector votes alone."""
    available, ai, authentic, unsure = _counts(detectors)
    if available < 2:
        return "inconclusive", (
            f"Only {available} of 3 AI detectors produced a result, which is not enough for an assessment."
        )
    if ai >= 2:
        return "likely_ai_generated", f"{ai} of {available} detectors classified this image as likely AI-generated."
    if authentic >= 2 and ai == 0:
        return "likely_authentic", (
            f"{authentic} of {available} detectors classified this image as likely authentic and none flagged it as "
            "AI-generated."
        )
    if ai >= 1:
        return "mixed_signals", (
            f"The detectors disagree: {ai} flagged this image as likely AI-generated, {authentic} as likely authentic"
            + (f" and {unsure} were unsure." if unsure else ".")
        )
    return "inconclusive", "The detectors did not reach a majority classification for this image."


def agreement_status(detectors: dict) -> str:
    available, ai, authentic, unsure = _counts(detectors)
    if available < 2:
        return "insufficient"
    if available < 3:
        return "partial"
    return "agree" if max(ai, authentic, unsure) == 3 else "disagree"


def assess_image(data: bytes) -> dict:
    """Runs Detectra, Smaug and UnivFD on one image, sequentially. Never raises for a model failure."""
    from app.api.ai_image_analysis import InvalidImage, load_rgb_image, run_smaug, run_univfd

    try:
        image, _info = load_rgb_image(data)
    except InvalidImage as error:
        detectors = {
            "detectra": _unavailable("Detectra-OpenFake", str(error)),
            "smaug": _unavailable("Smaug", str(error)),
            "univfd": _unavailable("UnivFD", str(error)),
        }
    else:
        try:
            detectors = {
                "detectra": _slim(_run_detectra(image)),
                "smaug": _slim(run_smaug(image)),
                "univfd": _slim(run_univfd(image)),
            }
        finally:
            image.close()

    verdict, reason = image_verdict(detectors)
    return {
        "verdict": verdict,
        "label": VERDICTS[verdict],
        "reason": reason,
        "agreement": agreement_status(detectors),
        "detectors": detectors,
        "note": "Model predictions, not proof. Scores are each model's own output, not calibrated probabilities.",
    }


def pair_verdicts(first: dict, second: dict, same_scene: bool) -> None:
    """
    When both images show the same scene (pHash/SSIM evidence) and one is assessed as likely authentic while at
    least one detector flags the other, that other image is reported as a possible AI modification of the scene.
    Updates the assessments in place; nothing else is changed.
    """
    if not same_scene:
        return
    for this, other in ((first, second), (second, first)):
        _, ai, _, _ = _counts(this["detectors"])
        if other["verdict"] == "likely_authentic" and ai >= 1 and this["verdict"] in ("likely_ai_generated", "mixed_signals"):
            this["verdict"] = "possible_ai_modification"
            this["label"] = VERDICTS["possible_ai_modification"]
            this["reason"] = (
                f"Both images appear to show the same scene, the other image was assessed as likely authentic, and "
                f"{ai} detector(s) flagged this one as AI-generated. It may be an AI-edited version. This is an "
                "inference from the evidence, not proof."
            )


# ---------------------------------------------------------------------------------------------------------------
# Structural similarity and perceptual hash
# ---------------------------------------------------------------------------------------------------------------


def _gray_array(image: Image.Image, size: tuple[int, int]) -> np.ndarray:
    base = ImageOps.exif_transpose(image) or image
    if base.mode in ("RGBA", "LA", "PA") or (base.mode == "P" and "transparency" in base.info):
        rgba = base.convert("RGBA")
        flat = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        base = Image.alpha_composite(flat, rgba)
    return np.asarray(base.convert("L").resize(size, Image.Resampling.LANCZOS), dtype=np.float64)


def _box_mean(values: np.ndarray, k: int) -> np.ndarray:
    """Mean over every k x k window (valid positions only), via an integral image."""
    s = np.pad(values, ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    return (s[k:, k:] - s[:-k, k:] - s[k:, :-k] + s[:-k, :-k]) / (k * k)


def ssim(a: np.ndarray, b: np.ndarray, window: int = 7) -> float:
    """Mean SSIM (Wang et al. 2004) of two grayscale arrays, 7x7 uniform window, data range 255."""
    if min(a.shape) < window:
        window = max(1, min(a.shape))
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    mu_a, mu_b = _box_mean(a, window), _box_mean(b, window)
    var_a = _box_mean(a * a, window) - mu_a ** 2
    var_b = _box_mean(b * b, window) - mu_b ** 2
    cov = _box_mean(a * b, window) - mu_a * mu_b
    n = window * window
    if n > 1:  # sample (unbiased) variances, as in the reference implementation
        var_a, var_b, cov = var_a * n / (n - 1), var_b * n / (n - 1), cov * n / (n - 1)
    index = ((2 * mu_a * mu_b + c1) * (2 * cov + c2)) / ((mu_a ** 2 + mu_b ** 2 + c1) * (var_a + var_b + c2))
    return float(index.mean())


def _dct_matrix(n: int) -> np.ndarray:
    k = np.arange(n)[:, None]
    m = np.cos(np.pi * (2 * np.arange(n)[None, :] + 1) * k / (2 * n)) * np.sqrt(2 / n)
    m[0] /= np.sqrt(2)
    return m


_DCT32 = _dct_matrix(32)


def phash(image: Image.Image) -> np.ndarray:
    """64-bit perceptual hash: 32x32 grayscale, 2-D DCT, top-left 8x8 low frequencies vs their median."""
    pixels = _gray_array(image, (32, 32))
    low = (_DCT32 @ pixels @ _DCT32.T)[:8, :8].flatten()
    return low > np.median(low[1:])


def structural_comparison(image_a: Image.Image, image_b: Image.Image) -> dict:
    """SSIM and pHash between two decoded images. Image B is fitted to image A's frame (same as the browser view)."""
    width, height = image_a.size
    scale = min(1.0, SSIM_MAX_SIDE / max(width, height))
    size = (max(8, round(width * scale)), max(8, round(height * scale)))
    value = ssim(_gray_array(image_a, size), _gray_array(image_b, size))
    hash_a, hash_b = phash(image_a), phash(image_b)
    distance = int(np.count_nonzero(hash_a != hash_b))
    aspect_a = image_a.size[0] / image_a.size[1]
    aspect_b = image_b.size[0] / image_b.size[1]
    same_scene = distance <= SAME_SCENE_PHASH_MAX_DISTANCE or value >= SAME_SCENE_SSIM
    return {
        "ssim": round(value, 4),
        "ssim_resolution": list(size),
        "phash_a": "".join("1" if bit else "0" for bit in hash_a),
        "phash_b": "".join("1" if bit else "0" for bit in hash_b),
        "phash_distance": distance,
        "phash_similarity": round(1 - distance / 64, 4),
        "same_scene_likely": bool(same_scene),
        "aspect_ratio_mismatch": abs(aspect_a - aspect_b) / max(aspect_a, aspect_b) > 0.01,
        "method": (
            "SSIM: mean structural similarity of grayscale copies, 7x7 window, image B fitted to image A's frame. "
            "pHash: 64-bit DCT perceptual hash; distance = differing bits."
        ),
    }
