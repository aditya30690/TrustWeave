import copy
import json
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile, status
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

# Reuse the existing session lookup and filename cleaning, so there is one
# place that decides who is logged in.
from app.api.verification import _clean_filename, _optional_user_id
from app.core.database import get_session
from app.services.ai_image_comparison import compare_detectors
from app.services.c2pa_verifier import verify_c2pa
from app.services.photo_forensics import INFERENCE_LOCK, assess_image, pair_verdicts
from app.services.inference_guard import run_locked
from app.services.image_analyzer import (
    MAX_IMAGE_BYTES,
    ImageError,
    analyze_image_bytes,
    compare_image_bytes,
    summarize_comparison_for_history,
    summarize_for_history,
)
from app.api.analysis_limits import model_rate_limit

router = APIRouter(prefix="/api/image", tags=["image-analysis"])


def _assess_locked(data: bytes) -> dict:
    """One image through the three detectors while holding the server-wide inference lock."""
    with INFERENCE_LOCK:
        return assess_image(data)
logger = logging.getLogger(__name__)

READ_CHUNK_BYTES = 1024 * 1024

_INSERT_REPORT = text("""
    INSERT INTO public.image_analysis_reports (
        user_id, report_type, filename, content_type, file_size_bytes,
        sha256, other_filename, other_sha256, details
    )
    VALUES (
        CAST(:user_id AS uuid), :report_type, :filename, :content_type,
        :file_size_bytes, :sha256, :other_filename, :other_sha256,
        CAST(:details AS jsonb)
    )
    RETURNING id
""")


async def _read_limited(file: UploadFile) -> bytes:
    """Reads an upload in chunks and stops as soon as it is over the limit."""
    data = bytearray()
    while chunk := await file.read(READ_CHUNK_BYTES):
        data.extend(chunk)
        if len(data) > MAX_IMAGE_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"The image is larger than {MAX_IMAGE_BYTES // (1024 * 1024)} MB.",
            )
    return bytes(data)


def _declared_type(file: UploadFile) -> str | None:
    return (file.content_type or "").lower() or None


MIGRATION_014_TYPES = {"ai_video_detection", "voice_detection"}


async def _save_report(
    request: Request, session: AsyncSession, params: dict
) -> dict:
    """
    Saves a report for a logged-in user and returns an honest status for the
    response. The analysis itself never depends on this succeeding.
    """
    try:
        user_id = await _optional_user_id(request, session)
    except SQLAlchemyError:
        await session.rollback()
        logger.exception("Session check failed while saving an image report")
        return {
            "saved_to_history": False,
            "save_status": "session_check_failed",
            "save_message": "Not saved: the server could not check your login. The analysis above is still valid.",
        }

    if user_id is None:
        what = {"ai_video_detection": "video", "voice_detection": "voice"}.get(params.get("report_type"), "image")
        return {
            "saved_to_history": False,
            "save_status": "not_logged_in",
            "save_message": f"Not saved: you are not logged in. Log in to keep {what} reports in your history.",
        }

    try:
        async with session.begin_nested():
            saved = await session.execute(
                _INSERT_REPORT,
                {**params, "user_id": user_id, "details": json.dumps(params["details"])},
            )
            report_id = str(saved.scalar_one())
        await session.commit()
    except SQLAlchemyError as error:
        await session.rollback()
        logger.exception("Could not save %s report", params.get("report_type"))
        text_of_error = str(getattr(error, "orig", error))
        missing_table = "does not exist" in text_of_error
        # Video and voice reports need migration 014 (it widens the report_type CHECK constraint).
        # Only the two constraints that migration 014 widens count; any other rejection (e.g. a file name rule) is
        # a normal save failure, not a missing migration.
        type_not_allowed = params.get("report_type") in MIGRATION_014_TYPES and any(
            name in text_of_error for name in ("image_analysis_reports_report_type_check", "image_analysis_reports_shape"))
        if missing_table or type_not_allowed:
            return {
                "saved_to_history": False,
                "save_status": "storage_not_ready",
                "save_message": (
                    "Not saved: history storage for video and voice reports is not set up yet (migration 014 has "
                    "not been applied). The analysis above is still valid."
                    if type_not_allowed
                    else "Not saved: history storage for image reports is not set up yet (migration 004 has not "
                    "been applied). The analysis above is still valid."
                ),
            }
        return {
            "saved_to_history": False,
            "save_status": "save_failed",
            "save_message": "Not saved: the database could not store this report. The analysis above is still valid.",
        }

    return {
        "saved_to_history": True,
        "save_status": "saved",
        "save_message": "Report saved to your history.",
        "report_id": report_id,
    }


@router.post("/analyze", dependencies=[model_rate_limit])  # runs Detectra and Smaug
async def analyze_image(
    request: Request,
    file: Annotated[UploadFile, File()],
    session: Annotated[AsyncSession, Depends(get_session)],
):
    """
    Inspects one image: validation, format, dimensions, SHA-256 and metadata.

    Open to everyone. A logged-in user's report is also saved to their
    history (metadata summary only; the image itself is never stored).
    """
    try:
        data = await _read_limited(file)
        try:
            result = await run_in_threadpool(analyze_image_bytes, data, _declared_type(file))
        except ImageError as error:
            raise HTTPException(status_code=error.status_code, detail=error.message)

        filename = _clean_filename(file.filename)
        result["filename"] = filename
        comparison = await run_in_threadpool(run_locked, compare_detectors, data)

        result["ai_detection"] = comparison["primary_detector"]
        result["ai_detection_comparison"] = comparison
        result["c2pa_verification"] = await run_in_threadpool(
    verify_c2pa, data
)
        result.update(
            await _save_report(
                request,
                session,
                {
                    "report_type": "metadata",
                    "filename": filename,
                    "content_type": result["mime_type"],
                    "file_size_bytes": result["file_size_bytes"],
                    "sha256": result["sha256"],
                    "other_filename": None,
                    "other_sha256": None,
                    "details": summarize_for_history(result),
                    
                },
            )
        )
        return result
    except HTTPException:
        raise
    except Exception:
        logger.exception("Image analysis failed unexpectedly")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The image could not be analysed because of a server problem. Please try again.",
        )
    finally:
        await file.close()


@router.post("/compare", dependencies=[model_rate_limit])  # runs all three detectors
async def compare_images(
    request: Request,
    file_a: Annotated[UploadFile, File()],
    file_b: Annotated[UploadFile, File()],
    session: Annotated[AsyncSession, Depends(get_session)],
    save_to_history: Annotated[bool, Form()] = True,
):
    """
    Compares two uploaded images: exact byte equality (SHA-256) first, then,
    only if they differ, an estimate of visual similarity.

    Open to everyone; a logged-in user's report is saved to their history.
    """
    try:
        data_a = await _read_limited(file_a)
        data_b = await _read_limited(file_b)
        name_a = _clean_filename(file_a.filename)
        name_b = _clean_filename(file_b.filename)
        try:
            result = await run_in_threadpool(
                compare_image_bytes,
                data_a, name_a, _declared_type(file_a),
                data_b, name_b, _declared_type(file_b),
            )
        except ImageError as error:
            raise HTTPException(status_code=error.status_code, detail=error.message)

        first, second = result["images"]
        # Each image is assessed independently by Detectra, Smaug and UnivFD (the shared, already-loaded models),
        # one image after the other. Identical files are assessed once.
        assessment_a = await run_in_threadpool(_assess_locked, data_a)
        assessment_b = (
            copy.deepcopy(assessment_a) if result["exact_match"] else await run_in_threadpool(_assess_locked, data_b)
        )
        pair_verdicts(assessment_a, assessment_b, bool(result.get("structure", {}).get("same_scene_likely")))
        for image, assessment, data in ((first, assessment_a, data_a), (second, assessment_b, data_b)):
            image["ai_assessment"] = assessment
            detectra = assessment["detectors"]["detectra"]
            image["ai_detection"] = {  # kept for older clients (same shape as before)
                **detectra,
                "score": detectra.get("ai_score"),
                "label": detectra.get("prediction"),
            }
            image["c2pa_verification"] = await run_in_threadpool(verify_c2pa, data)

        if not save_to_history:
            result.update({
                "saved_to_history": False,
                "save_status": "not_requested",
                "save_message": "Not saved: you chose not to save this comparison.",
            })
            return result
        result.update(
            await _save_report(
                request,
                session,
                {
                    "report_type": "visual_comparison",
                    "filename": name_a,
                    "content_type": (_declared_type(file_a) or "")[:100] or None,
                    "file_size_bytes": first["file_size_bytes"],
                    "sha256": first["sha256"],
                    "other_filename": name_b,
                    "other_sha256": second["sha256"],
                    "details": summarize_comparison_for_history(result),
                },
            )
        )
        return result
    except HTTPException:
        raise
    except Exception:
        logger.exception("Image comparison failed unexpectedly")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="The images could not be compared because of a server problem. Please try again.",
        )
    finally:
        await file_a.close()
        await file_b.close()