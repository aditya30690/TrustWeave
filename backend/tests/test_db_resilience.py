"""
Database outage handling: classification of driver errors, 503 answers that the browser can read (CORS),
readiness reporting and the bounded startup retry. No test opens a real database connection.
"""
import asyncio
import socket

import asyncpg
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.dialects.postgresql import asyncpg as sa_asyncpg
from sqlalchemy.exc import IntegrityError, InternalError

from app.core import database
from app.main import app

ORIGIN = "http://localhost:5173"


def _paused_project_error() -> InternalError:
    """The exact shape SQLAlchemy raises when Supabase's pooler no longer knows the project (paused project)."""
    driver = asyncpg.exceptions.InternalServerError("(ENOTFOUND) tenant/user postgres.abcdefghijklmnopqrst not found")
    try:
        raise driver
    except asyncpg.exceptions.InternalServerError as inner:
        wrapped = sa_asyncpg.AsyncAdapt_asyncpg_dbapi.InternalServerError(str(inner))
        wrapped.__cause__ = inner
        return InternalError("SELECT 1", {}, wrapped)


class _FailingSession:
    """Session whose every database call fails like an unreachable database."""

    def __init__(self, error: Exception):
        self.error = error

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def __getattr__(self, name):
        async def fail(*args, **kwargs):
            raise self.error

        return fail

    def begin_nested(self):
        return self


@pytest.fixture
def failing_db(monkeypatch):
    error = _paused_project_error()
    monkeypatch.setattr(database, "async_session_factory", lambda: _FailingSession(error))
    yield error
    database._state.update(available=None, reason=None, message=None, checked_at=None)


# ---------------------------------------------------------------- classification

def test_paused_supabase_project_is_classified():
    assert database.classify_db_error(_paused_project_error()) == "project_not_found"


def test_constraint_violation_is_not_an_outage():
    error = IntegrityError("INSERT", {}, Exception("duplicate key value violates unique constraint"))
    assert database.classify_db_error(error) is None


def test_os_error_from_application_code_is_not_an_outage():
    # A file-system error raised by our own code must not be reported as "database unavailable".
    try:
        raise FileNotFoundError("missing temp file")
    except FileNotFoundError as error:
        assert database.classify_db_error(error) is None


def test_dns_failure_raised_inside_driver_is_classified(monkeypatch):
    monkeypatch.setattr(database, "_raised_by_db_driver", lambda error: True)
    assert database.classify_db_error(socket.gaierror(11001, "getaddrinfo failed")) == "dns"


def test_pool_timeout_is_classified():
    from sqlalchemy.exc import TimeoutError as PoolTimeout

    assert database.classify_db_error(PoolTimeout("QueuePool limit reached")) == "pool_timeout"


# ---------------------------------------------------------------- HTTP behaviour

def test_login_answers_503_with_cors_when_database_is_down(failing_db):
    client = TestClient(app)
    response = client.post(
        "/api/auth/login",
        json={"email": "someone@example.com", "password": "CorrectHorse12"},
        headers={"Origin": ORIGIN},
    )
    assert response.status_code == 503
    body = response.json()
    assert body["code"] == "database_unavailable"
    assert "temporarily unavailable" in body["detail"]
    assert response.headers.get("access-control-allow-origin") == ORIGIN
    assert response.headers.get("retry-after") == "30"
    # Nothing about the connection string, host or credentials leaks to the client.
    assert "supabase" not in response.text.lower() and "postgres" not in response.text.lower()


def test_register_answers_503_when_database_is_down(failing_db):
    client = TestClient(app)
    response = client.post(
        "/api/auth/register",
        json={"name": "Test User", "email": "new@example.com", "password": "CorrectHorse12"},
        headers={"Origin": ORIGIN},
    )
    assert response.status_code == 503
    assert response.json()["code"] == "database_unavailable"
    assert response.headers.get("access-control-allow-origin") == ORIGIN


def test_session_check_answers_503_not_401_when_database_is_down(failing_db):
    # A database outage must not look like "you are logged out".
    client = TestClient(app)
    client.cookies.set("trustweave_session", "some-session-token")
    response = client.get("/api/auth/me", headers={"Origin": ORIGIN})
    assert response.status_code == 503
    assert response.headers.get("access-control-allow-origin") == ORIGIN
    assert database.database_state()["reason"] == "project_not_found"


def test_missing_cookie_is_still_401_without_touching_the_database(failing_db):
    response = TestClient(app).get("/api/auth/me")
    assert response.status_code == 401


def test_readiness_reports_degraded_database(monkeypatch):
    async def down(timeout=8.0):
        database.mark_unavailable("project_not_found")
        return False, "project_not_found"

    monkeypatch.setattr(database, "probe_database", down)
    database._ready_cache.update(at=0.0, result=None)
    response = TestClient(app).get("/health/ready")
    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "degraded"
    assert body["database"]["available"] is False
    assert body["database"]["reason"] == "project_not_found"
    assert "paused" in body["database"]["message"]
    database._ready_cache.update(at=0.0, result=None)
    database._state.update(available=None, reason=None, message=None, checked_at=None)


def test_readiness_reports_ready(monkeypatch):
    async def up(timeout=8.0):
        database.mark_available()
        return True, None

    monkeypatch.setattr(database, "probe_database", up)
    database._ready_cache.update(at=0.0, result=None)
    response = TestClient(app).get("/health/ready")
    assert response.status_code == 200
    assert response.json()["status"] == "ready"
    database._ready_cache.update(at=0.0, result=None)


def test_liveness_does_not_need_the_database(failing_db):
    response = TestClient(app).get("/health")
    assert response.status_code == 200
    assert response.json()["status"] == "ok"


# ---------------------------------------------------------------- startup retry

def test_startup_retries_transient_failures_with_backoff(monkeypatch):
    calls, sleeps = [], []
    results = iter([(False, "network"), (False, "network"), (True, None)])

    async def probe(timeout=8.0):
        calls.append(1)
        return next(results)

    async def no_sleep(delay):
        sleeps.append(delay)

    monkeypatch.setattr(database, "probe_database", probe)
    monkeypatch.setattr(database.asyncio, "sleep", no_sleep)
    assert asyncio.run(database.wait_for_database(attempts=3, base_delay=1.0)) is True
    assert len(calls) == 3
    assert sleeps == [1.0, 2.0]


def test_startup_does_not_retry_a_paused_project_and_does_not_crash(monkeypatch):
    calls = []

    async def probe(timeout=8.0):
        calls.append(1)
        database.mark_unavailable("project_not_found")
        return False, "project_not_found"

    monkeypatch.setattr(database, "probe_database", probe)
    assert asyncio.run(database.wait_for_database(attempts=3)) is False
    assert len(calls) == 1
    database._state.update(available=None, reason=None, message=None, checked_at=None)


def test_startup_gives_up_after_bounded_attempts(monkeypatch):
    calls = []

    async def probe(timeout=8.0):
        calls.append(1)
        return False, "timeout"

    async def no_sleep(delay):
        return None

    monkeypatch.setattr(database, "probe_database", probe)
    monkeypatch.setattr(database.asyncio, "sleep", no_sleep)
    assert asyncio.run(database.wait_for_database(attempts=3)) is False
    assert len(calls) == 3


# ---------------------------------------------------------------- Weave AI page context for the new routes

def test_weave_ai_knows_the_new_tool_pages():
    from app.api.weave_ai import _page_note

    assert "Verification Hub" in _page_note("/verify")
    assert "AI Image Detection" in _page_note("/verify/ai-image")
    assert "Digital Signature" in _page_note("/verify/signature/123e4567-e89b-12d3-a456-426614174000")
    assert _page_note("/verify/unknown-tool") is None
    assert _page_note("/not-a-page") is None
