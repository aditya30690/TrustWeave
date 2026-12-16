
"""AI image detector for TrustWeave using Detectra-OpenFake."""

import io
import logging
import threading
from pathlib import Path

import numpy as np
import onnxruntime as ort
from huggingface_hub.constants import HF_HUB_CACHE
from PIL import Image

logger = logging.getLogger(__name__)

MODEL_ID = "s-gehring/detectra-openfake"
MODEL_NAME = "Detectra-OpenFake"

AI_THRESHOLD = 0.50
AUTHENTIC_THRESHOLD = 0.50

LIKELY_AI = "LIKELY_AI_GENERATED"
LIKELY_AUTHENTIC = "LIKELY_AUTHENTIC"
INCONCLUSIVE = "INCONCLUSIVE"

# The Hugging Face hub cache, honouring HF_HOME / HF_HUB_CACHE (default ~/.cache/huggingface/hub), so the model can
# live on another drive or in a container cache without code changes.
MODEL_CACHE = Path(HF_HUB_CACHE) / "models--s-gehring--detectra-openfake"

_detector = None
_detector_lock = threading.Lock()


class DetectorUnavailable(Exception):
    """Detectra model is unavailable."""


class AiImageDetector:

    def __init__(self):
        try:
            model_files = list(MODEL_CACHE.glob("snapshots/*/model.onnx"))

            if not model_files:
                raise FileNotFoundError("Detectra model file not found.")

            model_path = model_files[0]

            self.session = ort.InferenceSession(
                str(model_path),
                providers=["CPUExecutionProvider"]
            )

            self.input_name = self.session.get_inputs()[0].name

        except Exception as error:
            raise DetectorUnavailable(
                "Detectra-OpenFake model is not available locally."
            ) from error

        self.lock = threading.Lock()

        logger.info("Detectra-OpenFake loaded successfully.")

    @staticmethod
    def prepare_image(image):
        """Apply Detectra-OpenFake preprocessing."""

        image = image.convert("RGB")

        width, height = image.size

        scale = 440 / min(width, height)

        new_width = round(width * scale)
        new_height = round(height * scale)

        image = image.resize(
            (new_width, new_height),
            Image.Resampling.BILINEAR
        )

        left = (new_width - 384) // 2
        top = (new_height - 384) // 2

        image = image.crop((
            left,
            top,
            left + 384,
            top + 384
        ))

        array = np.asarray(image, dtype=np.float32) / 255.0

        mean = np.array(
            [0.485, 0.456, 0.406],
            dtype=np.float32
        )

        std = np.array(
            [0.229, 0.224, 0.225],
            dtype=np.float32
        )

        array = (array - mean) / std
        array = np.transpose(array, (2, 0, 1))
        array = np.expand_dims(array, axis=0)

        return array.astype(np.float32)

    def predict_view(self, image):
        tensor = self.prepare_image(image)

        output = self.session.run(
            None,
            {self.input_name: tensor}
        )[0]

        logit = float(np.asarray(output).reshape(-1)[0])

        # Official model calibration
        calibrated_score = 1.0 / (
            1.0 + np.exp(-(0.552 * logit + 0.1933))
        )

        return float(calibrated_score)

    def analyse(self, image):
        """Analyse an image and return its AI score."""

        try:
            with self.lock:
                ai_score = self.predict_view(image)

            authentic_score = 1.0 - ai_score

            if ai_score >= AI_THRESHOLD:
                prediction = LIKELY_AI
            else:
                prediction = LIKELY_AUTHENTIC

            return {
                "prediction": prediction,
                "reason": "detectra_openfake",
                "ai_score": ai_score,
                "authentic_score": authentic_score,
                "detail_view_disagrees": False,
                "views": [
                    {
                        "key": "detectra_openfake",
                        "description": "Detectra-OpenFake image analysis",
                        "ai_score": ai_score,
                        "used_for_decision": True,
                    }
                ],
                "model": MODEL_NAME,
                "model_id": MODEL_ID,
                "device": "cpu",
                "device_name": "CPU",
            }

        except Exception:
            logger.exception("Detectra image analysis failed")
            raise


def get_detector():
    """Load the model once and reuse it."""

    global _detector

    if _detector is None:
        with _detector_lock:
            if _detector is None:
                _detector = AiImageDetector()

    return _detector


def is_loaded():
    return _detector is not None


def detect(image_bytes: bytes):
    """Compatibility wrapper for existing TrustWeave features."""

    try:
        with Image.open(io.BytesIO(image_bytes)) as opened:
            image = opened.convert("RGB")

        result = get_detector().analyse(image)

        return {
            "available": True,
            "status": "success",
            "prediction": result["prediction"],
            "label": result["prediction"],
            "score": result["ai_score"],
            "ai_score": result["ai_score"],
            "authentic_score": result["authentic_score"],
            "model": result["model"],
            "device": result["device"],
            "device_name": result["device_name"],
            "reason": result["reason"],
        }

    except Exception:
        logger.exception("AI image detection failed")

        return {
            "available": False,
            "status": "unavailable",
            "prediction": "UNAVAILABLE",
            "score": None,
            "label": "AI detection unavailable",
            "model": MODEL_NAME,
        }


def model_files_present():
    """Check whether Detectra model is cached."""

    return any(MODEL_CACHE.glob("snapshots/*/model.onnx"))
