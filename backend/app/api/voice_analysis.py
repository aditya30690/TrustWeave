import hashlib
import logging
import re
import subprocess
import tempfile
import wave
from pathlib import Path

import imageio_ffmpeg
from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from app.api.image_analysis import _save_report
from app.api.verification import _clean_filename
from app.core.database import get_session
from app.api.analysis_limits import model_rate_limit

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/voice", tags=["Voice Analysis"])

MAX_AUDIO_BYTES = 25 * 1024 * 1024
ANALYSIS_SECONDS = 4.04

SUPPORTED_EXTENSIONS = {
    ".wav", ".flac", ".mp3", ".ogg", ".oga", ".opus",
    ".m4a", ".aac", ".wma", ".amr", ".aiff", ".aif",
    ".mp4", ".webm", ".mkv", ".3gp",
}

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


NOT_AUDIO_MESSAGE = (
    "This file is not a recognised audio or video recording. Please upload a WAV, MP3, OGG, OPUS, M4A, AAC, "
    "FLAC, WMA, AMR, AIFF, MP4, WebM, MKV or 3GP file."
)
# FFmpeg chooses its reader from the file's content, not its name. A text file such as an HLS playlist (#EXTM3U) or
# a concat list (ffconcat) renamed to .mp3 would make FFmpeg open other files named inside it. So the reader is
# chosen here from the first bytes, from this list only, and FFmpeg may open nothing but the uploaded file.
_TEXT_MARKERS = (b"#EXTM3U", b"ffconcat", b"#EXT-X-")


def detect_audio_demuxer(head: bytes) -> str | None:
    """The FFmpeg demuxer for a supported recording, decided by its first bytes; None for anything else."""
    stripped = head.lstrip(b"\xef\xbb\xbf \t\r\n")
    if any(stripped.startswith(marker) for marker in _TEXT_MARKERS):
        return None
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "wav"
    if head[:4] == b"fLaC":
        return "flac"
    if head[:4] == b"OggS":
        return "ogg"
    if head[4:8] == b"ftyp":
        return "mov"  # MP4, M4A, 3GP (FFmpeg's mov/mp4/m4a/3gp reader)
    if head[:4] == b"\x1a\x45\xdf\xa3":
        return "matroska"  # MKV and WebM
    if head[:4] == b"\x30\x26\xb2\x75":
        return "asf"  # WMA
    if head[:5] == b"#!AMR":
        return "amr"
    if head[:4] == b"FORM" and head[8:12] in (b"AIFF", b"AIFC"):
        return "aiff"
    if head[:3] == b"ID3":
        return "mp3"
    if len(head) >= 2 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0:
        return "aac" if head[1] & 0x06 == 0 else "mp3"  # ADTS AAC has layer bits 00, MPEG audio does not
    return None


def _demuxer_for(path: Path) -> str:
    with open(path, "rb") as handle:
        demuxer = detect_audio_demuxer(handle.read(64))
    if demuxer is None:
        raise ValueError(NOT_AUDIO_MESSAGE)
    return demuxer


def _input_args(path: Path) -> list[str]:
    """FFmpeg input options: the detected reader only, and the local file protocol only."""
    return ["-protocol_whitelist", "file", "-f", _demuxer_for(path), "-i", str(path)]


def get_audio_duration(path: Path):
    """Read the duration reported by FFmpeg."""
    result = subprocess.run(
        [FFMPEG, "-hide_banner", *_input_args(path)],
        capture_output=True,
        text=True,
        timeout=20,
    )

    output = result.stderr or ""
    match = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", output)

    if not match:
        return None

    hours, minutes, seconds = match.groups()
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def convert_audio(source: Path, destination: Path):
    """Convert the first 4.04 seconds into mono 16 kHz WAV."""
    subprocess.run(
        [
            FFMPEG,
            "-y",
            "-hide_banner",
            "-loglevel", "error",
            *_input_args(source),
            "-t", str(ANALYSIS_SECONDS),
            "-vn",
            "-ac", "1",
            "-ar", "16000",
            "-c:a", "pcm_s16le",
            "-f", "wav",
            str(destination),
        ],
        capture_output=True,
        text=True,
        check=True,
        timeout=60,
    )

    with wave.open(str(destination), "rb") as audio:
        if audio.getnframes() == 0:
            raise ValueError("The uploaded file contains no usable audio.")

        return audio.getnframes() / audio.getframerate()


@router.get("/health")
async def voice_health():
    return {
        "status": "available",
        "model": "AASIST",
        "supported_formats": sorted(
            extension.replace(".", "").upper()
            for extension in SUPPORTED_EXTENSIONS
        ),
        "max_upload_mb": 25,
    }


@router.post("/analyze", dependencies=[model_rate_limit])
async def analyze_voice(
    request: Request,
    file: UploadFile = File(...),
    session: AsyncSession = Depends(get_session),
):
    filename = file.filename or "audio"
    extension = Path(filename).suffix.lower()

    if extension not in SUPPORTED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail="Unsupported audio format. Please upload a common audio file such as WAV, MP3, OGG, OPUS, M4A, AAC or FLAC.",
        )

    try:
        audio_data = await file.read(MAX_AUDIO_BYTES + 1)

        if not audio_data:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")

        if len(audio_data) > MAX_AUDIO_BYTES:
            raise HTTPException(status_code=413, detail="Maximum file size is 25 MB.")

        if detect_audio_demuxer(audio_data[:64]) is None:
            raise HTTPException(status_code=400, detail=NOT_AUDIO_MESSAGE)

        with tempfile.TemporaryDirectory(prefix="trustweave_voice_") as temp_dir:
            folder = Path(temp_dir)
            source_path = folder / f"original{extension}"
            converted_path = folder / "converted.wav"

            source_path.write_bytes(audio_data)

            try:
                duration = get_audio_duration(source_path)

                analysed_seconds = convert_audio(
                    source_path,
                    converted_path,
                )

            except subprocess.TimeoutExpired as error:
                raise HTTPException(
                    status_code=400,
                    detail="Audio conversion timed out. Try a shorter audio file.",
                ) from error

            except subprocess.CalledProcessError as error:
                logger.warning("FFmpeg conversion failed: %s", error.stderr)
                raise HTTPException(
                    status_code=400,
                    detail="This audio file could not be decoded. Please try another audio file.",
                ) from error

            except (ValueError, wave.Error) as error:
                raise HTTPException(
                    status_code=400,
                    detail="The uploaded file does not contain valid audio.",
                ) from error

            result = await run_in_threadpool(
                request.app.state.voiceguard.analyze,
                str(converted_path),
            )

            device = result.get("device", "unknown")
            device_name = result.get("device_name")

            if not device_name and device == "cuda":
                try:
                    import torch
                    device_name = torch.cuda.get_device_name(0)
                except Exception:
                    device_name = "CUDA GPU"

            repeated = duration is not None and duration < ANALYSIS_SECONDS

            if repeated:
                limitations = [
                    "The original recording was shorter than the model input. The audio was repeated to fill the required input length.",
                    "Only a short audio segment is analysed by the AASIST research model.",
                    "Phone calls, compression, background noise and newer voice-cloning tools can affect accuracy.",
                    "A bona fide result does not confirm who is speaking. A spoof result does not identify who created the audio.",
                ]
            else:
                limitations = [
                    "Only the first approximately 4.04 seconds of the recording are analysed.",
                    "Phone calls, compression, background noise and newer voice-cloning tools can affect accuracy.",
                    "A bona fide result does not confirm who is speaking. A spoof result does not identify who created the audio.",
                ]

            # W.5: a logged-in user's result summary goes to their history (scores only; the audio is never
            # stored). Saving never changes or blocks the analysis result.
            saved = await _save_report(request, session, {
                "report_type": "voice_detection",
                "filename": _clean_filename(filename),  # base name only, max 255 characters (table constraint)
                "content_type": file.content_type or f"audio/{extension.lstrip('.')}",
                "file_size_bytes": len(audio_data),
                "sha256": hashlib.sha256(audio_data).hexdigest(),
                "other_filename": None,
                "other_sha256": None,
                "details": {
                    "prediction": result["prediction"],
                    "bonafide_score": float(result["bonafide_score"]),
                    "spoof_score": float(result["spoof_score"]),
                    "model": "AASIST",
                    "duration_seconds": duration,
                    "analysed_seconds": analysed_seconds,
                    "clip_was_repeated": repeated,
                },
            })

            return {
                "status": "success",
                "filename": filename,
                **{k: saved[k] for k in ("saved_to_history", "save_status", "save_message") if k in saved},
                "prediction": result["prediction"],
                "bonafide_score": float(result["bonafide_score"]),
                "spoof_score": float(result["spoof_score"]),
                "model": "AASIST",
                "device": device,
                "device_name": device_name,
                "duration_seconds": duration,
                "analysed_seconds": analysed_seconds,
                "clip_was_repeated": repeated,
                "message": (
                    "The model scored this clip as more likely spoofed, meaning synthetic or manipulated speech. This is a model score, not proof that the recording is fake."
                    if result["prediction"] == "SPOOF"
                    else
                    "The model scored this clip as more likely bona fide, meaning genuine human speech. This is a model score, not proof that the recording is genuine."
                ),
                "limitations": limitations,
            }

    except HTTPException:
        raise

    except Exception as error:
        logger.exception("Voice analysis failed")
        raise HTTPException(
            status_code=500,
            detail=f"Voice analysis failed: {str(error)}",
        ) from error

    finally:
        await file.close()