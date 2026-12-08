"""Background AI model warm-up: runs once, survives a failing model, reports status. Uses fake models only."""
import sys
import time
import types

import pytest
from fastapi.testclient import TestClient

from app.services import model_warmup


class _FakeDetector:
    def __init__(self, fail=False):
        self.fail = fail
        self.loaded = 0
        self.analysed = 0

    def load(self):
        if self.fail:
            raise OSError("The paging file is too small for this operation to complete.")
        self.loaded += 1

    def analyse(self, image):
        self.analysed += 1
        return {"prediction": "LIKELY_AUTHENTIC"}


class _FakeVoiceGuard:
    def __init__(self):
        self.started = 0

    def warm_up(self):
        self.started += 1


@pytest.fixture
def fake_models(monkeypatch):
    detectra, smaug, univfd = _FakeDetector(), _FakeDetector(fail=True), _FakeDetector()
    for module, name, obj in (
        ("app.services.ai_image_detector", "get_detector", detectra),
        ("app.services.smaug_image_detector", "get_smaug_detector", smaug),
        ("app.services.univfd_image_detector", "get_univfd_detector", univfd),
    ):
        fake = types.ModuleType(module)
        setattr(fake, name, lambda obj=obj: obj)
        monkeypatch.setitem(sys.modules, module, fake)
    monkeypatch.setattr(model_warmup, "_started", False)
    monkeypatch.setattr(model_warmup, "status", {"state": "not_started", "models": {}})
    return detectra, smaug, univfd


def _wait_done(timeout=5.0):
    end = time.time() + timeout
    while model_warmup.status["state"] != "done" and time.time() < end:
        time.sleep(0.02)


def test_warmup_loads_every_model_once_and_survives_a_failure(fake_models, monkeypatch):
    detectra, smaug, univfd = fake_models
    voice = _FakeVoiceGuard()

    monkeypatch.setattr(model_warmup, "available_memory_gb", lambda: 64.0)
    assert model_warmup.start_background_warmup("all", voice, min_free_gb=10) is True
    assert model_warmup.start_background_warmup("all", voice) is False  # only one warm-up per process
    _wait_done()

    models = model_warmup.status["models"]
    assert model_warmup.status["state"] == "done"
    assert models["detectra"]["ready"] is True and detectra.analysed == 1
    assert models["smaug"] == {"ready": False, "error": "OSError"}  # reported, and the others still loaded
    assert models["univfd"]["ready"] is True and univfd.loaded == 1
    assert models["voiceguard"]["ready"] is True and voice.started == 1


def test_warmup_without_voiceguard(fake_models):
    model_warmup.start_background_warmup("light", None)
    _wait_done()
    assert "voiceguard" not in model_warmup.status["models"]


def test_light_mode_loads_only_the_small_model(fake_models):
    detectra, smaug, univfd = fake_models
    model_warmup.start_background_warmup("light", _FakeVoiceGuard())
    _wait_done()
    assert set(model_warmup.status["models"]) == {"detectra", "voiceguard"}
    assert univfd.loaded == 0


def test_all_mode_is_skipped_when_memory_is_low(fake_models, monkeypatch):
    detectra, smaug, univfd = fake_models
    voice = _FakeVoiceGuard()
    monkeypatch.setattr(model_warmup, "available_memory_gb", lambda: 3.0)
    model_warmup.start_background_warmup("all", voice, min_free_gb=10)
    _wait_done()
    assert univfd.loaded == 0 and voice.started == 0
    assert "Only 3.0 GB" in model_warmup.status["skipped"]


def test_none_mode_starts_nothing(fake_models):
    assert model_warmup.start_background_warmup("none") is False
    assert model_warmup.status["state"] == "disabled"


def test_readiness_reports_warmup_but_depends_only_on_the_database(monkeypatch, fake_models):
    from app.core import database
    from app.main import app

    async def up(timeout=8.0):
        database.mark_available()
        return True, None

    monkeypatch.setattr(database, "probe_database", up)
    database._ready_cache.update(at=0.0, result=None)
    model_warmup.status.update(state="running", models={"smaug": {"ready": False, "error": "OSError"}})

    response = TestClient(app).get("/health/ready")
    assert response.status_code == 200  # a model still loading or failed does not make the API "not ready"
    body = response.json()
    assert body["ai_models"]["warmup"] == "running"
    assert body["ai_models"]["models"]["smaug"]["ready"] is False
    database._ready_cache.update(at=0.0, result=None)
