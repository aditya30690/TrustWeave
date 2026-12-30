import asyncio
import logging
from typing import Annotated

from fastapi import APIRouter, File, HTTPException, Response, UploadFile, status
from starlette.concurrency import run_in_threadpool

from app.api.image_analysis import _declared_type, _read_limited
from app.api.verification import _clean_filename
from app.services.image_analyzer import ImageError
from app.services.inference_guard import run_locked
from app.services.payment_screenshot import analyze_payment_screenshot
from app.api.analysis_limits import light_rate_limit

router = APIRouter(prefix="/api/payment", tags=["payment-screenshot"])
logger = logging.getLogger(__name__)

# OCR is the slow part; at most two screenshots are analysed at the same time.
_SLOTS = asyncio.Semaphore(2)

NOT_SAVED_MESSAGE = (
    "This analysis is not saved. The screenshot, the text read from it and the extracted details are used for this "
    "request only and are not stored."
)


@router.post("/analyze", dependencies=[light_rate_limit])
async def analyze_payment(response: Response, file: Annotated[UploadFile, File()]):
    """
    Risk analysis of a payment screenshot (rule-based; no trained model).

    Open to everyone. Nothing is saved: no image, no OCR text, no history row.
    The response must not be cached because it contains text read from the image.
    """
    response.headers["Cache-Control"] = "no-store"
    try:
        data = await _read_limited(file)
        try:
            async with _SLOTS:
                result = await run_in_threadpool(run_locked, analyze_payment_screenshot, data, _declared_type(file))
        except ImageError as error:
            raise HTTPException(status_code=error.status_code, detail=error.message)
        result["filename"] = _clean_filename(file.filename)
        result["saved_to_history"] = False
        result["save_message"] = NOT_SAVED_MESSAGE
        return result
    except HTTPException:
        raise
    except Exception:
        logger.exception("Payment screenshot analysis failed unexpectedly")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The screenshot could not be analysed because of a server problem. Please try again.",
        )
    finally:
        await file.close()