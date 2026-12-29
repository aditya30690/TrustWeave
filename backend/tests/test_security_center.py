"""
Security Center, 2FA additions, passkey management, CSRF origin check and cookie/session guarantees.
Every test uses fake database sessions; nothing touches the real database.
"""
import asyncio
import json
import re
import types
import uuid
from datetime import datetime, timedelta, timezone

import pyotp
import pytest
from fastapi import HTTPException, Response
from fastapi.testclient import TestClient

from app.api import auth as auth_api
from app.api import security_center
from app.core import security as core_security
from app.core.database import get_session
from app.main import app
from app.models.session import AuthSession
from app.models.two_factor_auth import TwoFactorAuth
from app.services import security_events as sec

ORIGIN = "http://localhost:5173"
USER_ID = uuid.UUID("aaaaaaaa-0000-0000-0000-000000000001")


def make_user(**extra):
    base = dict(id=USER_ID, name="Test User", email="test.user@example.com", password_hash="hash",
                is_email_verified=True, is_active=True, created_at=datetime(2026, 11, 1, tzinfo=timezone.utc))
    base.update(extra)
    return types.SimpleNamespace(**base)


class _Result:
    def __init__(self, rows=(), rowcount=0, scalar=None):
        self._rows = list(rows)
        self.rowcount = rowcount
        self._scalar = scalar

    def all(self):
        return self._rows

    def first(self):
        return self._rows[0] if self._rows else None

    def scalar(self):
        return self._scalar

    def scalars(self):
        return types.SimpleNamespace(all=lambda: list(self._rows))


class _Nested:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False


class ScriptedSession:
    """Fake AsyncSession: scalar() answers from a queue, execute() records statements and answers from a handler."""

    def __init__(self, scalars=(), on_execute=None):
        self.scalar_queue = list(scalars)
        self.on_execute = on_execute or (lambda sql, params: _Result())
        self.executed = []
        self.committed = 0
        self.deleted = []
        self.added = []

    async def scalar(self, statement, *a, **k):
        self.executed.append((str(statement), None))
        return self.scalar_queue.pop(0) if self.scalar_queue else None

    async def execute(self, statement, params=None):
        sql = str(statement)
        self.executed.append((sql, params))
        return self.on_execute(sql, params or {})

    def begin_nested(self):
        return _Nested()

    async def commit(self):
        self.committed += 1

    async def rollback(self):
        pass

    async def delete(self, obj):
        self.deleted.append(obj)

    def add(self, obj):
        self.added.append(obj)


@pytest.fixture
def client_with(monkeypatch):
    """Returns a function that installs a fake user and session and gives a TestClient."""
    installed = []

    def install(session, user=None, cookie="session-token"):
        app.dependency_overrides[get_session] = lambda: session
        if user is not None:
            app.dependency_overrides[auth_api.current_user] = lambda: user
        installed.append(True)
        client = TestClient(app)
        if cookie:
            client.cookies.set("trustweave_session", cookie)
        return client

    yield install
    app.dependency_overrides.clear()
    security_center.reauth_limiter._attempts.clear() if hasattr(security_center.reauth_limiter, "_attempts") else None


# ------------------------------------------------------------------------------------------- CSRF origin check
def test_state_changing_request_from_a_foreign_origin_is_refused():
    response = TestClient(app).post("/api/auth/logout", headers={"Origin": "https://evil.example"})
    assert response.status_code == 403
    assert response.json()["detail"] == "Request origin not allowed."


def test_null_origin_is_refused():
    assert TestClient(app).post("/api/auth/logout", headers={"Origin": "null"}).status_code == 403


def test_own_origin_and_requests_without_origin_are_allowed(client_with):
    client = client_with(ScriptedSession(), cookie=None)
    assert client.post("/api/auth/logout", headers={"Origin": ORIGIN}).status_code == 204
    assert client.post("/api/auth/logout").status_code == 204


def test_safe_methods_are_never_blocked_by_origin():
    assert TestClient(app).get("/health", headers={"Origin": "https://evil.example"}).status_code == 200


# ------------------------------------------------------------------------------------------- cookie flags
def _cookie_header(monkeypatch, **settings):
    real = auth_api.get_settings()
    fake = real.model_copy(update=settings)
    monkeypatch.setattr(auth_api, "get_settings", lambda: fake)
    response = Response()
    auth_api.set_session_cookie(response, "tok")
    return response.headers["set-cookie"].lower()


def test_session_cookie_is_httponly_lax_and_lasts_seven_days(monkeypatch):
    header = _cookie_header(monkeypatch, app_env="development", session_cookie_secure=False)
    assert "httponly" in header and "samesite=lax" in header and "path=/" in header
    assert "max-age=604800" in header  # 7 days
    assert "secure" not in header.replace("samesite", "")  # plain http://localhost keeps working


def test_session_cookie_is_secure_in_production(monkeypatch):
    header = _cookie_header(monkeypatch, app_env="production", session_cookie_secure=False)
    assert "; secure" in header


def test_logout_clears_the_cookie_and_revokes_the_server_session(client_with):
    stored = AuthSession(id=uuid.uuid4(), user_id=USER_ID, token_hash="h", expires_at=datetime.now(timezone.utc) + timedelta(days=1))
    session = ScriptedSession(scalars=[stored])
    client = client_with(session)
    response = client.post("/api/auth/logout")
    assert response.status_code == 204
    assert stored.revoked_at is not None  # a copied cookie no longer works
    assert 'trustweave_session=""' in response.headers["set-cookie"] or "max-age=0" in response.headers["set-cookie"].lower()


def test_session_lookup_enforces_expiry_and_revocation_on_the_server():
    """current_user only accepts sessions that are not revoked and not expired (checked in the query)."""
    session = ScriptedSession(scalars=[None])
    request = types.SimpleNamespace(cookies={"trustweave_session": "token"})
    with pytest.raises(HTTPException) as caught:
        asyncio.run(auth_api.current_user(request, session))
    assert caught.value.status_code == 401
    sql = session.executed[0][0]
    assert "auth_sessions.revoked_at IS NULL" in sql and "auth_sessions.expires_at >" in sql


# ------------------------------------------------------------------------------------------- endpoints need login
@pytest.mark.parametrize("method,path", [
    ("get", "/api/auth/security/status"), ("get", "/api/auth/security/sessions"), ("get", "/api/auth/security/events"),
    ("post", "/api/auth/security/export"), ("post", "/api/auth/security/delete-account"),
    ("post", "/api/auth/security/sessions/revoke-others"), ("get", "/api/auth/passkeys"),
    ("post", "/api/auth/2fa/disable"), ("post", "/api/auth/2fa/recovery-codes"),
])
def test_security_endpoints_require_a_session(method, path):
    client = TestClient(app)
    body = {"password": "x", "code": "123456", "confirm": "DELETE"}
    if path.endswith("/disable") or path.endswith("/recovery-codes"):
        body = {"password": "x", "code": "123456"}
    if path.endswith("/export"):
        body = {"password": "x"}
    response = client.get(path) if method == "get" else client.post(path, json=body)
    assert response.status_code == 401


# ------------------------------------------------------------------------------------------- re-authentication
def _run(coro):
    return asyncio.run(coro)


def test_reauthentication_rejects_a_wrong_password(monkeypatch):
    async def wrong(*_):
        return False

    monkeypatch.setattr(sec, "verify_password", wrong)
    with pytest.raises(HTTPException) as caught:
        _run(sec.require_reauthentication(ScriptedSession(), make_user(), "bad", None))
    assert caught.value.status_code == 403


def test_reauthentication_with_2fa_needs_a_fresh_code_and_blocks_replay(monkeypatch):
    async def right(*_):
        return True

    secret = pyotp.random_base32()
    record = TwoFactorAuth(user_id=USER_ID, secret_encrypted="enc", is_enabled=True, last_totp_step=None)
    monkeypatch.setattr(sec, "verify_password", right)
    monkeypatch.setattr(sec, "decrypt_totp_secret", lambda _: secret)
    code = pyotp.TOTP(secret).now()

    with pytest.raises(HTTPException):  # code missing
        _run(sec.require_reauthentication(ScriptedSession(scalars=[record]), make_user(), "pw", None))
    _run(sec.require_reauthentication(ScriptedSession(scalars=[record]), make_user(), "pw", code))
    assert record.last_totp_step is not None
    with pytest.raises(HTTPException) as replay:  # the same code twice
        _run(sec.require_reauthentication(ScriptedSession(scalars=[record]), make_user(), "pw", code))
    assert replay.value.status_code == 403


def test_recovery_code_works_once(monkeypatch):
    async def right(*_):
        return True

    monkeypatch.setattr(sec, "verify_password", right)
    record = TwoFactorAuth(user_id=USER_ID, secret_encrypted="enc", is_enabled=True)
    used = {"count": 0}

    def on_execute(sql, params):
        if "UPDATE public.totp_recovery_codes" in sql:
            used["count"] += 1
            return _Result(rows=[("id",)] if used["count"] == 1 else [])
        return _Result()

    code = sec.new_recovery_codes()[0]
    _run(sec.require_reauthentication(ScriptedSession(scalars=[record], on_execute=on_execute), make_user(), "pw", code))
    with pytest.raises(HTTPException):
        _run(sec.require_reauthentication(ScriptedSession(scalars=[record], on_execute=on_execute), make_user(), "pw", code))


def test_recovery_codes_are_random_single_format_and_compared_by_hash():
    codes = sec.new_recovery_codes()
    assert len(codes) == 10 and len(set(codes)) == 10
    assert all(re.fullmatch(r"[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}", c) for c in codes)
    # typed with capitals and without dashes, it still matches; only the hash is ever stored
    assert sec.hash_recovery_code(codes[0].upper().replace("-", "")) == sec.hash_recovery_code(codes[0])
    assert len(sec.hash_recovery_code(codes[0])) == 64 and codes[0] not in sec.hash_recovery_code(codes[0])


def test_reauthentication_is_rate_limited(client_with, monkeypatch):
    async def wrong(*_):
        return False

    monkeypatch.setattr(sec, "verify_password", wrong)
    security_center.reauth_limiter.__init__(window_seconds=900, max_per_account=5, max_per_ip=20, account_includes_ip=False)
    client = client_with(ScriptedSession(), user=make_user())
    statuses = [client.post("/api/auth/security/export", json={"password": "x"}).status_code for _ in range(6)]
    assert statuses[:5] == [403] * 5 and statuses[5] == 429


# ------------------------------------------------------------------------------------------- sessions
def test_session_list_marks_the_current_session_and_shows_no_tokens(client_with):
    now = datetime.now(timezone.utc)
    current = AuthSession(id=uuid.uuid4(), user_id=USER_ID, token_hash=core_security_hash("session-token"),
                          created_at=now, expires_at=now + timedelta(days=7))
    other = AuthSession(id=uuid.uuid4(), user_id=USER_ID, token_hash="other", created_at=now, expires_at=now + timedelta(days=7))

    def on_execute(sql, params):
        if "FROM public.auth_sessions WHERE user_id" in sql:
            return _Result(rows=[(current.id, "Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537", now)])
        return _Result(rows=[current, other])

    client = client_with(ScriptedSession(on_execute=on_execute), user=make_user())
    body = client.get("/api/auth/security/sessions").json()
    assert [s["current"] for s in body["sessions"]] == [True, False]
    assert body["sessions"][0]["device"] == "Chrome on Windows"
    assert "token" not in json.dumps(body)


def core_security_hash(token):
    from app.core.session import hash_session_token

    return hash_session_token(token)


def test_another_users_session_cannot_be_revoked(client_with):
    session = ScriptedSession(scalars=[None])  # the query is scoped to the signed-in user, so nothing is found
    client = client_with(session, user=make_user())
    response = client.post(f"/api/auth/security/sessions/{uuid.uuid4()}/revoke")
    assert response.status_code == 404
    assert "auth_sessions.user_id" in session.executed[0][0]


def test_revoking_the_current_session_signs_out(client_with):
    stored = AuthSession(id=uuid.uuid4(), user_id=USER_ID, token_hash=core_security_hash("session-token"))
    client = client_with(ScriptedSession(scalars=[stored]), user=make_user())
    response = client.post(f"/api/auth/security/sessions/{stored.id}/revoke")
    assert response.status_code == 200 and response.json()["signed_out"] is True
    assert stored.revoked_at is not None


def test_revoke_others_keeps_the_current_session(client_with):
    session = ScriptedSession(on_execute=lambda sql, p: _Result(rowcount=2))
    client = client_with(session, user=make_user())
    assert client.post("/api/auth/security/sessions/revoke-others").json()["revoked"] == 2
    update_sql = next(sql for sql, _ in session.executed if sql.startswith("UPDATE auth_sessions"))
    assert "auth_sessions.user_id" in update_sql and "auth_sessions.token_hash !=" in update_sql


# ------------------------------------------------------------------------------------------- export and deletion
def test_export_contains_the_account_and_no_secrets(client_with, monkeypatch):
    async def ok(*_):
        return None

    monkeypatch.setattr(sec, "require_reauthentication", ok)

    def on_execute(sql, params):
        if "FROM public.verification_records" in sql:
            row = types.SimpleNamespace(_mapping={"id": uuid.uuid4(), "filename": "a.pdf", "sha256": "a" * 64})
            return _Result(rows=[row])
        return _Result()

    client = client_with(ScriptedSession(on_execute=on_execute), user=make_user())
    response = client.post("/api/auth/security/export", json={"password": "pw"})
    assert response.status_code == 200
    assert "attachment" in response.headers["content-disposition"]
    assert response.headers["cache-control"] == "no-store"
    text = response.text
    data = json.loads(text)
    assert data["account"]["email"] == "test.user@example.com"
    assert data["verification_records"][0]["filename"] == "a.pdf"
    for secret_word in ("password_hash", "token_hash", "secret_encrypted", "code_hash"):
        assert secret_word not in text


def test_delete_needs_the_word_delete(client_with):
    client = client_with(ScriptedSession(), user=make_user())
    assert client.post("/api/auth/security/delete-account", json={"password": "pw", "confirm": "yes"}).status_code == 400


def test_delete_removes_owned_records_then_the_user_and_signs_out(client_with, monkeypatch):
    async def ok(*_):
        return None

    monkeypatch.setattr(sec, "require_reauthentication", ok)
    session = ScriptedSession()
    client = client_with(session, user=make_user())
    response = client.post("/api/auth/security/delete-account", json={"password": "pw", "confirm": "DELETE"})
    assert response.status_code == 200 and response.json() == {"deleted": True}
    deletes = [sql for sql, _ in session.executed if sql.strip().startswith("DELETE FROM public.")]
    assert [d.split()[2] for d in deletes] == [
        "public.verification_comparisons", "public.verification_records", "public.users"]
    assert all(p == {"u": str(USER_ID)} for sql, p in session.executed if sql.strip().startswith("DELETE FROM public."))
    assert session.committed == 1
    assert "max-age=0" in response.headers["set-cookie"].lower() or 'trustweave_session=""' in response.headers["set-cookie"]


def test_failed_reauthentication_deletes_nothing(client_with, monkeypatch):
    async def wrong(*_):
        return False

    monkeypatch.setattr(sec, "verify_password", wrong)
    security_center.reauth_limiter.__init__(window_seconds=900, max_per_account=5, max_per_ip=20, account_includes_ip=False)
    session = ScriptedSession()
    client = client_with(session, user=make_user())
    response = client.post("/api/auth/security/delete-account", json={"password": "bad", "confirm": "DELETE"})
    assert response.status_code == 403
    assert not any("DELETE FROM" in sql for sql, _ in session.executed) and session.committed == 0


# ------------------------------------------------------------------------------------------- 2FA and passkeys
def test_disabling_2fa_needs_reauthentication(client_with, monkeypatch):
    async def refuse(*_):
        raise HTTPException(403, detail="That authenticator code is not valid.")

    monkeypatch.setattr(sec, "require_reauthentication", refuse)
    record = TwoFactorAuth(user_id=USER_ID, secret_encrypted="enc", is_enabled=True)
    session = ScriptedSession(scalars=[record])
    client = client_with(session, user=make_user())
    response = client.post("/api/auth/2fa/disable", json={"password": "pw", "code": "123456"})
    assert response.status_code == 403 and session.deleted == []


def test_disabling_2fa_removes_it_and_its_recovery_codes(client_with, monkeypatch):
    async def ok(*_):
        return None

    monkeypatch.setattr(sec, "require_reauthentication", ok)
    record = TwoFactorAuth(user_id=USER_ID, secret_encrypted="enc", is_enabled=True)
    session = ScriptedSession(scalars=[record])
    client = client_with(session, user=make_user())
    response = client.post("/api/auth/2fa/disable", json={"password": "pw", "code": "123456"})
    assert response.status_code == 200 and response.json()["enabled"] is False
    assert session.deleted == [record]
    assert any("DELETE FROM public.totp_recovery_codes" in sql for sql, _ in session.executed)


def test_recovery_login_refuses_an_unknown_code_and_counts_the_failure(client_with):
    from app.models.login_challenge import LoginChallenge

    challenge = LoginChallenge(user_id=USER_ID, token_hash="x", failed_attempts=0,
                               expires_at=datetime.now(timezone.utc) + timedelta(minutes=5))
    record = TwoFactorAuth(user_id=USER_ID, secret_encrypted="enc", is_enabled=True)
    session = ScriptedSession(scalars=[challenge, make_user(), record], on_execute=lambda sql, p: _Result(rows=[]))
    client = client_with(session, cookie=None)
    response = client.post("/api/auth/2fa/login-recovery",
                           json={"challenge_token": "c" * 32, "recovery_code": "aaaa-bbbb-cccc"})
    assert response.status_code == 401 and challenge.failed_attempts == 1
    assert "set-cookie" not in response.headers


def test_passkey_of_another_user_cannot_be_removed(client_with):
    session = ScriptedSession(scalars=[None])
    client = client_with(session, user=make_user())
    assert client.delete(f"/api/auth/passkeys/{uuid.uuid4()}").status_code == 404
    assert "passkey_credentials.user_id" in session.executed[0][0]


# ------------------------------------------------------------------------------------------- audit log helpers
def test_audit_event_failure_never_breaks_the_request():
    class Broken(ScriptedSession):
        async def execute(self, statement, params=None):
            raise RuntimeError('relation "security_events" does not exist')

    assert _run(sec.record_event(Broken(), USER_ID, "login_success")) is False


def test_audit_events_store_no_secrets():
    session = ScriptedSession()
    _run(sec.record_event(session, USER_ID, "password_changed", None, {"count": 1}))
    sql, params = session.executed[-1]
    assert set(params) == {"user_id", "event_type", "user_agent", "details"}


@pytest.mark.parametrize("ua,label", [
    ("Mozilla/5.0 (Windows NT 10.0; Win64) AppleWebKit Chrome/120.0 Safari/537.36", "Chrome on Windows"),
    ("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit Version/17.0 Mobile Safari/604.1", "Safari on iOS"),
    ("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537 Edg/120", "Edge on Windows"),
    ("Mozilla/5.0 (Android 14) Firefox/121.0", "Firefox on Android"),
    (None, "Unknown device"),
])
def test_device_labels(ua, label):
    assert sec.device_label(ua) == label


def test_status_reports_real_settings_without_secrets(client_with):
    def on_execute(sql, params):
        return _Result(rows=[])

    client = client_with(ScriptedSession(scalars=[None], on_execute=on_execute), user=make_user())
    body = client.get("/api/auth/security/status").json()
    assert body["account"]["two_factor_enabled"] is False
    assert body["cookie"]["http_only"] is True and body["cookie"]["lifetime_days"] == 7
    states = {p["key"]: p["state"] for p in body["protections"]}
    assert states["two_factor"] == "disabled" and states["rate_limiting"] == "implemented"
    assert states["secure_cookie"] in ("enabled", "requires_https")
    assert "hash" not in json.dumps(body["account"])


# ------------------------------------------------------------------------------------------- faster sign-in writes
def test_login_note_is_one_statement_in_one_savepoint_and_skips_the_next_touch():
    session = ScriptedSession()
    sid = uuid.uuid4()
    request = types.SimpleNamespace(headers={"user-agent": "Browser/1"})
    assert _run(sec.note_login(session, sid, USER_ID, "login_passkey", request)) is True
    [(sql, params)] = session.executed
    assert "UPDATE public.auth_sessions" in sql and "INSERT INTO public.security_events" in sql
    assert params["event_type"] == "login_passkey" and params["ua"] == "Browser/1" and params["details"] == "{}"
    _run(sec.touch_session(session, sid))  # 'last active' was just written: no second write
    assert len(session.executed) == 1 and session.committed == 0


def test_login_note_falls_back_to_the_separate_writes():
    calls = []

    def on_execute(sql, params):
        calls.append(sql)
        if "WITH noted" in sql:
            raise RuntimeError("combined statement unsupported")
        return _Result()

    session = ScriptedSession(on_execute=on_execute)
    assert _run(sec.note_login(session, uuid.uuid4(), USER_ID, "login_success", None)) is True
    assert len(calls) == 3 and "UPDATE public.auth_sessions" in calls[1] and "INSERT INTO public.security_events" in calls[2]
