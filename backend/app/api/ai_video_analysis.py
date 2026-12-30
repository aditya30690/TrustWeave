"""
AI video detection for TrustWeave.

A video is never judged as a whole. A few evenly spaced frames are taken from it, and each frame is checked by
the SAME three image detectors that AI image detection uses (Detectra, Smaug and UnivFD). The results are then
summarised in a deliberately cautious way. Nothing here proves that a video is real or fake.

Reused, not copied: run_smaug, run_univfd, get_consensus_prediction and compare_detectors from
app.api.ai_image_analysis, the Detectra detector from app.services.ai_image_detector, and the frame sampling in
app.services.video_frame_extractor. This file does not change any of them.
"""

import asyncio
import hashlib
import logging
import os
import tempfile
import time
from pathlib import Path, PurePosixPath
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.ai_image_analysis import (
    LABELS,
    compare_detectors,
    get_consensus_prediction,
    run_smaug,
    run_univfd,
)
from app.api.image_analysis import _save_report
from app.core.database import get_session
from app.services import ai_image_detector as detector_service
from app.services.ai_image_detector import (
    INCONCLUSIVE,
    LIKELY_AI,
    LIKELY_AUTHENTIC,
    DetectorUnavailable,
    get_detector,
)
from app.services.video_frame_extractor import (
    DEFAULT_FRAME_COUNT,
    MAX_DURATION_SECONDS,
    MAX_FRAME_COUNT,
    VideoError,
    choose_frame_indices,
    inspect_video,
    sample_frames,
)
from app.services.deepguard_video_detector import analyze_deepguard_video
from app.services.inference_guard import run_locked
from app.api.analysis_limits import model_rate_limit

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/ai-video", tags=["AI Video Detection"])

MAX_VIDEO_BYTES = 50 * 1024 * 1024
READ_CHUNK_BYTES = 1024 * 1024
SUPPORTED_EXTENSIONS = {".mp4", ".webm"}

# The analysis stops starting new frames after this long and reports what it has, as a partial result.
ANALYSIS_TIME_BUDGET_SECONDS = 150

# How the frame results are turned into one video-level statement (explained to the user in the response).
MIN_FRAMES_FOR_ASSESSMENT = 3
MOSTLY_FLAGGED_SHARE = 0.6
NONE_FLAGGED_MIN_AUTHENTIC_SHARE = 0.5

# Video analysis is heavy (up to 16 frames x 3 models), so only one runs at a time on the server.
_analysis_slot = asyncio.Semaphore(1)

LIMITATIONS = [
    "Model predictions are not proof. All three detectors can make mistakes.",
    "Only a few frames are checked. Anything that happens between the sampled frames is not examined.",
    "The detectors were built for still images, not video. Video compression, motion blur and low resolution can "
    "change their results in either direction.",
    "Each frame is judged on its own. Motion, sound, lip-sync and consistency between frames are not analysed.",
    "The models look mainly at the central part of each frame, so edges and corners are largely not examined.",
    "Face swaps, voice cloning and edits to a small part of a video may not be detected.",
    "A video with no flagged frames is not shown to be authentic. A flagged frame is not proof that the video is "
    "AI-generated.",
    "Model scores are not calibrated probabilities and are not combined into a single score.",
    "This check does not establish who created the video or where it came from.",
]


# ---- one frame ---------------------------------------------------------------------------------------------------
def _run_detectra(image) -> dict:
    """Detectra on one frame. Like Smaug and UnivFD, a failure is reported, not raised."""
    try:
        return {"status": "success", **get_detector().analyse(image)}
    except DetectorUnavailable:
        logger.warning("Detectra is not available for video analysis")
        return {"status": "unavailable", "prediction": "UNAVAILABLE", "error": "Detectra model is not available."}
    except Exception:
        logger.exception("Detectra failed on a video frame")
        return {
            "status": "unavailable",
            "prediction": "UNAVAILABLE",
            "error": "Detectra analysis could not be completed.",
        }


def _summary(result: dict, model_name: str) -> dict:
    """The few fields of one detector's answer that are returned for a frame."""
    prediction = result.get("prediction")
    ai_score = result.get("ai_score")
    authentic_score = result.get("authentic_score")
    available = (
        result.get("status", "success") == "success"
        and prediction in (LIKELY_AI, LIKELY_AUTHENTIC)
        and isinstance(ai_score, (int, float))
        and not isinstance(ai_score, bool)
        and 0.0 <= ai_score <= 1.0
    )
    return {
        "model": model_name,
        "available": available,
        "prediction": prediction if available else None,
        "ai_score": round(float(ai_score), 4) if available else None,
        "authentic_score": (
            round(float(authentic_score), 4) if available and isinstance(authentic_score, (int, float)) else None
        ),
        "error": None if available else (result.get("error") or "No result."),
    }


def _analyse_frame(image) -> dict:
    """Runs the three detectors, one after the other, on one frame. Runs in a worker thread.

    They stay sequential on purpose: running Smaug and UnivFD on the GPU at the same time from several threads was
    measured to fail with "CUDA error: invalid resource handle" on the development machine.
    """
    detectra = _run_detectra(image)
    smaug = run_smaug(image)
    univfd = run_univfd(image)

    summaries = {
        "detectra": _summary(detectra, "Detectra-OpenFake"),
        "smaug": _summary(smaug, "Smaug"),
        "univfd": _summary(univfd, "UnivFD"),
    }
    usable = sum(1 for item in summaries.values() if item["available"])

    if usable == 0:
        prediction = "UNAVAILABLE"
        label = "No detector result"
        agreement = "INSUFFICIENT_DATA"
    else:
        # The same majority rule the image feature uses: two matching detectors decide, otherwise inconclusive.
        prediction = get_consensus_prediction(detectra, smaug, univfd)
        label = LABELS[prediction]
        agreement = compare_detectors(detectra, smaug, univfd)

    detectors_flagging = [
        key for key, item in summaries.items()
        if item["available"] and item["prediction"] == LIKELY_AI
    ]
    mixed_signals = agreement == "DISAGREE"
    return {
        "prediction": prediction,
        "label": label,
        "detector_agreement": agreement,
        "detectors_flagging": detectors_flagging,
        "mixed_signals": mixed_signals,
        **summaries,
    }


# ---- the whole video ---------------------------------------------------------------------------------------------
def _assess(frames: list[dict]) -> dict:
    """
    One cautious statement about the whole video, from the frame results only.

    Method: each frame already has a label from the three detectors' majority vote. This function counts the labels.
    It does not average scores. It never says a video is authentic.
    """
    counts = {
        "flagged_ai": sum(1 for f in frames if f["prediction"] == LIKELY_AI),
        "not_flagged": sum(1 for f in frames if f["prediction"] == LIKELY_AUTHENTIC),
        "inconclusive": sum(1 for f in frames if f["prediction"] == INCONCLUSIVE),
        "no_result": sum(1 for f in frames if f["prediction"] == "UNAVAILABLE"),
    }
    analysed = counts["flagged_ai"] + counts["not_flagged"] + counts["inconclusive"]
    counts["analysed"] = analysed

    # Detector-level warnings are reported separately from majority-vote frame labels.
    # Never count an unavailable detector as a negative vote.
    detector_keys = ("detectra", "smaug", "univfd")
    per_detector = {
        key: sum(
            1 for frame in frames
            if frame.get(key, {}).get("available")
            and frame[key].get("prediction") == LIKELY_AI
        )
        for key in detector_keys
    }
    disagreement_frames = sum(1 for frame in frames if frame.get("mixed_signals", frame.get("detector_agreement") == "DISAGREE"))
    any_flagged_frames = sum(
        1 for frame in frames
        if any(
            frame.get(key, {}).get("available")
            and frame[key].get("prediction") == LIKELY_AI
            for key in detector_keys
        )
    )
    detector_signals = {
        "frames_with_disagreement": disagreement_frames,
        "frames_with_any_ai_flag": any_flagged_frames,
        "per_detector_flagged": per_detector,
        "mixed_signals": disagreement_frames > 0,
        "title": "Mixed detector signals — further review recommended" if disagreement_frames else None,
    }

    method = (
        "Each sampled frame is labelled by majority vote of the available detectors (Detectra, Smaug, UnivFD): "
        "two matching detectors decide, otherwise the frame is inconclusive. The frame labels are then counted. "
        f"With fewer than {MIN_FRAMES_FOR_ASSESSMENT} analysed frames no video-level statement is made. "
        f"If at least {int(MOSTLY_FLAGGED_SHARE * 100)}% of analysed frames are flagged, the statement is "
        "'most frames flagged'. If some but fewer are flagged, it is 'some frames flagged'. If none are flagged and "
        f"at least {int(NONE_FLAGGED_MIN_AUTHENTIC_SHARE * 100)}% were labelled not flagged, it is 'no frame "
        "flagged'. Anything else is inconclusive. Scores are not averaged or combined."
    )

    if analysed < MIN_FRAMES_FOR_ASSESSMENT:
        code = "INSUFFICIENT_FRAMES"
        label = "Not enough frames analysed"
        message = (
            f"Only {analysed} frame(s) produced a detector result, which is too few for a video-level statement."
        )
    elif counts["flagged_ai"] / analysed >= MOSTLY_FLAGGED_SHARE:
        code = "MOSTLY_FLAGGED_AI"
        label = "Most sampled frames flagged as likely AI-generated by a majority of detectors"
        message = (
            f"{counts['flagged_ai']} of {analysed} analysed frames were flagged as likely AI-generated. "
            "This is a model prediction about still frames, not proof about the video."
        )
    elif counts["flagged_ai"] > 0:
        code = "SOME_FLAGGED_AI"
        label = "Some sampled frames flagged as likely AI-generated by a majority of detectors"
        message = (
            f"{counts['flagged_ai']} of {analysed} analysed frames were flagged as likely AI-generated and "
            f"{counts['not_flagged']} were not. Mixed results are common and can come from video compression."
        )
    elif counts["not_flagged"] / analysed >= NONE_FLAGGED_MIN_AUTHENTIC_SHARE:
        code = "NONE_FLAGGED"
        label = "No sampled frame flagged as likely AI-generated by a majority of detectors"
        message = (
            f"None of the {analysed} analysed frames was flagged by a majority of detectors. This does not show that "
            "the video is authentic: unsampled moments were not examined and the models can miss AI-generated or "
            "manipulated video."
        )
    else:
        code = "INCONCLUSIVE"
        label = "Inconclusive"
        message = f"Most of the {analysed} analysed frames could not be classified by a majority of the detectors."

    if disagreement_frames:
        message += (
            f" Detectors disagreed on {disagreement_frames} sampled frame(s); "
            "an individual detector flag is not proof of manipulation."
        )
    return {
        "code": code, "label": label, "message": message,
        "counts": counts, "method": method,
        "detector_signals": detector_signals,
    }


def video_history_details(assessment: dict, info, requested: int, decoded: int, analysed: int,
                          deepguard_result: dict | None) -> dict:
    """The summary saved to history: the overall reading, frame counts and video properties (no frames)."""
    details = {
        "code": assessment.get("code"),
        "label": assessment.get("label"),
        "message": assessment.get("message"),
        "counts": assessment.get("counts"),
        "frames_requested": requested,
        "frames_decoded": decoded,
        "frames_analysed": analysed,
        "video": {"container": info.container, "width": info.width, "height": info.height,
                  "duration_seconds": info.duration_seconds, "fps": info.fps},
    }
    if deepguard_result:
        details["deepguard"] = {k: deepguard_result.get(k) for k in ("status", "label", "fake_score", "faces_analyzed",
                                                                     "frames_flagged") if k in deepguard_result}
    return details


def _clean_filename(raw: str | None) -> str:
    name = PurePosixPath((raw or "video").replace("\\", "/")).name
    name = "".join(ch for ch in name if ch.isprintable()).strip()
    return name[:200] or "video"


async def _save_upload(file: UploadFile, path: str) -> tuple[int, str]:
    """Writes the upload to `path` in chunks, enforcing the size limit while reading. Returns (bytes, SHA-256)."""
    digest = hashlib.sha256()
    size = 0
    with open(path, "wb") as out:  # closed before this function returns, even on an error (matters on Windows)
        while chunk := await file.read(READ_CHUNK_BYTES):
            size += len(chunk)
            if size > MAX_VIDEO_BYTES:
                raise HTTPException(
                    status_code=413,
                    detail=f"The video is larger than {MAX_VIDEO_BYTES // (1024 * 1024)} MB.",
                )
            digest.update(chunk)
            await run_in_threadpool(out.write, chunk)
    return size, digest.hexdigest()


async def _remove_file(path: str | None) -> None:
    """Deletes the temporary file. Retries briefly, because Windows (or antivirus) can hold a file for a moment."""
    if not path:
        return
    for attempt in range(5):
        try:
            os.unlink(path)
            return
        except FileNotFoundError:
            return
        except OSError:
            await asyncio.sleep(0.1 * (attempt + 1))
    logger.warning("Could not delete the temporary video file %s", path)


# ---- endpoints ---------------------------------------------------------------------------------------------------
@router.get("/health")
async def ai_video_health():
    available = detector_service.is_loaded() or detector_service.model_files_present()
    return {
        "status": "available" if available else "model_not_installed",
        "model": "Detectra, Smaug and UnivFD (the AI image detectors, run on sampled frames)",
        "supported_formats": ["MP4", "WebM"],
        "max_upload_mb": MAX_VIDEO_BYTES // (1024 * 1024),
        "max_duration_seconds": MAX_DURATION_SECONDS,
        "default_frames": DEFAULT_FRAME_COUNT,
        "max_frames": MAX_FRAME_COUNT,
        "busy": _analysis_slot.locked(),
        "message": None if available else "Detectra model files are not in the local cache.",
    }


@router.post("/analyze", dependencies=[model_rate_limit])
async def analyze_ai_video(
    request: Request,
    file: Annotated[UploadFile, File()],
    session: Annotated[AsyncSession, Depends(get_session)],
    frames: Annotated[int, Query(ge=1, le=MAX_FRAME_COUNT)] = DEFAULT_FRAME_COUNT,
    deepguard: bool = Query(default=False),
):
    filename = _clean_filename(file.filename)
    extension = Path(filename).suffix.lower()

    if extension not in SUPPORTED_EXTENSIONS:
        await file.close()
        raise HTTPException(status_code=400, detail="Unsupported video type. Please upload an MP4 or WebM video.")

    if _analysis_slot.locked():
        await file.close()
        raise HTTPException(
            status_code=503,
            detail="Another video analysis is running. Please try again in a moment.",
        )

    temp_path: str | None = None
    frame_iterator = None
    started = time.monotonic()

    async with _analysis_slot:
        try:
            handle, temp_path = tempfile.mkstemp(prefix="trustweave_video_", suffix=extension)
            os.close(handle)

            size, sha256 = await _save_upload(file, temp_path)
            if size == 0:
                raise HTTPException(status_code=400, detail="Uploaded file is empty.")

            try:
                info = await run_in_threadpool(inspect_video, Path(temp_path))
            except VideoError as error:
                raise HTTPException(status_code=error.status_code, detail=error.message) from error

            requested = len(choose_frame_indices(info.frame_count, frames))
            results: list[dict] = []
            stopped_early = False
            end = object()

            frame_iterator = sample_frames(Path(temp_path), info, frames)
            try:
                while True:
                    sampled = await run_in_threadpool(next, frame_iterator, end)
                    if sampled is end:
                        break
                    analysis = await run_in_threadpool(run_locked, _analyse_frame, sampled.image)
                    sampled.image.close()
                    results.append(
                        {
                            "position": sampled.position,
                            "frame_index": sampled.frame_index,
                            "timestamp_seconds": sampled.timestamp_seconds,
                            **analysis,
                        }
                    )
                    if time.monotonic() - started > ANALYSIS_TIME_BUDGET_SECONDS and len(results) < requested:
                        stopped_early = True
                        break
            except VideoError as error:
                # Nothing could be decoded (or a later frame broke the limits). Fewer frames is reported as partial.
                if not results:
                    raise HTTPException(status_code=error.status_code, detail=error.message) from error
                logger.warning("Video sampling stopped early: %s", error.message)

            if results and all(item["prediction"] == "UNAVAILABLE" for item in results):
                raise HTTPException(
                    status_code=503,
                    detail="None of the AI detectors is available, so the video could not be analysed.",
                )

            assessment = _assess(results)
            analysed = assessment["counts"]["analysed"]
            notes = []
            if len(results) < requested:
                notes.append(
                    f"Only {len(results)} of {requested} chosen frames could be read from this file"
                    + (", so it may be damaged or cut short." if not stopped_early else " before the time limit.")
                )
            if stopped_early:
                notes.append(
                    f"The analysis stopped after {ANALYSIS_TIME_BUDGET_SECONDS} seconds to keep the server responsive."
                )
            if analysed < len(results):
                notes.append(f"{len(results) - analysed} frame(s) got no result from any detector.")
            
            if info.frame_count < frames:
                notes.append(f"The video has only {info.frame_count} frame(s), fewer than the {frames} asked for.")

            deepguard_result = None

            if deepguard:
                remaining = ANALYSIS_TIME_BUDGET_SECONDS - (time.monotonic() - started)

                if remaining > 30:
                    deepguard_result = await run_in_threadpool(
                        analyze_deepguard_video,
                        temp_path,
                    )
                else:
                    deepguard_result = {
                        "status": "unavailable",
                        "label": "DeepGuard analysis skipped",
                        "message": "Not enough time remaining for face analysis.",
                    }

            # W.5: a logged-in user's result summary goes to their history (verdict and counts only; the video
            # and its frames are never stored). Saving never changes or blocks the analysis result.
            saved = await _save_report(request, session, {
                "report_type": "ai_video_detection",
                "filename": filename,
                "content_type": file.content_type or f"video/{extension.lstrip('.')}",
                "file_size_bytes": size,
                "sha256": sha256,
                "other_filename": None,
                "other_sha256": None,
                "details": video_history_details(assessment, info, requested, len(results), analysed, deepguard_result),
            })

            return {

                "filename": filename,
                "deepguard": deepguard_result,
                "video": {
                    "container": info.container,
                    "width": info.width,
                    "height": info.height,
                    "duration_seconds": info.duration_seconds,
                    "fps": info.fps,
                    "frame_count": info.frame_count,
                    "file_size_bytes": size,
                    "sha256": sha256,
                },
                "sampling": {
                    "method": "Evenly spaced frames, each taken from the middle of its share of the video.",
                    "frames_requested": requested,
                    "frames_decoded": len(results),
                    "frames_analysed": analysed,
                    "partial": len(results) < requested or analysed < len(results),
                    "notes": notes,
                },
                "frames": results,
                "assessment": assessment,
                "limitations": LIMITATIONS,
                "elapsed_seconds": round(time.monotonic() - started, 1),
                **{k: saved[k] for k in ("saved_to_history", "save_status", "save_message") if k in saved},
            }

        except HTTPException:
            raise
        except Exception:
            logger.exception("AI video analysis failed.")
            raise HTTPException(status_code=500, detail="Video analysis failed. Please try again.")
        finally:
            # The video reader must be closed before the file is deleted, or Windows refuses to delete it.
            if frame_iterator is not None:
                try:
                    frame_iterator.close()
                except ValueError:
                    pass  # still running in a worker thread (request cancelled); the file delete below retries
            await file.close()
            await _remove_file(temp_path)
