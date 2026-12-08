"""
Picks evenly spaced frames from an uploaded MP4 or WebM video for AI image detection.

This module only reads video. It does not call any AI model and does not know about HTTP, the database or the
upload. The caller passes the path of a video file on disk (OpenCV can only read a file path, not bytes) and is
responsible for deleting that file afterwards.

Two steps:
  1. inspect_video()  checks the file and its limits and returns basic facts about it.
  2. sample_frames()  yields the chosen frames one at a time, so only one decoded frame is held in memory per step.

Windows note: a file cannot be deleted while OpenCV still has it open. The capture is released in a `finally`, so
the caller must finish or close the sample_frames() generator before deleting the file.
"""

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

import cv2
from PIL import Image

logger = logging.getLogger(__name__)

# ---- limits ------------------------------------------------------------------------------------------------------
MAX_DURATION_SECONDS = 120
DURATION_TOLERANCE_SECONDS = 0.5  # a "60 second" clip is often 60.03 s once the container rounds its timing
DEFAULT_FRAME_COUNT = 8
MAX_FRAME_COUNT = 16
MIN_SIDE_PIXELS = 64
MAX_SIDE_PIXELS = 4096
MAX_PIXELS = 8_500_000  # about one 4K UHD frame (3840 x 2160 = 8.3 million); keeps memory per frame bounded
MAX_FRAMES_SCANNED = 60 * 120  # 60 seconds at 120 frames per second; stops runaway or malformed files


class VideoError(Exception):
    """The video cannot be used. `message` is safe to show to the user."""

    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.message = message


@dataclass(frozen=True)
class VideoInfo:
    container: str  # "mp4" or "webm"
    width: int
    height: int
    frame_count: int
    duration_seconds: float
    fps: float | None  # None when the file does not report a usable frame rate


@dataclass(frozen=True)
class SampledFrame:
    position: int  # 1, 2, 3 ... in the order the frames were taken
    frame_index: int  # index of the frame in the video, starting at 0
    timestamp_seconds: float | None  # None when the file gives no usable timing
    image: Image.Image  # RGB


# ---- helpers -----------------------------------------------------------------------------------------------------
def _sniff_container(path: Path) -> str:
    """Looks at the first bytes of the file, not at its name or the browser's claimed type."""
    try:
        with open(path, "rb") as handle:
            head = handle.read(64)
    except OSError as error:
        raise VideoError(400, "The uploaded video could not be read.") from error

    if len(head) >= 12 and head[4:8] == b"ftyp":
        return "mp4"
    if head[:4] == b"\x1a\x45\xdf\xa3" and b"webm" in head:
        return "webm"
    raise VideoError(400, "The file is not a valid MP4 or WebM video.")


def _check_dimensions(width: int, height: int) -> None:
    if min(width, height) < MIN_SIDE_PIXELS:
        raise VideoError(400, f"The video must be at least {MIN_SIDE_PIXELS} pixels on each side.")
    if max(width, height) > MAX_SIDE_PIXELS or width * height > MAX_PIXELS:
        raise VideoError(413, "The video resolution is too large. The limit is about 4K (3840 x 2160).")


def _usable_fps(value: float) -> float | None:
    return value if 0 < value <= 240 else None


def _scan_frames(capture) -> tuple[int, float | None]:
    """
    Counts the frames by decoding through the whole file. Used when the file's own frame count cannot be trusted
    (for example, WebM files recorded in a browser often have none). Stops as soon as the limit is passed.
    Returns (frame count, timestamp of the last frame in seconds or None).
    """
    count = 0
    last_ms = 0.0
    while capture.grab():
        count += 1
        if count > MAX_FRAMES_SCANNED:
            raise VideoError(413, f"The video is longer than {MAX_DURATION_SECONDS} seconds.")
        last_ms = capture.get(cv2.CAP_PROP_POS_MSEC)
    return count, (last_ms / 1000.0 if last_ms > 0 else None)


UNREADABLE_MESSAGE = (
    "No usable video frames could be read from this file. It may be damaged, cut short, or use a codec "
    "that is not supported. H.264 MP4 and VP8/VP9 WebM files work best."
)


def _first_frame_decodes(path: Path) -> bool:
    """
    A file can describe itself as a normal video (frame count, duration) and still contain no readable pictures,
    for example when it was cut short. Container information is only a claim, so a real frame is decoded to check.
    """
    capture = cv2.VideoCapture(str(path))
    try:
        decoded, frame = capture.read()
        return bool(decoded) and frame is not None and frame.ndim == 3 and frame.shape[2] == 3
    finally:
        capture.release()


def _open(path: Path):
    capture = cv2.VideoCapture(str(path))
    if not capture.isOpened():
        capture.release()
        raise VideoError(
            400,
            "The video could not be opened. It may be damaged or use a codec that is not supported. "
            "H.264 MP4 and VP8/VP9 WebM files work best.",
        )
    return capture


# ---- public ------------------------------------------------------------------------------------------------------
def inspect_video(path: Path) -> VideoInfo:
    """Checks the file type, size of the picture and length of the video. Raises VideoError if a limit is passed."""
    path = Path(path)
    container = _sniff_container(path)

    if not _first_frame_decodes(path):
        raise VideoError(400, UNREADABLE_MESSAGE)

    capture = _open(path)
    try:
        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
        _check_dimensions(width, height)

        fps = _usable_fps(capture.get(cv2.CAP_PROP_FPS))
        declared = capture.get(cv2.CAP_PROP_FRAME_COUNT)

        # The frame count in the file is only trusted when it is sensible. Otherwise the file is counted by decoding.
        if fps is not None and 0 < declared <= MAX_FRAMES_SCANNED:
            frame_count = int(declared)
            duration = frame_count / fps
        else:
            frame_count, last_timestamp = _scan_frames(capture)
            if fps is not None:
                duration = frame_count / fps
            elif last_timestamp:
                duration = last_timestamp
                fps = _usable_fps(frame_count / last_timestamp)
            else:
                duration = 0.0
    finally:
        capture.release()

    if frame_count < 1:
        raise VideoError(
            400,
            "No video frames could be read from this file. It may be damaged or use a codec that is not supported.",
        )
    if duration > MAX_DURATION_SECONDS + DURATION_TOLERANCE_SECONDS:
        raise VideoError(413, f"The video is longer than {MAX_DURATION_SECONDS} seconds.")

    return VideoInfo(
        container=container,
        width=width,
        height=height,
        frame_count=frame_count,
        duration_seconds=round(duration, 3),
        fps=round(fps, 3) if fps else None,
    )


def choose_frame_indices(frame_count: int, requested: int) -> list[int]:
    """
    Evenly spaced frame indices, each taken from the middle of its share of the video, so the very first and very
    last frames (often black or a fade) are not over-represented. Never more than the number of frames.
    """
    wanted = max(1, min(requested, MAX_FRAME_COUNT, frame_count))
    return [int((slot + 0.5) * frame_count / wanted) for slot in range(wanted)]


def sample_frames(path: Path, info: VideoInfo, requested: int = DEFAULT_FRAME_COUNT) -> Iterator[SampledFrame]:
    """
    Yields the chosen frames in order, one at a time. The video is read from the start without seeking, because
    seeking in compressed video is not exact. A frame that cannot be decoded is skipped, so fewer frames than chosen
    can be returned (for example when the file was cut short); the caller should compare the number it got with the
    number it asked for and tell the user. If none at all can be decoded, VideoError is raised.
    """
    path = Path(path)
    targets = choose_frame_indices(info.frame_count, requested)
    pending = set(targets)
    last_target = targets[-1]

    capture = _open(path)
    try:
        index = -1
        position = 0
        while capture.grab():
            index += 1
            if index > last_target or index > MAX_FRAMES_SCANNED:
                break
            if index not in pending:
                continue

            decoded, frame = capture.retrieve()
            if not decoded or frame is None or frame.ndim != 3 or frame.shape[2] != 3:
                logger.warning("Frame %d of the video could not be decoded and was skipped", index)
                continue

            height, width = frame.shape[:2]
            _check_dimensions(width, height)

            milliseconds = capture.get(cv2.CAP_PROP_POS_MSEC)
            if milliseconds > 0:
                timestamp = milliseconds / 1000.0
            elif info.fps is not None:
                timestamp = index / info.fps
            else:
                timestamp = None

            position += 1
            yield SampledFrame(
                position=position,
                frame_index=index,
                timestamp_seconds=round(timestamp, 3) if timestamp is not None else None,
                image=Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)),
            )
            if index == last_target:
                break

        if position == 0:
            # The file claimed it had frames but none of the chosen ones could be decoded.
            raise VideoError(400, UNREADABLE_MESSAGE)
    finally:
        capture.release()
