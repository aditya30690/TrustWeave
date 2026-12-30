"""W.5: video and voice results are saved to a logged-in user's history (summary only, never the media), and the
analysis answer is unchanged when saving is impossible (anonymous, or migration 014 not applied yet)."""

import io
import json
import math
import struct
import types
import wave

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import IntegrityError

from app.api import ai_video_analysis, image_analysis, voice_analysis
from app.core.database import get_session

USER = "aaaaaaaa-0000-0000-0000-000000000001"


class FakeSession:
    def __init__(self, fail_with=None):
        self.fail_with = fail_with
        self.inserted = []
        self.commits = 0

    def begin_nested(self):
        session = self

        class Nested:
            async def __aenter__(self):
                return self

            async def __aexit__(self, *exc):
                return False

        return Nested()

    async def execute(self, statement, params=None):
        if self.fail_with:
            raise self.fail_with
        self.inserted.append(params)
        return types.SimpleNamespace(scalar_one=lambda: "report-1")

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        pass


def _wav(seconds=1.0, rate=16000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(i / 20))) for i in range(int(seconds * rate))))
    return buf.getvalue()


def _voice_client(session, monkeypatch, user_id):
    async def optional_user(request, s):
        return user_id

    monkeypatch.setattr(image_analysis, "_optional_user_id", optional_user)
    app = FastAPI()
    app.include_router(voice_analysis.router)
    app.state.voiceguard = types.SimpleNamespace(analyze=lambda path: {
        "prediction": "SPOOF", "bonafide_score": 0.2, "spoof_score": 0.8, "device": "cpu"})
    app.dependency_overrides[get_session] = lambda: session
    return TestClient(app)


def test_voice_result_is_saved_for_a_logged_in_user_without_the_audio(monkeypatch):
    session = FakeSession()
    audio = _wav()
    body = _voice_client(session, monkeypatch, USER).post(
        "/api/voice/analyze", files={"file": ("clip.wav", audio, "audio/wav")}).json()
    assert body["prediction"] == "SPOOF" and body["saved_to_history"] is True
    [params] = session.inserted
    assert params["report_type"] == "voice_detection" and params["user_id"] == USER
    details = json.loads(params["details"])
    assert details["prediction"] == "SPOOF" and details["spoof_score"] == 0.8
    assert len(params["sha256"]) == 64 and params["file_size_bytes"] == len(audio)
    assert "audio" not in json.dumps(details).lower().replace("audio/", "")  # summary only, no media


def test_voice_result_for_an_anonymous_visitor_is_not_saved(monkeypatch):
    session = FakeSession()
    body = _voice_client(session, monkeypatch, None).post(
        "/api/voice/analyze", files={"file": ("clip.wav", _wav(), "audio/wav")}).json()
    assert body["prediction"] == "SPOOF" and body["saved_to_history"] is False
    assert "voice reports" in body["save_message"] and session.inserted == []


def test_without_migration_014_the_analysis_is_still_returned(monkeypatch):
    error = IntegrityError("INSERT", {}, Exception('new row violates check constraint "image_analysis_reports_report_type_check"'))
    body = _voice_client(FakeSession(fail_with=error), monkeypatch, USER).post(
        "/api/voice/analyze", files={"file": ("clip.wav", _wav(), "audio/wav")}).json()
    assert body["prediction"] == "SPOOF" and body["saved_to_history"] is False
    assert body["save_status"] == "storage_not_ready" and "migration 014" in body["save_message"]


def test_video_history_summary_has_the_reading_and_counts_but_no_frames():
    info = types.SimpleNamespace(container="mp4", width=640, height=360, duration_seconds=4.0, fps=25.0)
    assessment = {"code": "NONE_FLAGGED", "label": "No frame flagged", "message": "m", "counts": {"flagged_ai": 0},
                  "method": "x", "detector_signals": {"big": list(range(100))}}
    details = ai_video_analysis.video_history_details(assessment, info, 8, 8, 7, {"status": "success", "label": "Real",
                                                                                  "fake_score": 0.1, "raw": "x"})
    assert details["code"] == "NONE_FLAGGED" and details["frames_analysed"] == 7 and details["video"]["width"] == 640
    assert "frames" not in details and "detector_signals" not in details
    assert details["deepguard"] == {"status": "success", "label": "Real", "fake_score": 0.1}


def test_other_constraint_failures_are_not_reported_as_a_missing_migration(monkeypatch):
    error = IntegrityError("INSERT", {}, Exception('new row violates check constraint "image_analysis_reports_filename_check"'))
    body = _voice_client(FakeSession(fail_with=error), monkeypatch, USER).post(
        "/api/voice/analyze", files={"file": ("clip.wav", _wav(), "audio/wav")}).json()
    assert body["save_status"] == "save_failed" and "migration" not in body["save_message"]


def test_voice_file_name_is_reduced_to_a_safe_base_name(monkeypatch):
    session = FakeSession()
    _voice_client(session, monkeypatch, USER).post(
        "/api/voice/analyze", files={"file": ("dir/" + "a" * 300 + ".wav", _wav(), "audio/wav")})
    [params] = session.inserted
    assert len(params["filename"]) <= 255 and "/" not in params["filename"]
