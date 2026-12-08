
"""Compare TrustWeave primary and secondary AI image detectors."""

import logging

from app.services.ai_image_detector import detect
from app.services.smaug_image_detector import get_smaug_detector

logger = logging.getLogger(__name__)


def compare_detectors(image_bytes: bytes) -> dict:
    """Run Detectra and Smaug independently and compare their predictions."""

    primary = detect(image_bytes)

    try:
        secondary = get_smaug_detector().analyse(image_bytes)
    except Exception:
        logger.exception("Smaug secondary detection failed")
        secondary = {
            "available": False,
            "status": "unavailable",
            "model": "Smaug",
            "prediction": "UNAVAILABLE",
            "ai_score": None,
            "authentic_score": None,
        }

    if primary.get("available") and secondary.get("available"):
        agreement = (
            primary["prediction"] == secondary["prediction"]
        )
        status = "agreement" if agreement else "disagreement"
    else:
        agreement = None
        status = "partial" if (
            primary.get("available") or secondary.get("available")
        ) else "unavailable"

    return {
        "status": status,
        "agreement": agreement,
        "primary_detector": primary,
        "secondary_detector": secondary,
        "decision_source": "Detectra-OpenFake",
        "combined_score": None,
        "note": (
            "Detector scores are reported independently. "
            "No combined confidence score is calculated."
        ),
    }
