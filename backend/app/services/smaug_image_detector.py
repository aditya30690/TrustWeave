
"""Secondary Smaug AI image detector for TrustWeave."""

import io
import logging
import threading
from pathlib import Path

import torch
from PIL import Image
from huggingface_hub import snapshot_download

logger = logging.getLogger(__name__)

MODEL_ID = "abacusai/Smaug-AI-Image-Detector"

_detector = None
_detector_lock = threading.Lock()


class SmaugImageDetector:
    def __init__(self):
        self.model = None
        self.device = "cpu"
        self.inference_lock = threading.Lock()

    def load(self):
        if self.model is not None:
            return

        with _detector_lock:
            if self.model is not None:
                return

            model_path = snapshot_download(
                repo_id=MODEL_ID,
                local_files_only=True,
            )
            import sys
            if model_path not in sys.path:
                sys.path.insert(0, model_path)

            self.device = (
                "cuda" if torch.cuda.is_available()
                else "mps" if torch.backends.mps.is_available()
                else "cpu"
            )

            self.model = None
            from smaug_image_detect import SmaugImageDetect

            self.model = SmaugImageDetect.from_pretrained(
                model_path,
                device=self.device,
            )

            logger.info("Smaug detector loaded on %s", self.device)

    def analyse(self, image):
        self.load()

        if isinstance(image, bytes):
            image = Image.open(io.BytesIO(image))
        elif isinstance(image, (str, Path)):
            image = Image.open(image)

        image = image.convert("RGB")

        with self.inference_lock:
            score = float(self.model(image, crops=3))

        if not 0.0 <= score <= 1.0:
            raise ValueError("Smaug returned an invalid probability.")

        prediction = (
            "LIKELY_AI_GENERATED"
            if score >= 0.50
            else "LIKELY_AUTHENTIC"
        )

        return {
            "available": True,
            "status": "success",
            "model": "Smaug",
            "model_id": MODEL_ID,
            "prediction": prediction,
            "ai_score": score,
            "ai_score_percent": round(score * 100, 2),
            "authentic_score": 1.0 - score,
            "device": self.device,
        }


def get_smaug_detector():
    global _detector

    if _detector is None:
        with _detector_lock:
            if _detector is None:
                _detector = SmaugImageDetector()

    return _detector
