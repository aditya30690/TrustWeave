"""Research Phase 7: audio-video consistency screening. Synthetic signals for the measurements and readings, tiny
generated videos (FFmpeg test sources) for the pipeline; no detector or VoiceGuard model is loaded."""

import subprocess
import time

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import research
from app.research import avsync


def _signals(n=240, shift=0, seed=7):
    """Speech in irregular bursts; mouth movement follows the speech (shift > 0: audio arrives later)."""
    rng = np.random.default_rng(seed)
    talk = np.zeros(n + 20, bool)
    i = 0
    while i < n + 20:
        length = int(rng.integers(3, 12))
        talk[i:i + length] = rng.random() < 0.6
        i += length
    mouth = np.where(talk[10:10 + n], 0.3, 0.03) + rng.normal(0, 0.03, n)
    audio_talk = talk[10 - shift:10 - shift + n]
    level = np.where(audio_talk, -30.0, -70.0) + rng.normal(0, 2, n)
    return level, audio_talk.copy(), np.ones(n, int), np.clip(mouth, 0, None)


def test_aligned_speech_and_mouth_movement_finds_no_mismatch():
    level, speech, faces, mouth = _signals()
    out = avsync.assess(level, speech, faces, mouth, True)
    assert out["reading"]["code"] == "NO_MISMATCH_FOUND"
    assert out["measurements"]["best_shift_seconds"] == 0
    assert out["measurements"]["r_at_zero_shift"] > 0.8
    assert "does not show the video is genuine" in out["reading"]["message"]
    assert out["reading"]["experimental"] is True


def test_shifted_audio_is_reported_as_a_possible_offset_with_its_direction():
    level, speech, faces, mouth = _signals(shift=5)
    out = avsync.assess(level, speech, faces, mouth, True)
    assert out["reading"]["code"] == "POSSIBLE_OFFSET"
    assert out["measurements"]["best_shift_seconds"] == 0.5
    assert "audio comes later" in out["reading"]["message"] and "not proof" in out["reading"]["message"]


def test_speech_with_a_still_mouth_is_flagged_as_a_time_range():
    level, speech, faces, mouth = _signals()
    speech[100:140] = True
    level[100:140] = -30
    mouth[100:140] = 0.0
    out = avsync.assess(level, speech, faces, mouth, True)
    assert out["reading"]["code"] in ("POSSIBLE_LOCAL_MISMATCH", "POSSIBLE_OFFSET")
    flagged = [r for r in out["suspicious"] if "speech_without_mouth_motion" in r["reasons"]]
    assert flagged and flagged[0]["start"] <= 10.0 and flagged[0]["end"] >= 14.0


def test_insufficient_evidence_cases_never_produce_a_sync_reading():
    level, speech, faces, mouth = _signals()
    assert avsync.assess(np.full_like(level, np.nan), np.zeros_like(speech), faces, mouth, False)["reading"]["code"] == "NO_AUDIO"
    assert avsync.assess(level, np.zeros_like(speech), faces, mouth, True)["reading"]["code"] == "SILENT"
    no_face = avsync.assess(level, speech, np.zeros_like(faces), np.full_like(mouth, np.nan), True)
    assert no_face["reading"]["code"] == "NO_FACE" and no_face["suspicious"]  # speech with no face is still listed
    short = avsync.assess(level[:20], speech[:20], faces[:20], mouth[:20], True)
    assert short["reading"]["code"] == "INSUFFICIENT"


def test_multiple_faces_are_disclosed():
    level, speech, faces, mouth = _signals()
    out = avsync.assess(level, speech, faces * 2, mouth, True)
    assert any("Several faces" in note for note in out["reading"]["notes"])


def test_speech_activity_uses_the_speech_band_and_the_clip_noise_floor():
    t = np.arange(avsync.AUDIO_RATE * 4) / avsync.AUDIO_RATE
    tone = 0.3 * np.sin(2 * np.pi * 800 * t) * (np.floor(t) % 2 == 0)  # 800 Hz on, off, on, off
    level, speech = avsync.audio_track(tone.astype(np.float32), 40)
    assert speech[:10].mean() > 0.8 and speech[10:20].mean() < 0.2 and speech[20:30].mean() > 0.8
    low = 0.3 * np.sin(2 * np.pi * 80 * t) * (np.floor(t) % 2 == 0)  # below the speech band
    assert avsync.audio_track(low.astype(np.float32), 40)[1].sum() == 0
    assert avsync.audio_track(None, 5)[1].sum() == 0


def _video(path, audio, rate=10):
    args = [avsync.FFMPEG, "-y", "-loglevel", "error", "-f", "lavfi", "-i", f"testsrc=size=160x120:rate={rate}:duration=4"]
    if audio:
        args += ["-f", "lavfi", "-i", "sine=frequency=700:sample_rate=16000:duration=4",
                 "-af", "volume=enable='lt(mod(t,1),0.5)':volume=0", "-c:a", "aac"]
    subprocess.run(args + ["-c:v", "mpeg4", "-pix_fmt", "yuv420p", "-shortest", str(path)], check=True, timeout=60)
    return path.read_bytes()


@pytest.fixture
def http(monkeypatch, tmp_path):
    monkeypatch.setattr(research, "available_commit_gb", lambda: 8.0)
    monkeypatch.setattr(research, "TMP_DIR", tmp_path / "uploads")
    monkeypatch.setattr(avsync, "detect_faces", lambda frames: [[] for _ in frames])  # no model in tests
    app = FastAPI()
    app.include_router(research.router)
    app.dependency_overrides[research.current_user] = lambda: type("U", (), {"id": "u1"})()
    return TestClient(app)


def _run(http, data, name="v.mp4"):
    started = http.post("/api/research/avsync", files={"file": (name, data, "video/mp4")})
    assert started.status_code == 202, started.text
    for _ in range(500):
        body = http.get(f"/api/research/jobs/{started.json()['job']}").json()
        if body["status"] != "running":
            return body
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_api_measures_audio_and_faces_and_deletes_the_upload(http, tmp_path):
    body = _run(http, _video(tmp_path / "with_audio.mp4", True))
    assert body["status"] == "done", body
    result = body["result"]
    assert result["video"]["has_audio"] and 30 <= len(result["timeline"]["speech"]) <= 41
    assert 0.3 < result["measurements"]["speech_share"] < 0.7  # the tone is on half of the time
    assert result["reading"]["code"] == "NO_FACE"  # a test pattern has no face: no sync reading is made
    assert "production" not in result  # production detectors run only when asked for
    assert not list((tmp_path / "uploads").iterdir())

    silent = _run(http, _video(tmp_path / "no_audio.mp4", False))["result"]
    assert silent["reading"]["code"] == "NO_AUDIO" and not silent["video"]["has_audio"]
    assert all(v is None for v in silent["timeline"]["audio_db"])


def test_api_validates_uploads(http):
    assert http.post("/api/research/avsync", files={"file": ("a.avi", b"x", "video/avi")}).status_code == 400
    assert http.post("/api/research/avsync", files={"file": ("a.mp4", b"", "video/mp4")}).status_code == 400
    assert http.post("/api/research/avsync", files={"file": ("a.mp4", b"not a video", "video/mp4")}).status_code in (400, 415, 422)
    assert http.get("/api/research/experiments").json()["explainability"]["avsync"]["max_seconds"] == 60


def test_avsync_requires_sign_in():
    app = FastAPI()
    app.include_router(research.router)
    assert TestClient(app).post("/api/research/avsync", files={"file": ("a.mp4", b"x", "video/mp4")}).status_code == 401


def test_video_track_measures_the_followed_face_and_skips_repeated_frames(tmp_path, monkeypatch):
    monkeypatch.setattr(avsync, "detect_faces", lambda frames: [[(40, 20, 80, 80), (0, 0, 20, 20)] for _ in frames])
    path = tmp_path / "slow.mp4"
    _video(path, False, rate=5)  # 5 fps: every second 10 Hz sample repeats the previous frame
    calls = []
    out = avsync.video_track(path, 5.0, 4.0, lambda d, t: calls.append((d, t)))
    assert out["samples"] == 40 and set(out["faces"]) == {2}
    measured = ~np.isnan(out["mouth"])
    assert measured[2::2].all() and not measured[1::2].any()  # repeats carry no movement
    assert calls[-1] == (40, 40)


def test_missing_face_weights_are_reported_not_downloaded(monkeypatch, tmp_path):
    from app.research import jobs

    monkeypatch.setattr(avsync, "_face_model", None)
    monkeypatch.setattr(avsync, "_face_model_path", lambda: tmp_path / "missing.pt")
    with pytest.raises(avsync.Unavailable) as error:
        avsync.detect_faces([np.zeros((8, 8, 3), np.uint8)])
    assert "not installed" in jobs._error_message(error.value)


def test_unrelated_mouth_movement_gives_no_sync_reading_either_way():
    level, speech, faces, _ = _signals()
    noise = np.random.default_rng(1).random(len(level)) * 0.2
    out = avsync.assess(level, speech, faces, noise, True)
    assert out["reading"]["code"] in ("WEAK_COUPLING", "POSSIBLE_LOCAL_MISMATCH")
    assert out["reading"]["code"] != "NO_MISMATCH_FOUND"


def test_audio_that_starts_late_stays_on_the_video_clock(tmp_path):
    base = tmp_path / "base.mp4"
    _video(base, True)
    late = tmp_path / "late.mp4"
    subprocess.run([avsync.FFMPEG, "-y", "-loglevel", "error", "-i", str(base), "-itsoffset", "0.5", "-i", str(base),
                    "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", str(late)], check=True, timeout=60)
    a, b = avsync.read_audio(base), avsync.read_audio(late)
    on = lambda x: int(np.argmax(np.abs(x) > 0.05)) / avsync.AUDIO_RATE  # noqa: E731  first audible sample
    assert abs((on(b) - on(a)) - 0.5) < 0.06
