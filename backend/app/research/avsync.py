"""Research Phase 7 - experimental audio-video consistency (lip-sync) screening. On demand only.

Lightweight measurements with existing dependencies and weights (nothing is downloaded):
- Speech activity: energy in the 300-3400 Hz speech band (16 kHz mono from FFmpeg) above the clip's own noise floor.
  It cannot tell speech from singing, music or noise in that band.
- Faces: the YOLOv8n-face weights DeepGuard already uses (CPU, 10 samples per second). Small or turned faces can be missed.
- Mouth movement: frame-to-frame change of the lower-face region (normalised for brightness) minus the change of the
  upper face, so head motion and lighting changes largely cancel. A proxy for mouth movement, not lip landmarks.
- Synchronisation: correlation between mouth movement and the speech-band envelope at time shifts of up to +/-1 s.

All thresholds below are heuristics chosen for this screening and have NOT been validated on a labelled lip-sync
dataset. Results are measured signals plus an experimental reading of them, never confirmation of manipulation.
"""

from __future__ import annotations

import subprocess
import time
import wave
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np

from app.research.jobs import JobTimeout

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
RATE = 10  # timeline samples per second
AUDIO_RATE = 16000
MAX_ANALYSED_SECONDS = 60
MIN_SECONDS = 3
MAX_LAG = 10  # samples (1 s) for the whole clip
WINDOW, STEP, LOCAL_LAG = 30, 10, 5  # 3 s windows every 1 s, local shifts up to 0.5 s
OFFSET_SAMPLES = 3  # 0.3 s: smaller shifts are within the method's resolution
DETECT_WIDTH = 480
MIN_COUPLING = 0.3  # below this correlation no sync reading is made either way

LIMITATIONS = [
    "Experimental screening. The thresholds are heuristics and have not been validated on a labelled lip-sync dataset.",
    "Mouth movement is estimated from pixel changes in the lower face, not tracked lip landmarks; head turns, "
    "talking with hands, beards, masks, low resolution and compression all affect it.",
    "Speech activity is measured from audio energy in the speech frequency band; music, singing or noise in that band "
    "also count, and quiet speech can be missed.",
    "Small, turned or partly hidden faces can be missed. When several faces are visible the largest is followed, which may not be the speaker.",
    f"Only the first {MAX_ANALYSED_SECONDS} seconds are analysed.",
    "A flagged moment is a measured inconsistency to review, not confirmed manipulation; genuine videos (dubbing, "
    "off-screen speakers, streaming delays) can show the same signals, and well-made fakes may show none.",
]

READINGS = {
    "NO_AUDIO": ("Insufficient evidence: no audio track", "The video has no audio stream, so audio-video consistency cannot be measured."),
    "SILENT": ("Insufficient evidence: no measurable speech", "The audio track is silent or too quiet for speech activity to be measured."),
    "NO_FACE": ("Insufficient evidence: no face found", "A face was found in too few frames to measure mouth movement."),
    "INSUFFICIENT": ("Insufficient evidence", "Too few moments had both a visible face and speech to compare them reliably."),
    "POSSIBLE_OFFSET": ("Possible audio-video offset (experimental)", ""),
    "POSSIBLE_LOCAL_MISMATCH": ("Possible local inconsistencies (experimental)", ""),
    "WEAK_COUPLING": ("Inconclusive: mouth movement and speech were not clearly related", ""),
    "NO_MISMATCH_FOUND": ("No audio-video inconsistency found by this screening", ""),
}

REASONS = {
    "speech_without_mouth_motion": "speech while the tracked mouth moved much less than elsewhere in the clip",
    "local_offset": "mouth movement matched the speech better after a time shift",
    "face_lost_during_speech": "speech while no face was detected",
}

FACE_WEIGHTS = "yolov8n-face.pt"  # the small face detector DeepGuard already uses; never downloaded here
_face_model = None


class Unavailable(Exception):
    """The screening cannot run on this server; the message is safe to show."""


def _face_model_path() -> Path:
    import torch

    return Path(torch.hub.get_dir()) / "checkpoints" / FACE_WEIGHTS


def detect_faces(frames: list[np.ndarray]) -> list[list[tuple[int, int, int, int]]]:
    """Face boxes (x, y, w, h) per BGR frame, from the existing YOLOv8n-face weights on the CPU. Holds the shared
    inference lock for one small batch at a time so production verification is never blocked for long."""
    global _face_model
    from app.services.inference_guard import run_locked

    if _face_model is None:
        path = _face_model_path()
        if not path.is_file():
            raise Unavailable("The face detector used by DeepGuard is not installed on this server.")
        from ultralytics import YOLO

        _face_model = YOLO(str(path), task="detect")
    results = run_locked(_face_model, frames, conf=0.5, imgsz=320, device="cpu", verbose=False)
    out = []
    for result in results:
        boxes = []
        for x1, y1, x2, y2 in result.boxes.xyxy.tolist():
            if x2 - x1 >= 12 and y2 - y1 >= 12:
                boxes.append((int(x1), int(y1), int(x2 - x1), int(y2 - y1)))
        out.append(boxes)
    return out


def _roi(gray, box, top, bottom, left, right) -> np.ndarray:
    x, y, w, h = box
    part = gray[max(0, int(y + top * h)):max(0, int(y + bottom * h)), max(0, int(x + left * w)):max(0, int(x + right * w))]
    if part.shape[0] < 4 or part.shape[1] < 4:
        return None
    part = cv2.resize(part, (32, 16), interpolation=cv2.INTER_AREA).astype(np.float32)
    return (part - part.mean()) / (part.std() + 1.0)


def _iou(a, b) -> float:
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    w = max(0, min(ax + aw, bx + bw) - max(ax, bx))
    h = max(0, min(ay + ah, by + bh) - max(ay, by))
    inter = w * h
    return inter / float(aw * ah + bw * bh - inter or 1)


def read_audio(path: Path, seconds: float = MAX_ANALYSED_SECONDS) -> np.ndarray | None:
    """Mono 16 kHz samples in [-1, 1], or None when the file has no decodable audio stream."""
    run = subprocess.run(
        [FFMPEG, "-hide_banner", "-loglevel", "error", "-i", str(path), "-t", str(seconds), "-vn",
         # first_pts=0 pads with silence when the audio stream starts after the video (an edited or remuxed file),
         # so audio sample times stay on the video's clock.
         "-af", "aresample=async=1:first_pts=0",
         "-ac", "1", "-ar", str(AUDIO_RATE), "-f", "s16le", "-acodec", "pcm_s16le", "pipe:1"],
        capture_output=True, timeout=90, check=False,
    )
    if run.returncode != 0 or not run.stdout:
        return None
    return np.frombuffer(run.stdout, dtype="<i2").astype(np.float32) / 32768.0


def audio_track(samples: np.ndarray | None, count: int) -> tuple[np.ndarray, np.ndarray]:
    """Speech-band level (dBFS) and speech activity (bool) at each timeline sample."""
    if samples is None:
        return np.full(count, np.nan), np.zeros(count, bool)
    hop = AUDIO_RATE // RATE
    freqs = np.fft.rfftfreq(hop, 1 / AUDIO_RATE)
    band = (freqs >= 300) & (freqs <= 3400)
    window = np.hanning(hop)
    level = np.full(count, np.nan)
    for i in range(count):
        chunk = samples[i * hop:(i + 1) * hop]
        if len(chunk) < hop // 2:
            break
        spectrum = np.abs(np.fft.rfft(np.pad(chunk, (0, hop - len(chunk))) * window)) ** 2
        power = spectrum[band].sum() / (window ** 2).sum() / hop * 2
        level[i] = 10 * np.log10(power + 1e-12)
    known = level[~np.isnan(level)]
    if not len(known):
        return level, np.zeros(count, bool)
    floor = float(np.percentile(known, 10))
    speech = np.nan_to_num(level, nan=-200) > max(floor + 10, -50)
    # Fill one-sample gaps (pauses between syllables) and drop isolated one-sample blips.
    smooth = speech.copy()
    smooth[1:-1] |= speech[:-2] & speech[2:]
    smooth[1:-1] &= speech[:-2] | speech[2:]
    return level, smooth


def _measure(frames, found, faces, mouth, state) -> None:
    """Fills faces/mouth for one batch of (sample, gray frame, same-frame-as-previous) entries."""
    for (sample, gray, repeat), boxes in zip(frames, found):
        faces[sample] = len(boxes)
        prev = state.get("prev")
        if repeat or not boxes:  # a repeated frame (video slower than 10 fps) has no new movement to measure
            if not boxes:
                state["prev"] = None
            continue
        box = max(boxes, key=lambda f: f[2] * f[3])
        if prev is not None:
            near = max(boxes, key=lambda f: _iou(f, prev[0]))
            if _iou(near, prev[0]) >= 0.3:
                box = near  # keep following the same face
        m, u = _roi(gray, box, 0.65, 0.95, 0.25, 0.75), _roi(gray, box, 0.2, 0.45, 0.2, 0.8)
        if m is None or u is None:
            state["prev"] = None
            continue
        if prev is not None and _iou(box, prev[0]) >= 0.3:
            mouth[sample] = max(0.0, float(np.abs(m - prev[1]).mean() - np.abs(u - prev[2]).mean()))
        state["prev"] = (box, m, u)


def video_track(path: Path, fps: float | None, limit: float, check, batch: int = 10) -> dict:
    """Faces and mouth movement at RATE samples per second for the first `limit` seconds."""
    capture = cv2.VideoCapture(str(path))
    count = int(limit * RATE)
    faces = np.zeros(count, int)
    mouth = np.full(count, np.nan)
    state: dict = {}
    pending: list = []
    index, sample = 0, 0
    span = 1.0 / fps if fps else 1.0 / RATE  # how long each frame is on screen

    def flush():
        if pending:
            colour = [p[3] for p in pending]
            _measure([p[:3] for p in pending], detect_faces(colour), faces, mouth, state)
            pending.clear()
            check(sample, count)

    try:
        while sample < count and capture.grab():
            t = index / fps if fps else capture.get(cv2.CAP_PROP_POS_MSEC) / 1000.0
            index += 1
            if t + span - 1e-6 <= sample / RATE:  # shown entirely before the next sample time
                continue
            ok, frame = capture.retrieve()
            if not ok:
                break
            scale = min(1.0, DETECT_WIDTH / frame.shape[1])
            if scale < 1:
                frame = cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
            gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
            first = True
            while sample < count and sample / RATE < t + span - 1e-6:  # samples falling while this frame is shown
                pending.append((sample, gray, not first, frame))
                first = False
                sample += 1
                if len(pending) >= batch:
                    flush()
        flush()
    finally:
        capture.release()
    return {"samples": sample, "faces": faces[:sample], "mouth": mouth[:sample]}


def _pearson(a: np.ndarray, b: np.ndarray, minimum: int) -> float | None:
    ok = ~(np.isnan(a) | np.isnan(b))
    if ok.sum() < minimum:
        return None
    x, y = a[ok], b[ok]
    if x.std() < 1e-9 or y.std() < 1e-9:
        return None
    return float(np.corrcoef(x, y)[0, 1])


def lag_curve(mouth: np.ndarray, level: np.ndarray, max_lag: int, minimum: int) -> dict[int, float | None]:
    """r(L) between mouth[i] and level[i + L]; L > 0 means the audio comes later than the mouth movement."""
    n = len(mouth)
    out = {}
    for lag in range(-max_lag, max_lag + 1):
        if lag >= 0:
            out[lag] = _pearson(mouth[:n - lag], level[lag:], minimum)
        else:
            out[lag] = _pearson(mouth[-lag:], level[:n + lag], minimum)
    return out


def _best(curve: dict[int, float | None]) -> tuple[int | None, float | None]:
    known = {k: v for k, v in curve.items() if v is not None}
    if not known:
        return None, None
    lag = max(known, key=lambda k: (known[k], -abs(k)))
    return lag, known[lag]


def _mean(values) -> float | None:
    values = np.asarray(values, float)
    values = values[~np.isnan(values)]
    return float(values.mean()) if len(values) else None


def _windows(speech, faces, mouth, envelope, ref) -> list[dict]:
    out = []
    n = len(speech)
    for start in range(0, max(1, n - WINDOW + 1), STEP):
        end = min(n, start + WINDOW)
        s, f, m = speech[start:end], faces[start:end], mouth[start:end]
        speech_share, face_share = float(s.mean()), float((f > 0).mean())
        reasons = []
        if speech_share >= 0.5 and face_share < 0.5:
            reasons.append("face_lost_during_speech")
        talking = _mean(m[s])
        if speech_share >= 0.5 and face_share >= 0.8 and ref and talking is not None and talking < 0.35 * ref:
            reasons.append("speech_without_mouth_motion")
        local = lag_curve(m, envelope[start:end], LOCAL_LAG, 20)
        lag, r = _best(local)
        r0 = local.get(0)
        if (lag is not None and abs(lag) >= OFFSET_SAMPLES and r >= 0.4 and r0 is not None and r - r0 >= 0.2
                and speech_share >= 0.3):
            reasons.append("local_offset")
        out.append({"start": start / RATE, "end": end / RATE, "speech_share": round(speech_share, 2),
                    "face_share": round(face_share, 2), "multiple_faces_share": round(float((f > 1).mean()), 2),
                    "r_lag0": None if r0 is None else round(r0, 3), "best_lag_s": None if lag is None else lag / RATE,
                    "best_r": None if r is None else round(r, 3), "reasons": reasons})
    return out


def _ranges(windows: list[dict]) -> list[dict]:
    """Overlapping flagged windows merged into suspicious time ranges."""
    ranges: list[dict] = []
    for w in windows:
        if not w["reasons"]:
            continue
        if ranges and w["start"] <= ranges[-1]["end"]:
            ranges[-1]["end"] = w["end"]
            ranges[-1]["reasons"] = sorted(set(ranges[-1]["reasons"]) | set(w["reasons"]))
        else:
            ranges.append({"start": w["start"], "end": w["end"], "reasons": sorted(w["reasons"])})
    for r in ranges:
        r["explanation"] = "; ".join(REASONS[k] for k in r["reasons"])
    return ranges


def assess(level: np.ndarray, speech: np.ndarray, faces: np.ndarray, mouth: np.ndarray, has_audio: bool) -> dict:
    """Measurements and the experimental reading from aligned timeline arrays (pure function; unit-tested)."""
    n = len(speech)
    face = faces > 0
    usable = face & ~np.isnan(mouth)
    known_level = level[~np.isnan(level)]
    floor = float(np.percentile(known_level, 10)) if len(known_level) else None
    envelope = np.where(np.isnan(level), np.nan, np.maximum(level, floor if floor is not None else 0))
    ref = _mean(mouth[speech & usable])
    curve = lag_curve(mouth, envelope, MAX_LAG, 30) if has_audio else {}
    lag, best_r = _best(curve)
    r0 = curve.get(0)
    silent_mouth = _mean(mouth[~speech & usable]) if has_audio else None
    windows = _windows(speech, faces, mouth, envelope, ref) if has_audio else []
    ranges = _ranges(windows)
    m = {
        "seconds": round(n / RATE, 1),
        "speech_share": round(float(speech.mean()), 3) if n else 0.0,
        "face_share": round(float(face.mean()), 3) if n else 0.0,
        "multiple_faces_share": round(float((faces > 1).mean()), 3) if n else 0.0,
        "comparable_speech_seconds": round(float((speech & usable).sum()) / RATE, 1),
        "r_at_zero_shift": None if r0 is None else round(r0, 3),
        "best_shift_seconds": None if lag is None else lag / RATE,
        "r_at_best_shift": None if best_r is None else round(best_r, 3),
        "mouth_motion_speech": None if ref is None else round(ref, 4),
        "mouth_motion_silence": None if silent_mouth is None else round(silent_mouth, 4),
    }
    if not has_audio:
        code = "NO_AUDIO"
    elif m["speech_share"] < 0.05:
        code = "SILENT"
    elif m["face_share"] < 0.2:
        code = "NO_FACE"
    elif (speech & usable).sum() < 20 or usable.sum() < 30 or n < MIN_SECONDS * RATE or best_r is None:
        code = "INSUFFICIENT"
    elif abs(lag) >= OFFSET_SAMPLES and best_r >= 0.3 and r0 is not None and best_r - r0 >= 0.15:
        code = "POSSIBLE_OFFSET"
    elif any(r["reasons"] != ["face_lost_during_speech"] for r in ranges):
        code = "POSSIBLE_LOCAL_MISMATCH"
    elif best_r < MIN_COUPLING:
        code = "WEAK_COUPLING"
    else:
        code = "NO_MISMATCH_FOUND"
    label, message = READINGS[code]
    if code == "POSSIBLE_OFFSET":
        later = "audio comes later than" if lag > 0 else "audio comes earlier than"
        message = (f"Mouth movement matched the speech best when shifted by {abs(lag) / RATE:.1f} s ({later} the mouth "
                   f"movement): r = {best_r:.2f} versus {r0:.2f} without a shift. This can come from editing, dubbing "
                   "or an encoding delay; it is not proof of manipulation.")
    elif code == "POSSIBLE_LOCAL_MISMATCH":
        message = (f"{len(ranges)} time range(s) showed measured inconsistencies (listed below). They are moments to "
                   "review, not confirmed manipulation.")
    elif code == "WEAK_COUPLING":
        message = (f"The best correlation between mouth movement and speech was only {best_r:.2f} (below {MIN_COUPLING}). "
                   "This is common in "
                   "genuine videos too (head motion, small faces, an off-screen speaker), so no conclusion is drawn.")
    elif code == "NO_MISMATCH_FOUND":
        message = (f"Mouth movement and speech were related without a meaningful time shift (r = {r0:.2f} at 0 s; "
                   f"best {best_r:.2f} at {lag / RATE:+.1f} s) and no inconsistent moments were flagged. This does not "
                   "show the video is genuine.")
    notes = []
    if m["multiple_faces_share"] >= 0.2:
        notes.append(f"Several faces were visible in {m['multiple_faces_share'] * 100:.0f}% of samples; the largest "
                     "(or continuously tracked) face was measured, which may not be the speaker.")
    if code not in ("NO_AUDIO", "SILENT", "NO_FACE") and 0.2 <= m["face_share"] < 0.5:
        notes.append(f"A face was found in only {m['face_share'] * 100:.0f}% of samples, so the evidence is limited.")
    return {"measurements": m, "lag_curve": [{"shift_s": k / RATE, "r": None if v is None else round(v, 3)}
                                             for k, v in sorted(curve.items())],
            "windows": windows, "suspicious": ranges,
            "reading": {"code": code, "label": label, "message": message, "experimental": True, "notes": notes}}


def _write_wav(samples: np.ndarray, path: Path, seconds: float = 4.04) -> None:
    clip = (np.clip(samples[:int(seconds * AUDIO_RATE)], -1, 1) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(AUDIO_RATE)
        out.writeframes(clip.tobytes())


def production_results(path: Path, info, samples, voiceguard, tmp_dir: Path, check, done: int, total: int) -> dict:
    """Existing production detectors, unchanged: 3 evenly spaced frames (3-detector vote) and VoiceGuard on the
    first 4.04 s of audio. Reported separately from the synchronisation measurements."""
    from app.api.ai_video_analysis import _analyse_frame, _assess
    from app.services.inference_guard import run_locked
    from app.services.video_frame_extractor import sample_frames

    out: dict = {}
    frames = []
    iterator = sample_frames(path, info, 3)
    try:
        for sampled in iterator:
            check(done + len(frames), total)
            result = run_locked(_analyse_frame, sampled.image)
            sampled.image.close()
            frames.append({"timestamp_seconds": sampled.timestamp_seconds, "prediction": result.get("prediction")})
            frames[-1]["full"] = result
    except JobTimeout:
        raise
    except Exception:  # reported as unavailable rather than failing the whole screening
        pass
    finally:
        iterator.close()
    if frames:
        a = _assess([f.pop("full") for f in frames])
        out["video"] = {"status": "ok", "label": a["label"], "message": a["message"], "frames": frames}
    else:
        out["video"] = {"status": "unavailable", "message": "The production frame detectors gave no result."}
    check(total - 1, total)
    if samples is None or voiceguard is None:
        out["voice"] = {"status": "unavailable",
                        "message": "No audio track." if samples is None else "VoiceGuard is not running on the server."}
        return out
    wav = tmp_dir / f"av_{time.time_ns()}.wav"
    try:
        _write_wav(samples, wav)
        r = voiceguard.analyze(str(wav))
        out["voice"] = {"status": "ok", "prediction": r["prediction"], "spoof_score": float(r["spoof_score"]),
                        "message": "VoiceGuard (AASIST) score for the first ~4 s of audio; a model score, not proof."}
    except Exception:
        out["voice"] = {"status": "unavailable", "message": "VoiceGuard could not analyse the audio."}
    finally:
        wav.unlink(missing_ok=True)
    return out


def analyse(path: Path, info, check, *, detectors: bool = False, voiceguard=None, tmp_dir: Path | None = None) -> dict:
    started = time.monotonic()
    limit = min(info.duration_seconds or MAX_ANALYSED_SECONDS, MAX_ANALYSED_SECONDS)
    count = max(1, int(limit * RATE))
    total = count + (4 if detectors else 0)
    check(0, total)
    samples = read_audio(path, limit)
    video = video_track(path, info.fps, limit, lambda d, _t: check(d, total))
    n = video["samples"]
    level, speech = audio_track(samples, n)
    result = assess(level, speech, video["faces"], video["mouth"], samples is not None)
    mouth = video["mouth"]
    result.update({
        "experimental": True,
        "video": {"duration_seconds": info.duration_seconds, "fps": info.fps, "width": info.width,
                  "height": info.height, "has_audio": samples is not None,
                  "analysed_seconds": round(n / RATE, 1),
                  "truncated": bool(info.duration_seconds and info.duration_seconds > MAX_ANALYSED_SECONDS)},
        "timeline": {"rate": RATE,
                     "audio_db": [None if np.isnan(v) else round(float(v), 1) for v in level],
                     "speech": [int(v) for v in speech],
                     "faces": [int(v) for v in video["faces"]],
                     "mouth": [None if np.isnan(v) else round(float(v), 4) for v in mouth]},
        "method": {"speech": "Speech-band (300-3400 Hz) energy above the clip's noise floor",
                   "faces": "YOLOv8n-face detector (already used by DeepGuard), CPU",
                   "mouth": "Lower-face pixel change minus upper-face change (head motion compensated)",
                   "sync": "Correlation of mouth movement with the speech-band envelope, shifts up to +/-1 s"},
        "limitations": LIMITATIONS,
    })
    if detectors:
        result["production"] = production_results(path, info, samples, voiceguard, tmp_dir or path.parent,
                                                   check, count, total)
    result["seconds"] = round(time.monotonic() - started, 1)
    return result
