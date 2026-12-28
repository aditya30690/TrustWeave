
"""Secondary Smaug AI image detector for TrustWeave."""

import io
import logging
import threading
from pathlib import Path

from app.services import model_memory
from PIL import Image
from huggingface_hub import snapshot_download

logger = logging.getLogger(__name__)

MODEL_ID = "abacusai/Smaug-AI-Image-Detector"
AI_THRESHOLD = 0.50  # AI probability at or above this -> likely AI-generated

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

            model_memory.require_headroom("Smaug")

            model_path = snapshot_download(
                repo_id=MODEL_ID,
                local_files_only=True,
            )
            import sys
            if model_path not in sys.path:
                sys.path.insert(0, model_path)

            import torch  # loaded only when Smaug is first used (keeps an idle server ~1 GB smaller)

            # Importing PyTorch itself commits ~1.2 GB (CUDA build), so check again: the headroom figure is for the
            # model load, which comes after this.
            model_memory.require_headroom("Smaug")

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

    def is_loaded(self):
        return self.model is not None

    def unload(self):
        """Release the model (it loads again on next use). Called by model_memory under the inference lock."""
        with _detector_lock, self.inference_lock:
            self.model = None

    def analyse(self, image):
        self.load()
        model_memory.touch("Smaug")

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
            if score >= AI_THRESHOLD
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
                model_memory.register("Smaug", _detector.is_loaded, _detector.unload)

    return _detector
