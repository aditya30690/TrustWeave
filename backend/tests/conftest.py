import os

# The app reads this at import time. Nothing in these tests opens a real
# database connection: every database call goes to a fake session below.
os.environ.setdefault("SUPABASE_DB_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

# Never let a test use real email credentials. The settings read backend/.env, so without this a developer's Gmail
# login would be loaded during the tests. An environment variable beats the .env file, and an empty value means
# "email is not configured", so send_email() refuses before it connects anywhere. (Tests that build their own
# Settings(...) with explicit values are not affected.)
os.environ["SMTP_USERNAME"] = ""
os.environ["SMTP_PASSWORD"] = ""

import smtplib
import uuid

import pytest
from fastapi.testclient import TestClient

from app.core.database import get_session
from app.main import app


class _Result:
    def scalar_one(self):
        return uuid.UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")


class _Nested:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class FakeSession:
    """Records every statement's parameters; can be told to fail."""

    def __init__(self, error: Exception | None = None):
        self.params: list[dict] = []
        self.error = error
        self.committed = False
        self.rolled_back = False

    async def execute(self, statement, params=None):
        if self.error:
            raise self.error
        self.params.append(params or {})
        return _Result()

    def begin_nested(self):
        return _Nested()

    async def commit(self):
        self.committed = True

    async def rollback(self):
        self.rolled_back = True


class _BlockedSMTP:
    """Stands in for smtplib.SMTP / SMTP_SSL in every test, so no test can open a real mail connection."""

    def __init__(self, *args, **kwargs):
        raise RuntimeError("Real SMTP connections are blocked in tests. Mock send_email or smtplib.SMTP in the test.")


@pytest.fixture(autouse=True)
def block_real_email(monkeypatch):
    """
    Second safety net behind the empty credentials above: any attempt to connect to a mail server fails.

    This does not get in the way of tests that mock email themselves. They replace `send_email` (or `smtplib.SMTP`)
    with their own monkeypatch inside the test, which is applied after this fixture and wins; both are undone
    in reverse order afterwards.
    """
    monkeypatch.setattr(smtplib, "SMTP", _BlockedSMTP)
    monkeypatch.setattr(smtplib, "SMTP_SSL", _BlockedSMTP)


@pytest.fixture
def fake_session():
    session = FakeSession()
    app.dependency_overrides[get_session] = lambda: session
    yield session
    app.dependency_overrides.clear()


@pytest.fixture
def client(fake_session):
    # No `with`: the startup database check is deliberately not run.
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def logged_in(monkeypatch):
    """Makes the session check return a fixed user, as a valid cookie would."""
    user_id = "11111111-1111-1111-1111-111111111111"

    async def fake_lookup(request, session):
        return user_id

    monkeypatch.setattr("app.api.image_analysis._optional_user_id", fake_lookup)
    return user_id

# ---------------------------------------------------------------------------------------------------------------
# AI models are replaced by lightweight stand-ins in every test.
#
# Before this, tests that call the payment, image or video services loaded the real Smaug and UnivFD models (several
# GB). With the backend also running, that exhausted the Windows commit limit and the test process crashed with a
# native access violation inside torch.jit.load. The tests check TrustWeave's own logic (rules, voting, responses), so
# fixed, clearly-labelled stand-in results are enough. A test can still use the real models with
# @pytest.mark.real_models.
# ---------------------------------------------------------------------------------------------------------------

def pytest_configure(config):
    config.addinivalue_line("markers", "real_models: use the real AI detection models instead of test stand-ins")


def _stub_result(model):
    return {
        "available": True,
        "status": "success",
        "model": model,
        "model_id": f"test-stub/{model}",
        "prediction": "LIKELY_AUTHENTIC",
        "reason": "test_stub",
        "ai_score": 0.1,
        "authentic_score": 0.9,
        "detail_view_disagrees": False,
        "views": [{"key": "test_stub", "description": f"{model} test stand-in", "ai_score": 0.1, "used_for_decision": True}],
        "device": "cpu",
        "device_name": "CPU",
    }


@pytest.fixture(autouse=True)
def stub_ai_models(request, monkeypatch):
    if request.node.get_closest_marker("real_models"):
        return
    # Detectra (small ONNX model, its own tests use a fake session) is left alone; the large PyTorch models are stubbed.
    from app.services import smaug_image_detector, univfd_image_detector

    for cls, name in (
        (smaug_image_detector.SmaugImageDetector, "Smaug"),
        (univfd_image_detector.UnivFDImageDetector, "UnivFD"),
    ):
        monkeypatch.setattr(cls, "analyse", lambda self, image, _n=name: _stub_result(_n))
        if hasattr(cls, "load"):
            monkeypatch.setattr(cls, "load", lambda self: None)


@pytest.fixture(autouse=True)
def reset_analysis_rate_limits():
    """Per-IP analysis limits are process-wide counters; each test starts from zero."""
    from app.api import analysis_limits

    analysis_limits.reset()
    yield
    analysis_limits.reset()
