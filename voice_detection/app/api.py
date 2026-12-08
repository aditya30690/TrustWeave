"""
VoiceGuard API: serves the existing VoiceGuard (AASIST) detector over HTTP.

Run it from the voice_detection folder (see the start command in the project notes):
    python -m uvicorn app.api:app --host 127.0.0.1 --port 8001

The model is loaded ONCE when the server starts. Each upload is written to a temporary
file only for the length of one analysis and is deleted straight afterwards: audio is
never kept, and the temporary path is never returned to the client.

The scores are the model's own output. Nothing here is simulated or hardcoded.
"""

import json
import logging
import math
import os
import re
import shutil
import subprocess
import tempfile
import threading
from contextlib import asynccontextmanager
from pathlib import Path

import soundfile as sf
import torch
from fastapi import FastAPI, File, HTTPException, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from starlette.concurrency import run_in_threadpool

from app.voiceguard_inference import VoiceGuard

logger = logging.getLogger("voiceguard.api")

MODEL_NAME = "AASIST"
SAMPLE_RATE = 16000  # the rate VoiceGuard resamples to
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_AUDIO_SECONDS = 600  # only the first ~4 s are analysed, so very long files are refused early
READ_CHUNK_BYTES = 1024 * 1024
SUPPORTED_EXTENSIONS = (".wav", ".flac")

# FFmpeg helpers (probe_media and convert_to_wav). The time limits stop a damaged file from hanging the server.
FFPROBE_TIMEOUT_SECONDS = 20
FFMPEG_TIMEOUT_SECONDS = 60
# FFmpeg can open many container types, including playlists that point at other files. Only plain audio and video
# containers are allowed, so an uploaded file cannot make FFmpeg read other files on this computer.
ALLOWED_INPUT_FORMATS = "wav,flac,mp3,ogg,aac,amr,amrnb,amrwb,asf,aiff,mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"

# Origins allowed to call this API from a browser. Override with VOICEGUARD_ALLOWED_ORIGINS (comma separated).
DEFAULT_ORIGINS = "http://localhost:5173,http://127.0.0.1:5173"

KNOWN_OTHER_AUDIO = {".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".wma", ".amr", ".aiff", ".aif", ".mp4", ".webm", ".mkv"}
UNSUPPORTED_MESSAGE = (
    "Only WAV and FLAC audio files are supported for now. Please convert your file to WAV or FLAC "
    "(for example with Audacity or ffmpeg) and upload it again."
)

LIMITATIONS = [
    "These are scores from a research model, not proof that a recording is genuine or fake.",
    "Only the first few seconds of the file are analysed. Shorter clips are repeated to fill that length.",
    "Phone calls, compression, background noise and newer voice-cloning tools can make the model less reliable. "
    "Its accuracy on your kind of audio has not been measured.",
    "A bona fide result does not confirm who is speaking, and a spoof result does not show who made the audio.",
]

_predict_lock = threading.Lock()  # one analysis at a time on the shared model


class VoiceInputError(Exception):
    """A problem with the uploaded audio that the user can fix. Carries the HTTP status and a safe message."""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.detector = None
    app.state.load_error = None
    try:
        app.state.detector = VoiceGuard()  # loaded once, reused for every request
    except Exception:
        logger.exception("VoiceGuard model could not be loaded")
        app.state.load_error = "The VoiceGuard model could not be loaded. Check the server window for details."
    yield


app = FastAPI(title="TrustWeave VoiceGuard API", lifespan=lifespan)

_origins = [o.strip() for o in os.environ.get("VOICEGUARD_ALLOWED_ORIGINS", DEFAULT_ORIGINS).split(",") if o.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


def _device_name(device: str) -> str:
    if device.startswith("cuda") and torch.cuda.is_available():
        return torch.cuda.get_device_name(0)
    return "CPU"


def _clean_filename(name: str | None) -> str:
    base = Path((name or "audio").replace("\\", "/")).name
    base = re.sub(r"[\x00-\x1f\x7f]", "", base).strip()
    return (base or "audio")[:120]


def _looks_like(data: bytes, extension: str) -> bool:
    if extension == ".wav":
        return data[:4] in (b"RIFF", b"RF64") and data[8:12] == b"WAVE"
    return data[:4] == b"fLaC"


async def _read_limited(file: UploadFile) -> bytes:
    data = bytearray()
    while chunk := await file.read(READ_CHUNK_BYTES):
        data.extend(chunk)
        if len(data) > MAX_AUDIO_BYTES:
            raise VoiceInputError(413, f"The audio file is larger than {MAX_AUDIO_BYTES // (1024 * 1024)} MB.")
    return bytes(data)


def _find_tool(name: str) -> str:
    """Returns the full path of ffmpeg or ffprobe, or raises a clear error when it is not installed."""
    path = shutil.which(name)
    if path is None:
        raise VoiceInputError(503, f"{name} was not found on this computer, so this file cannot be converted.")
    return path


def _run_tool(command: list[str], timeout: int, what: str) -> subprocess.CompletedProcess:
    """
    Runs an external program safely: the command is a list (never a shell string), it cannot read the keyboard,
    and it is stopped after `timeout` seconds. Its output is captured and never sent to the user.
    """
    try:
        return subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        logger.warning("%s timed out after %s seconds", what, timeout)
        raise VoiceInputError(422, f"{what} took too long and was stopped. The file may be damaged.")
    except OSError:
        logger.exception("%s could not be started", what)
        raise VoiceInputError(503, f"{what} could not be started on this computer.")


def _log_tool_error(what: str, result: subprocess.CompletedProcess) -> None:
    """Writes the first part of the tool's own error text to the server log (not to the user)."""
    details = (result.stderr or b"").decode("utf-8", errors="replace").strip()
    logger.warning("%s failed (exit code %s): %s", what, result.returncode, details[:300])


def _number_or_none(value) -> float | None:
    """ffprobe writes 'N/A' for values it does not know. Returns a normal positive number, or None."""
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number >= 0 else None


def probe_media(path: Path) -> dict:
    """
    Uses ffprobe to look inside an uploaded audio or video file WITHOUT trusting its extension.
    Returns:
        has_audio        True when the file contains at least one audio stream
        is_video         True when it also has a real video stream (cover art does not count)
        duration_seconds length in seconds (audio stream if known, else the whole file), or None if unknown
        sample_rate      sample rate of the first audio stream, or None
        channels         channel count of the first audio stream, or None
    Raises VoiceInputError when FFmpeg cannot read the file at all.
    It only reports what it found; the caller decides whether to accept the file.
    """
    command = [
        _find_tool("ffprobe"),
        "-v", "error",
        "-hide_banner",
        "-protocol_whitelist", "file",
        "-format_whitelist", ALLOWED_INPUT_FORMATS,
        "-show_entries", "format=duration:stream=codec_type,sample_rate,channels,duration:stream_disposition=attached_pic",
        "-of", "json",
        "-i", str(Path(path).resolve()),
    ]
    result = _run_tool(command, FFPROBE_TIMEOUT_SECONDS, "Reading the media file")
    if result.returncode != 0:
        _log_tool_error("ffprobe", result)
        raise VoiceInputError(422, "This file could not be read as audio or video. It may be corrupt or an unsupported format.")

    try:
        report = json.loads(result.stdout)
    except ValueError:
        raise VoiceInputError(422, "This file could not be read as audio or video. It may be corrupt or an unsupported format.")

    streams = report.get("streams") or []
    audio = [s for s in streams if s.get("codec_type") == "audio"]
    video = [
        s for s in streams
        if s.get("codec_type") == "video" and not (s.get("disposition") or {}).get("attached_pic")
    ]
    first_audio = audio[0] if audio else {}

    duration = _number_or_none(first_audio.get("duration"))
    if duration is None:
        duration = _number_or_none((report.get("format") or {}).get("duration"))
    sample_rate = _number_or_none(first_audio.get("sample_rate"))
    channels = _number_or_none(first_audio.get("channels"))

    return {
        "has_audio": bool(audio),
        "is_video": bool(video),
        "duration_seconds": duration,
        "sample_rate": int(sample_rate) if sample_rate else None,
        "channels": int(channels) if channels else None,
    }


def convert_to_wav(source: Path, target: Path) -> None:
    """
    Uses ffmpeg to turn the FIRST audio stream of `source` (audio or video file) into a WAV file at `target`:
    16 kHz, mono, 16-bit PCM (signed, little-endian). A video's picture is ignored.
    At most MAX_AUDIO_SECONDS + 1 seconds are converted, so a very long file cannot fill the disk; the caller can then
    refuse a result longer than MAX_AUDIO_SECONDS. Raises VoiceInputError when the conversion fails or produces nothing.
    """
    command = [
        _find_tool("ffmpeg"),
        "-nostdin",
        "-hide_banner",
        "-loglevel", "error",
        "-y",
        "-protocol_whitelist", "file",
        "-format_whitelist", ALLOWED_INPUT_FORMATS,
        "-i", str(Path(source).resolve()),
        "-map", "0:a:0",  # the first audio stream
        "-vn", "-sn", "-dn",  # no video, subtitles or data streams
        "-t", str(MAX_AUDIO_SECONDS + 1),
        "-ac", "1",
        "-ar", str(SAMPLE_RATE),
        "-c:a", "pcm_s16le",
        "-f", "wav",
        str(Path(target).resolve()),
    ]
    result = _run_tool(command, FFMPEG_TIMEOUT_SECONDS, "Converting the audio")
    if result.returncode != 0:
        _log_tool_error("ffmpeg", result)
        raise VoiceInputError(422, "The audio in this file could not be decoded. It may be corrupt, empty or have no audio track.")
    if not Path(target).is_file() or Path(target).stat().st_size == 0:
        raise VoiceInputError(422, "No audio could be extracted from this file.")


def _analyse(detector: VoiceGuard, data: bytes, extension: str) -> dict:
    """Runs in a worker thread. Writes a temporary file, analyses it, and always deletes it."""
    handle = tempfile.NamedTemporaryFile(prefix="voiceguard_", suffix=extension, delete=False)
    path = Path(handle.name)
    try:
        with handle:
            handle.write(data)

        try:
            info = sf.info(str(path))
        except Exception:
            raise VoiceInputError(422, "This audio file could not be read. It may be corrupt or not a real WAV/FLAC file.")
        if not info.frames or not info.samplerate:
            raise VoiceInputError(422, "This audio file is empty.")
        duration = info.frames / info.samplerate
        if duration > MAX_AUDIO_SECONDS:
            raise VoiceInputError(
                413,
                f"This recording is longer than {MAX_AUDIO_SECONDS // 60} minutes. Only the first few seconds are "
                "analysed, so please trim it and upload a shorter clip.",
            )

        try:
            with _predict_lock:
                result = detector.predict(path)
        except ValueError as error:  # empty audio, NaN values
            raise VoiceInputError(422, str(error))
        except RuntimeError as error:
            if "out of memory" in str(error).lower():
                logger.error("Out of memory during analysis")
                raise VoiceInputError(503, "The graphics card ran out of memory. Try again in a moment.")
            logger.exception("Audio could not be decoded or analysed")
            raise VoiceInputError(422, "This audio file could not be decoded.")

        analysed = min(duration, detector.sample_length / SAMPLE_RATE)
        return {
            "result": result,
            "duration_seconds": round(duration, 2),
            "analysed_seconds": round(analysed, 2),
            "was_repeated": duration < detector.sample_length / SAMPLE_RATE,
            "original_sample_rate": int(info.samplerate),
            "channels": int(info.channels),
        }
    finally:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            logger.warning("Temporary audio file could not be deleted")


def _message(prediction: str) -> str:
    if prediction == "BONAFIDE":
        return (
            "The model scored this clip as more likely bona fide, meaning genuine human speech. "
            "This is a model score, not proof that the recording is genuine."
        )
    return (
        "The model scored this clip as more likely spoofed, meaning synthetic or manipulated speech. "
        "This is a model score, not proof that the recording is fake."
    )


@app.get("/health")
async def health():
    detector = app.state.detector
    if detector is None:
        return {"status": "unavailable", "model": MODEL_NAME, "reason": app.state.load_error}
    device = str(detector.device)
    return {
        "status": "ok",
        "model": MODEL_NAME,
        "device": device,
        "device_name": _device_name(device),
        "cuda_available": torch.cuda.is_available(),
        "supported_formats": ["WAV", "FLAC"],
        "max_upload_mb": MAX_AUDIO_BYTES // (1024 * 1024),
    }


@app.post("/api/voice/analyze")
async def analyze_voice(response: Response, file: UploadFile = File(...)):
    response.headers["Cache-Control"] = "no-store"
    detector = app.state.detector
    if detector is None:
        raise HTTPException(503, app.state.load_error or "The VoiceGuard model is not loaded.")

    try:
        filename = _clean_filename(file.filename)
        extension = Path(filename).suffix.lower()
        if extension not in SUPPORTED_EXTENSIONS:
            if extension in KNOWN_OTHER_AUDIO:
                raise VoiceInputError(415, f"{extension.upper().lstrip('.')} files are not supported yet. {UNSUPPORTED_MESSAGE}")
            raise VoiceInputError(415, UNSUPPORTED_MESSAGE)

        data = await _read_limited(file)
        if not data:
            raise VoiceInputError(400, "The uploaded file is empty.")
        if not _looks_like(data, extension):
            raise VoiceInputError(
                415,
                f"This file is named {extension} but its contents are not a {extension.lstrip('.').upper()} audio file. "
                + UNSUPPORTED_MESSAGE,
            )

        analysed = await run_in_threadpool(_analyse, detector, data, extension)
        result = analysed["result"]
        return {
            "prediction": result["prediction"],
            "bonafide_score": result["bonafide_score"],
            "spoof_score": result["spoof_score"],
            "model": MODEL_NAME,
            "device": result["device"],
            "device_name": _device_name(result["device"]),
            "message": _message(result["prediction"]),
            "filename": filename,
            "duration_seconds": analysed["duration_seconds"],
            "analysed_seconds": analysed["analysed_seconds"],
            "clip_was_repeated": analysed["was_repeated"],
            "original_sample_rate": analysed["original_sample_rate"],
            "channels": analysed["channels"],
            "limitations": LIMITATIONS,
        }
    except VoiceInputError as error:
        raise HTTPException(error.status_code, error.message)
    except HTTPException:
        raise
    except Exception:
        logger.exception("Voice analysis failed unexpectedly")
        raise HTTPException(500, "The audio could not be analysed because of a server problem. Please try again.")
    finally:
        await file.close()