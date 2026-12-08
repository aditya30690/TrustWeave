"""Login rate limiting (app/api/auth.py).

No real database is used: the session is a small fake, password checking is replaced by a fast fake (one test uses the
real Argon2 check), and the limiter's clock and the client address are controlled by the tests.
"""

import os

os.environ.setdefault("SUPABASE_DB_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import uuid
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from app.api import auth
from app.models.two_factor_auth import TwoFactorAuth
from app.core.config import get_settings
from app.core.database import get_session
from app.main import app

EMAIL = "alice@example.com"
PASSWORD = "correct horse battery"
WINDOW = auth.LOGIN_WINDOW_SECONDS
PER_ACCOUNT = auth.LOGIN_MAX_PER_ACCOUNT_AND_IP
PER_IP = auth.LOGIN_MAX_PER_IP


def make_user(active=True, verified=True):
    return SimpleNamespace(
        id=uuid.uuid4(), name="Alice", email=EMAIL, password_hash="stored-hash", is_active=active,
        is_email_verified=verified, created_at=datetime.now(timezone.utc),
    )


class FakeSession:
    def __init__(self, user):
        self.user = user
        self.added = []
        self.commits = 0

    async def scalar(self, statement):
        entity = statement.column_descriptions[0].get("entity")

        if entity is TwoFactorAuth:
            return None

        return self.user

    async def execute(self, statement, params=None):
        return None

    async def flush(self):
        pass

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1

    async def refresh(self, obj):
        obj.id = uuid.uuid4()
        obj.created_at = datetime.now(timezone.utc)

    async def rollback(self):
        pass


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def env(monkeypatch):
    """A client whose password check, clock and client address the test controls."""
    user = make_user()
    session = FakeSession(user)
    clock = Clock()
    calls = []

    async def fake_verify(password_hash, password):
        calls.append(password)
        return password == PASSWORD and password_hash == "stored-hash"

    monkeypatch.setattr(auth, "verify_password", fake_verify)
    monkeypatch.setattr(auth, "_client_ip", lambda request: request.headers.get("x-test-ip", "10.0.0.1"))
    monkeypatch.setattr(auth.login_limiter, "_clock", clock)
    auth.login_limiter.reset()
    auth.email_limiter.reset()
    auth.register_limiter.reset()
    app.dependency_overrides[get_session] = lambda: session
    client = TestClient(app, raise_server_exceptions=False)  # no `with`: the startup database check is not run
    yield SimpleNamespace(client=client, session=session, user=user, clock=clock, calls=calls)
    app.dependency_overrides.clear()
    auth.login_limiter.reset()
    auth.email_limiter.reset()
    auth.register_limiter.reset()


def login(env, password="wrong", email=EMAIL, ip=None):
    headers = {"x-test-ip": ip} if ip else {}
    return env.client.post("/api/auth/login", json={"email": email, "password": password}, headers=headers)


def fail_times(env, count, **kwargs):
    for _ in range(count):
        assert login(env, **kwargs).status_code == 401


# ---------------------------------------------------------------- blocking

def test_blocks_after_repeated_failures_with_retry_after(env):
    fail_times(env, PER_ACCOUNT)
    env.clock.now += 100
    blocked = login(env)
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == auth.TOO_MANY_ATTEMPTS
    assert blocked.headers["retry-after"] == str(WINDOW - 100)


def test_blocked_attempts_skip_the_password_check_and_database(env):
    fail_times(env, PER_ACCOUNT)
    checks_before = len(env.calls)
    for _ in range(3):
        assert login(env).status_code == 429
    assert len(env.calls) == checks_before
    assert env.session.commits == 0


def test_correct_password_is_also_refused_while_blocked(env):
    fail_times(env, PER_ACCOUNT)
    assert login(env, password=PASSWORD).status_code == 429
    assert env.session.commits == 0 and env.session.added == []


def test_unknown_email_is_limited_like_a_real_one(env):
    env.session.user = None
    fail_times(env, PER_ACCOUNT, email="nobody@example.com")
    unknown = login(env, email="nobody@example.com")
    assert unknown.status_code == 429
    env.session.user = env.user
    fail_times(env, PER_ACCOUNT, email="other@example.com", ip="10.0.0.9")
    known = login(env, email="other@example.com", ip="10.0.0.9")
    assert (known.status_code, known.json(), known.headers["retry-after"]) == (
        unknown.status_code, unknown.json(), unknown.headers["retry-after"]
    )


def test_inactive_account_failures_count(env):
    env.user.is_active = False
    fail_times(env, PER_ACCOUNT, password=PASSWORD)
    assert login(env, password=PASSWORD).status_code == 429


# ---------------------------------------------------------------- scope of the limits

def test_other_email_from_same_ip_is_not_blocked_by_account_limit(env):
    fail_times(env, PER_ACCOUNT)
    assert login(env).status_code == 429
    assert login(env, email="bob@example.com").status_code == 401


def test_same_email_from_other_ip_is_not_blocked(env):
    fail_times(env, PER_ACCOUNT)
    assert login(env).status_code == 429
    # Someone else guessing this email from another address cannot be locked out by the first address.
    assert login(env, password=PASSWORD, ip="10.0.0.2").status_code == 200


def test_per_ip_limit_stops_trying_many_emails(env):
    for n in range(PER_IP):
        assert login(env, email=f"user{n}@example.com").status_code == 401
    assert login(env, email="fresh@example.com").status_code == 429
    assert login(env, email="fresh@example.com", ip="10.0.0.2").status_code == 401  # other address unaffected


# ---------------------------------------------------------------- recovery

def test_success_resets_the_account_counter(env):
    fail_times(env, PER_ACCOUNT - 1)
    assert login(env, password=PASSWORD).status_code == 200
    fail_times(env, PER_ACCOUNT)  # a fresh allowance after the successful login
    assert login(env).status_code == 429


def test_block_lifts_after_the_window(env):
    fail_times(env, PER_ACCOUNT)
    assert login(env).status_code == 429
    env.clock.now += WINDOW - 1
    assert login(env, password=PASSWORD).status_code == 429
    env.clock.now += 2
    assert login(env, password=PASSWORD).status_code == 200


def test_being_blocked_does_not_extend_the_block(env):
    fail_times(env, PER_ACCOUNT)
    for _ in range(10):
        env.clock.now += 60
        assert login(env).status_code == 429
    env.clock.now = 1000.0 + WINDOW + 1  # measured from the first failures, not from the blocked requests
    assert login(env, password=PASSWORD).status_code == 200


def test_retry_after_counts_down(env):
    fail_times(env, PER_ACCOUNT)
    env.clock.now += 10
    first = int(login(env).headers["retry-after"])
    env.clock.now += 30
    second = int(login(env).headers["retry-after"])
    assert first - second == 30 and 1 <= second <= WINDOW


# ---------------------------------------------------------------- existing behaviour is unchanged

def test_successful_login_still_creates_session_and_cookie(env):
    response = login(env, password=PASSWORD)
    assert response.status_code == 200
    assert response.json()["user"]["email"] == EMAIL
    cookie = response.headers["set-cookie"]
    assert get_settings().session_cookie_name in cookie and "HttpOnly" in cookie
    assert env.session.commits == 1
    assert len(env.session.added) == 1 and env.session.added[0].user_id == env.user.id


def test_wrong_password_is_still_401_with_same_message(env):
    response = login(env)
    assert response.status_code == 401 and response.json()["detail"] == auth.BAD_CREDENTIALS
    assert "set-cookie" not in response.headers


def test_logout_still_works(env):
    response = env.client.post("/api/auth/logout")
    assert response.status_code == 204


def test_register_is_rate_limited_per_email(env, monkeypatch):
    sent = []
    monkeypatch.setattr(auth, "send_email", lambda to, subject, body: sent.append(to))
    env.session.user = None

    for _ in range(auth.REGISTER_MAX_PER_EMAIL):
        response = env.client.post(
            "/api/auth/register",
            json={
                "name": "Bob",
                "email": "bob@example.com",
                "password": "a-long-password-1",
            },
        )
        assert response.status_code == 201

    blocked = env.client.post(
        "/api/auth/register",
        json={
            "name": "Bob",
            "email": "bob@example.com",
            "password": "a-long-password-1",
        },
    )

    assert blocked.status_code == 429
    assert "retry-after" in blocked.headers
    assert len(sent) == auth.REGISTER_MAX_PER_EMAIL


def test_register_is_rate_limited_per_ip(env, monkeypatch):
    sent = []
    monkeypatch.setattr(auth, "send_email", lambda to, subject, body: sent.append(to))
    env.session.user = None

    for n in range(auth.REGISTER_MAX_PER_IP):
        response = env.client.post(
            "/api/auth/register",
            json={
                "name": "Bob",
                "email": f"bob{n}@example.com",
                "password": "a-long-password-1",
            },
        )
        assert response.status_code == 201

    blocked = env.client.post(
        "/api/auth/register",
        json={
            "name": "Bob",
            "email": "fresh@example.com",
            "password": "a-long-password-1",
        },
    )

    assert blocked.status_code == 429
    assert len(sent) == auth.REGISTER_MAX_PER_IP


def test_real_argon2_check_still_gates_login(env, monkeypatch):
    from app.core import security

    monkeypatch.undo()  # use the real verify_password for this test
    app.dependency_overrides[get_session] = lambda: env.session
    auth.login_limiter.reset()
    env.session.user.password_hash = security._hasher.hash(PASSWORD)
    monkeypatch.setattr(auth, "_client_ip", lambda request: "10.0.0.1")
    assert login(env, password="not-the-password").status_code == 401
    assert login(env, password=PASSWORD).status_code == 200


# ---------------------------------------------------------------- accounts whose email is not verified yet

def test_correct_password_on_an_unverified_account_is_403_every_time_and_never_locked(env):
    env.user.is_email_verified = False
    for _ in range(PER_ACCOUNT + 3):  # more tries than the failure limit allows
        response = login(env, password=PASSWORD)
        assert response.status_code == 403
        assert "verify your email" in response.json()["detail"]
        assert "set-cookie" not in response.headers
    assert env.session.commits == 0 and env.session.added == []  # no login session is created


def test_correct_password_on_an_unverified_account_does_not_use_up_the_failure_allowances(env):
    env.user.is_email_verified = False
    for _ in range(PER_IP + 5):  # more than either the per-account or the per-address limit
        assert login(env, password=PASSWORD).status_code == 403
    # The full allowance of real wrong guesses is still there, for this account and for this address.
    fail_times(env, PER_ACCOUNT)
    assert login(env).status_code == 429


def test_wrong_password_on_an_unverified_account_is_401_and_still_counts(env):
    env.user.is_email_verified = False
    fail_times(env, PER_ACCOUNT)  # 401, not 403: the answer does not reveal that the email is unverified
    assert login(env).status_code == 429


def test_verified_login_is_not_affected_by_the_email_limiter(env):
    for _ in range(auth.EMAIL_MAX_PER_ADDRESS):
        assert auth.email_limiter.start_attempt("10.0.0.1", EMAIL)[0] is not None
    assert auth.email_limiter.start_attempt("10.0.0.1", EMAIL)[0] is None  # forgot-password/resend are now blocked
    assert login(env, password=PASSWORD).status_code == 200  # login keeps its own, separate counters


# ---------------------------------------------------------------- memory

def test_tracked_keys_stay_bounded(env, monkeypatch):
    monkeypatch.setattr(auth, "LOGIN_MAX_TRACKED_KEYS", 10)
    for n in range(40):
        login(env, email=f"user{n}@example.com", ip=f"10.1.0.{n}")
    assert len(auth.login_limiter._attempts) <= 10


def test_expired_entries_are_dropped(env):
    fail_times(env, 2)
    assert ("account", "10.0.0.1", EMAIL) in auth.login_limiter._attempts
    env.clock.now += WINDOW + 1
    login(env, email="later@example.com")  # the next attempt after a full window sweeps out expired entries
    assert ("account", "10.0.0.1", EMAIL) not in auth.login_limiter._attempts
