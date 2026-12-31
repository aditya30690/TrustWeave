import sys
import hashlib
import io
import logging
from pathlib import Path, PurePosixPath
from typing import Annotated

from fastapi import APIRouter, File, HTTPException, UploadFile, Request, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from PIL import Image, ImageOps
from pillow_heif import register_heif_opener
import pillow_avif

register_heif_opener()

from starlette.concurrency import run_in_threadpool

from app.core.database import get_session

from app.services import ai_image_detector as detector_service
from app.services.ai_image_detector import (
    INCONCLUSIVE,
    LIKELY_AI,
    LIKELY_AUTHENTIC,
    DetectorUnavailable,
    get_detector,
)

from app.services.smaug_image_detector import get_smaug_detector
from app.services.univfd_image_detector import get_univfd_detector
from app.services.c2pa_verifier import verify_c2pa
from app.services.image_analyzer import ImageError, analyze_image_bytes
from app.services.inference_guard import run_locked
from app.services.model_memory import InsufficientMemoryError
from app.api.image_analysis import _save_report
from app.api.analysis_limits import model_rate_limit


logger = logging.getLogger(__name__)


# PyTorch is imported only when a PyTorch model (Smaug, UnivFD) is first used, so an idle server does not pay ~1 GB
# for it. These two helpers keep the GPU out-of-memory handling exactly as before: whenever such an error can occur,
# torch is already loaded; before that the placeholder never matches.
class _TorchNotLoaded(Exception):
    pass


def _cuda_oom() -> type[BaseException]:
    torch = sys.modules.get("torch")
    return torch.cuda.OutOfMemoryError if torch is not None else _TorchNotLoaded


def _empty_cuda_cache() -> None:
    torch = sys.modules.get("torch")
    if torch is not None:
        torch.cuda.empty_cache()

router = APIRouter(
    prefix="/api/ai-image",
    tags=["AI Image Detection"]
)

MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_PIXELS = 50_000_000
MIN_SIDE = 64

SUPPORTED_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".webp",
    ".heic", ".heif", ".avif",
    ".gif", ".bmp", ".tif", ".tiff"
}

SUPPORTED_FORMATS = {
    "JPEG", "PNG", "WEBP",
    "HEIF", "AVIF", "GIF", "BMP", "TIFF"
}

LABELS = {
    LIKELY_AI: "Likely AI-Generated",
    LIKELY_AUTHENTIC: "Likely Authentic",
    INCONCLUSIVE: "Inconclusive",
}

LIMITATIONS = [
    "Model predictions are not proof. All three detectors can make mistakes.",
    "The models are designed to distinguish AI-generated images from photographs. They do not reliably identify partial edits, inpainting or composites.",
    "Model scores are not calibrated probabilities of fraud or authenticity.",
    "Results can change when an image is resized, cropped or compressed.",
    "These models analyse image pixels. They do not establish the identity of the creator or verify image provenance.",
    "Detectra, Smaug and UnivFD are independent models. Agreement between them does not guarantee correctness.",
]


class InvalidImage(Exception):
    """The upload is not a valid image."""


def load_rgb_image(data: bytes):
    """Decode and validate an uploaded image."""

    try:
        with Image.open(io.BytesIO(data)) as opened:

            image_format = opened.format

            if image_format not in SUPPORTED_FORMATS:
                raise InvalidImage(
                    "The uploaded file is not a supported image."
                )

            width, height = opened.size

            if min(width, height) < MIN_SIDE:
                raise InvalidImage(
                    f"The image must be at least {MIN_SIDE} pixels on each side."
                )

            if width * height > MAX_PIXELS:
                raise InvalidImage(
                    "The image has too many pixels. Please upload a smaller image."
                )

            opened.load()

            upright = ImageOps.exif_transpose(opened)

            if (
                upright.mode in ("RGBA", "LA")
                or (
                    upright.mode == "P"
                    and "transparency" in upright.info
                )
            ):
                rgba = upright.convert("RGBA")

                image = Image.new(
                    "RGB",
                    rgba.size,
                    (255, 255, 255)
                )

                image.paste(
                    rgba,
                    mask=rgba.split()[3]
                )

            else:
                image = upright.convert("RGB")

    except InvalidImage:
        raise

    except (
        OSError,
        ValueError,
        SyntaxError,
        EOFError,
        Image.DecompressionBombError
    ) as error:
        raise InvalidImage(
            "The file could not be read as a valid image."
        ) from error

    return image, {
        "format": image_format,
        "width": width,
        "height": height
    }


def explain(result: dict, final_prediction: str, agreement: str) -> dict:
    """Explain the final prediction using detector consensus."""

    if final_prediction == LIKELY_AI:
        message = (
            "The majority of available AI detectors classified this "
            "image as likely AI-generated. This is a model prediction, "
            "not proof."
        )

    elif final_prediction == LIKELY_AUTHENTIC:
        message = (
            "The majority of available AI detectors classified this "
            "image as likely authentic. This is not proof of authenticity."
        )

    else:
        message = (
            "The available detectors could not establish a majority "
            "classification. Treat this result as inconclusive."
        )

    note = (
        f"Detectra AI score: {result['ai_score']:.4f}; "
        f"authentic score: {result['authentic_score']:.4f}. "
        "These are Detectra model outputs, not combined scores or "
        "calibrated probabilities."
    )

    if agreement == "DISAGREE":
        note += (
            " The independent detectors disagreed. "
            "Interpret the final prediction with additional caution."
        )

    if result.get("detail_view_disagrees"):
        note += (
            " The detail crop disagreed with the main image result. "
            "Interpret the prediction with additional caution."
        )

    return {
        "message": message,
        "confidence_note": note
    }


def run_smaug(image):
    """Run Smaug independently without affecting Detectra."""

    try:
        smaug_detector = get_smaug_detector()

        result = smaug_detector.analyse(image)

        return {
            "status": "success",
            **result
        }

    except _cuda_oom():
        _empty_cuda_cache()

        logger.exception(
            "Smaug ran out of GPU memory."
        )

        return {
            "status": "unavailable",
            "prediction": "UNAVAILABLE",
            "error": "Smaug ran out of GPU memory."
        }

    except InsufficientMemoryError as error:
        # Not loaded because the machine is short of memory (see services/model_memory.py); the other detectors
        # still answer and the next request tries again.
        return {
            "status": "unavailable",
            "prediction": "UNAVAILABLE",
            "error": str(error)
        }

    except Exception:
        logger.exception(
            "Smaug image detection failed."
        )

        return {
            "status": "unavailable",
            "prediction": "UNAVAILABLE",
            "error": "Smaug analysis could not be completed."
        }


def run_univfd(image):
    """Run UnivFD independently without affecting Detectra or Smaug."""

    try:
        univfd_detector = get_univfd_detector()

        result = univfd_detector.analyse(image)

        return {
            "status": "success",
            **result
        }

    except InsufficientMemoryError as error:
        return {
            "status": "unavailable",
            "available": False,
            "model": "UnivFD",
            "prediction": "UNAVAILABLE",
            "ai_score": None,
            "authentic_score": None,
            "error": str(error)
        }

    except Exception:
        logger.exception("UnivFD image detection failed.")

        return {
            "status": "unavailable",
            "available": False,
            "model": "UnivFD",
            "prediction": "UNAVAILABLE",
            "ai_score": None,
            "authentic_score": None,
            "error": "UnivFD analysis could not be completed."
        }

def compare_detectors(detectra_result, smaug_result, univfd_result):
    """Compare all available independent detector predictions."""

    detectors = [
        detectra_result,
        smaug_result,
        univfd_result,
    ]

    available = [
        detector["prediction"]
        for detector in detectors
        if detector.get("prediction") != "UNAVAILABLE"
        and detector.get("status", "success") == "success"
    ]

    if len(available) < 2:
        return "INSUFFICIENT_DATA"

    if len(available) < 3:
        return "PARTIAL"

    if len(set(available)) == 1:
        return "AGREE"

    return "DISAGREE"

def compare_detectors(detectra_result, smaug_result, univfd_result):
    """Compare all available independent detector predictions."""

    detectors = [
        detectra_result,
        smaug_result,
        univfd_result,
    ]

    available = [
        detector["prediction"]
        for detector in detectors
        if detector.get("prediction") != "UNAVAILABLE"
        and detector.get("status", "success") == "success"
    ]

    if len(available) < 2:
        return "INSUFFICIENT_DATA"

    if len(available) < 3:
        return "PARTIAL"

    if len(set(available)) == 1:
        return "AGREE"

    return "DISAGREE"


# PASTE THE NEW FUNCTION HERE

def get_consensus_prediction(detectra_result, smaug_result, univfd_result):
    """Determine the final prediction using majority voting."""

    predictions = [
        item.get("prediction")
        for item in [detectra_result, smaug_result, univfd_result]
        if item.get("status", "success") == "success"
        and item.get("prediction") in (LIKELY_AI, LIKELY_AUTHENTIC)
    ]

    ai_votes = predictions.count(LIKELY_AI)
    authentic_votes = predictions.count(LIKELY_AUTHENTIC)

    if ai_votes >= 2:
        return LIKELY_AI

    if authentic_votes >= 2:
        return LIKELY_AUTHENTIC

    return INCONCLUSIVE

INSPECTION_FIELDS = ("format", "mime_type", "width", "height", "megapixels", "mode", "frames", "animated", "has_alpha",
                     "metadata", "observations")


def _inspect_file(data: bytes, declared_mime: str | None) -> dict:
    """Format facts and embedded metadata (services/image_analyzer.py). Loads no model."""
    try:
        inspected = analyze_image_bytes(data, declared_mime)
    except ImageError as error:
        return {"status": "unavailable", "message": error.message}
    except Exception:
        logger.exception("File inspection for the forensics report failed.")
        return {"status": "unavailable", "message": "The file's metadata could not be read."}
    return {"status": "ok", **{key: inspected[key] for key in INSPECTION_FIELDS}}


@router.get("/health")
async def ai_image_health():

    available = (
        detector_service.is_loaded()
        or detector_service.model_files_present()
    )

    return {
        "status": "available" if available else "model_not_installed",
        "model": detector_service.MODEL_NAME,
        "model_id": detector_service.MODEL_ID,
        "loaded": detector_service.is_loaded(),
        "second_model": "Smaug",
        "second_model_id": "abacusai/Smaug-AI-Image-Detector",
        "supported_formats": sorted(SUPPORTED_FORMATS),
        "max_upload_mb": MAX_IMAGE_BYTES // (1024 * 1024),
        "message": (
            None if available
            else "Detectra model files are not in the local cache."
        )
    }


@router.post("/analyze", dependencies=[model_rate_limit])
async def analyze_ai_image(
    request: Request,
    session: Annotated[AsyncSession, Depends(get_session)],
    file: UploadFile = File(...)
):

    filename = PurePosixPath(
        (file.filename or "image").replace("\\", "/")
    ).name[:200] or "image"

    extension = Path(filename).suffix.lower()

    try:

        # Validate extension.
        if extension not in SUPPORTED_EXTENSIONS:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Unsupported image type. "
                    "Please upload a JPEG, PNG, WebP, HEIF, AVIF, "
                    "GIF, BMP or TIFF image."
                )
            )

        # Read upload.
        data = await file.read(MAX_IMAGE_BYTES + 1)

        if not data:
            raise HTTPException(
                status_code=400,
                detail="Uploaded file is empty."
            )

        if len(data) > MAX_IMAGE_BYTES:
            raise HTTPException(
                status_code=413,
                detail=(
                    f"Maximum image size is "
                    f"{MAX_IMAGE_BYTES // (1024 * 1024)} MB."
                )
            )

        # Decode and validate image.
        try:
            image, info = await run_in_threadpool(
                load_rgb_image,
                data
            )

        except InvalidImage as error:
            raise HTTPException(
                status_code=400,
                detail=str(error)
            ) from error

        # Run existing Detectra detector.
        try:

            # Model work is serialised server-wide (services/inference_guard.py); results are unchanged.
            detector = await run_in_threadpool(run_locked, get_detector)

            result = await run_in_threadpool(
                run_locked,
                detector.analyse,
                image
            )

        except DetectorUnavailable as error:

            logger.warning(
                "Detectra unavailable: %s",
                error
            )

            raise HTTPException(
                status_code=503,
                detail=(
                    "The Detectra model is not available. "
                    "Its model files must be in the local cache."
                )
            ) from error

        except _cuda_oom() as error:

            _empty_cuda_cache()

            logger.exception(
                "Detectra ran out of GPU memory."
            )

            raise HTTPException(
                status_code=503,
                detail=(
                    "The graphics card ran out of memory. "
                    "Please try a smaller image."
                )
            ) from error

        # One after the other, never in parallel: Smaug and UnivFD on the GPU from two threads at once failed with
        # "CUDA error: invalid resource handle", and loading both lazily at once doubled the peak memory.
        smaug_result = await run_in_threadpool(run_locked, run_smaug, image)
        univfd_result = await run_in_threadpool(run_locked, run_univfd, image)
       
        
        agreement = compare_detectors(
    result,
    smaug_result,
    univfd_result
)
        # Verify C2PA Content Credentials independently.
        c2pa_result = await run_in_threadpool(
            verify_c2pa,
            data
        )

        # Model-free file inspection (format facts and embedded metadata) for the forensics report: the same code as
        # the metadata endpoint, without its detectors. A format the inspector cannot read is reported, not fatal.
        sha256 = hashlib.sha256(data).hexdigest()
        file_inspection = await run_in_threadpool(_inspect_file, data, file.content_type)

        final_prediction = get_consensus_prediction(
    result,
    smaug_result,
    univfd_result
)

                # Save AI image analysis to history.
        history_details = {
            "prediction": final_prediction,
            "label": LABELS[final_prediction],
            "ai_score": result["ai_score"],
            "authentic_score": result["authentic_score"],
            "detector_agreement": agreement,
            "detectra": {
                "prediction": result["prediction"],
                "ai_score": result["ai_score"],
                "authentic_score": result["authentic_score"],
            },
            "smaug": smaug_result,
            "univfd": univfd_result,
            "c2pa_verification": c2pa_result,
            "image": info,
        }

        save_result = await _save_report(
            request,
            session,
            {
                "report_type": "ai_image_detection",
                "filename": filename,
                
                "content_type": file.content_type or "image/unknown",
                "file_size_bytes": len(data),
                "sha256": sha256,
                "other_filename": None,
                "other_sha256": None,
                "details": history_details,
            },
        )

        # Preserve existing Detectra response fields.
        return {
            "status": "success",
            "filename": filename,
            "history": save_result,
            # Existing Detectra fields.
            "prediction": final_prediction,
            "label": LABELS[final_prediction],
            "ai_score": result["ai_score"],
            "authentic_score": result["authentic_score"],
            "reason": result["reason"],
            "views": result["views"],
            "model": result["model"],
            "model_id": result["model_id"],
            "device": result["device"],
            "device_name": result["device_name"],

            # Explicit Detectra result.
            "detectra": {
                "prediction": result["prediction"],
                "ai_score": result["ai_score"],
                "authentic_score": result["authentic_score"],
                "model": result["model"],
                "device": result["device"]
            },

            # Independent Smaug result.
            "smaug": smaug_result,
            "univfd": univfd_result,
            # C2PA Content Credentials verification.
            "c2pa_verification": c2pa_result,

            # SHA-256 of the uploaded bytes and the model-free file inspection (forensics report).
            "sha256": sha256,
            "file_inspection": file_inspection,

            # Model agreement.
            "detector_agreement": agreement,

            # Image information.
            "image": {
                **info,
                "file_size_bytes": len(data)
            },

            # Existing explanation.
            **explain(result, final_prediction, agreement),

            "limitations": LIMITATIONS
        }

    except HTTPException:
        raise

    except Exception:

        logger.exception(
            "AI image analysis failed."
        )

        raise HTTPException(
            status_code=500,
            detail="Image analysis failed. Please try again."
        )

    finally:
        await file.close()


def detect(image_bytes: bytes):
    """Compatibility wrapper for the existing image-analysis API."""

    try:

        image, _ = load_rgb_image(image_bytes)

        detector = get_detector()

        result = detector.analyse(image)

        return {
            "prediction": result["prediction"],
            "label": result["prediction"],
            "ai_score": result["ai_score"],
            "authentic_score": result["authentic_score"],
            "model": result["model"],
            "device": result["device"],
            "device_name": result["device_name"],
            "reason": result["reason"]
        }

    except Exception as error:

        logger.exception(
            "AI image detection failed."
        )

        return {
            "prediction": "UNAVAILABLE",
            "label": "AI detection unavailable",
            "error": str(error)
        }
