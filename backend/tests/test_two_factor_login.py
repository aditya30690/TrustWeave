"""Two-step login with an authenticator code (app/api/auth.py and app/api/two_factor.py).

POST /api/auth/login checks the password. For an account with two-factor authentication enabled it stores a
short-lived challenge and returns it instead of a session. POST /api/auth/2fa/login then checks the authenticator
code, and only after a correct code is the session created and the cookie set.

No real database is used. The session is a small in-memory fake that evaluates the real WHERE clauses of the queries
the endpoints run, so the tests exercise the real code paths. A fake cannot show how PostgreSQL row locks behave, so
the locking tests only check that the locks are requested, and in which order. The password check, the limiters'
clock and the client address are controlled by the tests, and the authenticator secret is encrypted with a key that
exists only inside these tests.
"""

import os

os.environ.setdefault("SUPABASE_DB_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import time
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pyotp
import pytest
from cryptography.fernet import Fernet, InvalidToken
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy.dialects import postgresql
from sqlalchemy.sql import operators
from sqlalchemy.sql.elements import BooleanClauseList, False_, Null, True_

from app.api import auth, two_factor
from app.core import security
from app.core.config import get_settings
from app.core.database import get_session
from app.core.session import hash_session_token
from app.main import app
from app.models.login_challenge import LoginChallenge
from app.models.session import AuthSession
from app.models.two_factor_auth import TwoFactorAuth
from app.models.user import User

EMAIL = "alice@example.com"
PASSWORD = "correct horse battery"
PER_USER = two_factor.TOTP_LOGIN_MAX_PER_USER
PER_IP = two_factor.TOTP_LOGIN_MAX_PER_IP
WINDOW = two_factor.TOTP_LOGIN_WINDOW_SECONDS
BAD_CHALLENGE = "Invalid or expired login challenge."
BAD_CODE = "Invalid or expired authenticator code."


# ---------------------------------------------------------------- a small in-memory database

def _matches(row, clause) -> bool:
    """Evaluates a WHERE clause (comparisons joined by and_ / or_) against one row."""
    if isinstance(clause, BooleanClauseList):
        results = [_matches(row, part) for part in clause.clauses]
        return any(results) if clause.operator is operators.or_ else all(results)
    actual = getattr(row, clause.left.key)
    right = clause.right
    if isinstance(right, Null):
        expected = None
    elif isinstance(right, True_):
        expected = True
    elif isinstance(right, False_):
        expected = False
    else:
        expected = right.value
    op = clause.operator
    if op is operators.eq:
        return actual == expected
    if op is operators.is_:
        return actual is expected
    if op is operators.is_not:
        return actual is not expected
    if op is operators.gt:
        return actual > expected
    if op is operators.lt:
        return actual < expected
    if op is operators.le:
        return actual <= expected
    raise AssertionError(f"the test database does not understand the operator {op}")


def _requests_row_lock(statement) -> bool:
    return "FOR UPDATE" in str(statement.compile(dialect=postgresql.dialect()))


class FakeDb:
    def __init__(self):
        self.rows = {User: [], TwoFactorAuth: [], LoginChallenge: [], AuthSession: []}
        self.log = []  # (action, model, row lock requested)
        self.commits = 0

    def _find(self, model, statement):
        criteria = statement.whereclause
        return [row for row in self.rows[model] if criteria is None or _matches(row, criteria)]

    async def scalar(self, statement):
        model = statement.column_descriptions[0]["entity"]
        self.log.append(("select", model, _requests_row_lock(statement)))
        found = self._find(model, statement)
        return found[0] if found else None

    async def execute(self, statement, params=None):
        if hasattr(statement, "column_descriptions"):  # a SELECT used only to take a row lock
            model = statement.column_descriptions[0]["entity"]
            self.log.append(("lock", model, _requests_row_lock(statement)))
            return SimpleNamespace()
        model = statement.entity_description["entity"]  # a DELETE
        self.log.append(("delete", model, False))
        doomed = self._find(model, statement)
        self.rows[model] = [row for row in self.rows[model] if row not in doomed]
        return SimpleNamespace()

    async def flush(self):
        pass

    def add(self, obj):
        model = type(obj)
        self.log.append(("add", model, False))
        obj.id = obj.id or uuid.uuid4()
        obj.created_at = datetime.now(timezone.utc)
        if model is LoginChallenge:
            obj.failed_attempts = obj.failed_attempts or 0
            obj.used_at = None
        self.rows[model].append(obj)

    async def commit(self):
        self.commits += 1
        self.log.append(("commit", None, False))

    async def rollback(self):
        self.log.append(("rollback", None, False))

    async def refresh(self, obj):
        pass


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


def make_user(email=EMAIL):
    return User(
        id=uuid.uuid4(), name="Alice", email=email, password_hash="stored-hash", is_active=True,
        is_email_verified=True, created_at=datetime.now(timezone.utc),
    )


def make_two_factor(user, secret):
    return TwoFactorAuth(
        id=uuid.uuid4(), user_id=user.id, secret_encrypted=security.encrypt_totp_secret(secret), is_enabled=True,
        last_totp_step=None,
    )


def make_challenge(user, token, minutes=5, used=False, failed=0):
    return LoginChallenge(
        id=uuid.uuid4(), user_id=user.id, token_hash=hash_session_token(token),
        created_at=datetime.now(timezone.utc),
        expires_at=datetime.now(timezone.utc) + timedelta(minutes=minutes),
        used_at=datetime.now(timezone.utc) if used else None, failed_attempts=failed,
    )


@pytest.fixture
def env(monkeypatch):
    """A client for an account with two-factor authentication enabled."""
    db = FakeDb()
    key = Fernet.generate_key().decode()
    monkeypatch.setattr(security, "get_settings", lambda: SimpleNamespace(totp_encryption_key=SecretStr(key)))
    secret = pyotp.random_base32()
    user = make_user()
    db.rows[User].append(user)
    record = make_two_factor(user, secret)
    db.rows[TwoFactorAuth].append(record)

    clock = Clock()
    decrypt_calls = []
    real_decrypt = two_factor.decrypt_totp_secret

    def counting_decrypt(encrypted):
        decrypt_calls.append(encrypted)
        return real_decrypt(encrypted)

    async def fake_verify(password_hash, password):
        return password == PASSWORD and password_hash == "stored-hash"

    client_ip = lambda request: request.headers.get("x-test-ip", "10.0.0.1")
    monkeypatch.setattr(auth, "verify_password", fake_verify)
    monkeypatch.setattr(auth, "_client_ip", client_ip)
    monkeypatch.setattr(two_factor, "_client_ip", client_ip)
    monkeypatch.setattr(two_factor, "decrypt_totp_secret", counting_decrypt)
    monkeypatch.setattr(auth.login_limiter, "_clock", clock)
    monkeypatch.setattr(two_factor.totp_login_limiter, "_clock", clock)
    auth.login_limiter.reset()
    two_factor.totp_login_limiter.reset()
    app.dependency_overrides[get_session] = lambda: db
    client = TestClient(app, raise_server_exceptions=False)  # no `with`: the startup database check is not run
    yield SimpleNamespace(
        client=client, db=db, user=user, record=record, secret=secret, clock=clock, decrypt_calls=decrypt_calls,
    )
    app.dependency_overrides.clear()
    auth.login_limiter.reset()
    two_factor.totp_login_limiter.reset()


# ---------------------------------------------------------------- helpers

def password_login(env, password=PASSWORD, email=EMAIL, ip=None):
    headers = {"x-test-ip": ip} if ip else {}
    return env.client.post("/api/auth/login", json={"email": email, "password": password}, headers=headers)


def totp_login(env, token, code, ip=None):
    headers = {"x-test-ip": ip} if ip else {}
    return env.client.post(
        "/api/auth/2fa/login", json={"challenge_token": token, "code": code}, headers=headers
    )


def start_challenge(env, **kwargs):
    response = password_login(env, **kwargs)
    assert response.status_code == 200 and response.json()["two_factor_required"] is True
    return response.json()["challenge_token"]


def code_for(secret, offset=0):
    step = int(time.time()) // 30 + offset
    return pyotp.TOTP(secret).at(step * 30)


def wrong_code(secret):
    valid = {code_for(secret, offset) for offset in (-2, -1, 0, 1, 2)}
    return next(f"{n:06d}" for n in range(1_000_000) if f"{n:06d}" not in valid)


def challenge_of(env, token):
    [row] = [r for r in env.db.rows[LoginChallenge] if r.token_hash == hash_session_token(token)]
    return row


def another_account(env, n):
    """A second account with its own secret and a live challenge, inserted directly."""
    user = make_user(email=f"user{n}@example.com")
    secret = pyotp.random_base32()
    token = f"challenge-token-for-account-{n:04d}-padding"
    env.db.rows[User].append(user)
    env.db.rows[TwoFactorAuth].append(make_two_factor(user, secret))
    env.db.rows[LoginChallenge].append(make_challenge(user, token))
    return SimpleNamespace(user=user, secret=secret, token=token)


# ---------------------------------------------------------------- normal login is unchanged

def test_account_without_two_factor_logs_in_as_before(env):
    env.db.rows[TwoFactorAuth].clear()
    response = password_login(env)
    assert response.status_code == 200
    assert response.json()["user"]["email"] == EMAIL and "two_factor_required" not in response.json()
    cookie = response.headers["set-cookie"]
    assert get_settings().session_cookie_name in cookie and "HttpOnly" in cookie
    assert len(env.db.rows[AuthSession]) == 1 and env.db.rows[LoginChallenge] == []
    assert not any(action == "lock" for action, _, _ in env.db.log)


def test_two_factor_that_was_never_confirmed_does_not_ask_for_a_code(env):
    env.record.is_enabled = False  # setup was started but not finished
    response = password_login(env)
    assert response.status_code == 200 and response.json()["user"]["email"] == EMAIL
    assert len(env.db.rows[AuthSession]) == 1 and env.db.rows[LoginChallenge] == []


def test_wrong_password_for_a_two_factor_account_creates_no_challenge(env):
    response = password_login(env, password="wrong")
    assert response.status_code == 401 and response.json()["detail"] == auth.BAD_CREDENTIALS
    assert env.db.rows[LoginChallenge] == [] and env.db.rows[AuthSession] == []


# ---------------------------------------------------------------- the password step

def test_password_step_returns_a_challenge_and_no_session(env):
    response = password_login(env)
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"two_factor_required", "challenge_token"} and body["two_factor_required"] is True
    assert "set-cookie" not in response.headers
    assert env.db.rows[AuthSession] == []
    [row] = env.db.rows[LoginChallenge]
    assert row.user_id == env.user.id and row.failed_attempts == 0 and row.used_at is None
    assert row.token_hash == hash_session_token(body["challenge_token"])
    assert row.token_hash != body["challenge_token"]  # only the hash is stored
    assert timedelta(minutes=4) < row.expires_at - datetime.now(timezone.utc) <= timedelta(minutes=5)


def test_challenge_token_is_not_a_session(env):
    token = start_challenge(env)
    me = env.client.get("/api/auth/me", headers={"cookie": f"{get_settings().session_cookie_name}={token}"})
    assert me.status_code == 401


def test_password_step_still_uses_the_password_limiter(env):
    for _ in range(auth.LOGIN_MAX_PER_ACCOUNT_AND_IP):
        assert password_login(env, password="wrong").status_code == 401
    blocked = password_login(env)  # even the right password
    assert blocked.status_code == 429 and blocked.json()["detail"] == auth.TOO_MANY_ATTEMPTS
    assert two_factor.totp_login_limiter._attempts == {}  # the code limiter was not involved


def test_password_step_gives_the_password_attempt_back(env):
    for _ in range(auth.LOGIN_MAX_PER_ACCOUNT_AND_IP * 2):
        start_challenge(env)  # a correct password is never held against the account
    assert password_login(env, password="wrong").status_code == 401


# ---------------------------------------------------------------- only the newest challenge works

def test_new_password_login_invalidates_the_older_challenge(env):
    first = start_challenge(env)
    second = start_challenge(env)
    assert len([r for r in env.db.rows[LoginChallenge] if r.user_id == env.user.id]) == 1
    old = totp_login(env, first, code_for(env.secret))
    assert old.status_code == 401 and old.json()["detail"] == BAD_CHALLENGE
    assert env.db.rows[AuthSession] == []
    assert totp_login(env, second, code_for(env.secret)).status_code == 200


def test_stale_challenges_are_removed_but_other_users_are_not(env):
    env.db.rows[LoginChallenge].append(make_challenge(env.user, "expired-token-padding-padding", minutes=-10))
    env.db.rows[LoginChallenge].append(make_challenge(env.user, "used-token-padding-padding-xx", used=True))
    env.db.rows[LoginChallenge].append(make_challenge(env.user, "unused-token-padding-padding", minutes=4))
    other = another_account(env, 1)
    start_challenge(env)
    mine = [r for r in env.db.rows[LoginChallenge] if r.user_id == env.user.id]
    assert len(mine) == 1
    assert [r for r in env.db.rows[LoginChallenge] if r.user_id == other.user.id]


def test_user_row_is_locked_before_challenges_are_replaced(env):
    start_challenge(env)
    actions = [(action, model, locked) for action, model, locked in env.db.log]
    lock = actions.index(("lock", User, True))
    delete = actions.index(("delete", LoginChallenge, False))
    add = actions.index(("add", LoginChallenge, False))
    commit = len(actions) - 1 - actions[::-1].index(("commit", None, False))
    assert lock < delete < add < commit


# ---------------------------------------------------------------- the code step

def test_correct_code_creates_the_session_and_sets_the_cookie(env):
    token = start_challenge(env)
    response = totp_login(env, token, code_for(env.secret))
    assert response.status_code == 200
    assert response.json()["user"]["email"] == EMAIL
    cookie = response.headers["set-cookie"]
    name = get_settings().session_cookie_name
    assert name in cookie and "HttpOnly" in cookie and "samesite=lax" in cookie.lower()
    [session_row] = env.db.rows[AuthSession]
    assert session_row.user_id == env.user.id
    assert session_row.token_hash == hash_session_token(response.cookies[name])
    assert challenge_of(env, token).used_at is not None
    assert env.record.last_totp_step is not None


def test_wrong_code_is_refused_and_counted_on_the_challenge(env):
    token = start_challenge(env)
    response = totp_login(env, token, wrong_code(env.secret))
    assert response.status_code == 401 and response.json()["detail"] == BAD_CODE
    assert "set-cookie" not in response.headers and env.db.rows[AuthSession] == []
    assert challenge_of(env, token).failed_attempts == 1
    assert totp_login(env, token, code_for(env.secret)).status_code == 200  # still usable


def test_five_wrong_codes_burn_the_challenge(env):
    token = start_challenge(env)
    for _ in range(5):
        assert totp_login(env, token, wrong_code(env.secret)).status_code == 401
    row = challenge_of(env, token)
    assert row.failed_attempts == 5 and row.used_at is not None
    response = totp_login(env, token, code_for(env.secret))  # even the right code is too late
    assert response.status_code == 401 and response.json()["detail"] == BAD_CHALLENGE
    assert env.db.rows[AuthSession] == []


def test_expired_challenge_is_refused(env):
    token = start_challenge(env)
    challenge_of(env, token).expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    response = totp_login(env, token, code_for(env.secret))
    assert response.status_code == 401 and response.json()["detail"] == BAD_CHALLENGE
    assert env.db.rows[AuthSession] == []


def test_challenge_cannot_be_used_twice(env):
    token = start_challenge(env)
    assert totp_login(env, token, code_for(env.secret)).status_code == 200
    again = totp_login(env, token, code_for(env.secret, 1))
    assert again.status_code == 401 and again.json()["detail"] == BAD_CHALLENGE
    assert len(env.db.rows[AuthSession]) == 1


def test_a_used_code_cannot_be_used_again(env):
    code = code_for(env.secret)
    assert totp_login(env, start_challenge(env), code).status_code == 200
    replay = totp_login(env, start_challenge(env), code)  # a new challenge, the same code
    assert replay.status_code == 401 and replay.json()["detail"] == BAD_CODE
    assert len(env.db.rows[AuthSession]) == 1
    assert totp_login(env, start_challenge(env), code_for(env.secret, 1)).status_code == 200  # a later code is fine


def test_unknown_token_is_refused_and_not_counted(env):
    response = totp_login(env, "x" * 30, code_for(env.secret))
    assert response.status_code == 401 and response.json()["detail"] == BAD_CHALLENGE
    assert two_factor.totp_login_limiter._attempts == {}


def test_account_deactivated_after_the_password_step_cannot_finish(env):
    token = start_challenge(env)
    env.user.is_active = False
    response = totp_login(env, token, code_for(env.secret))
    assert response.status_code == 401 and response.json()["detail"] == BAD_CHALLENGE
    assert env.db.rows[AuthSession] == [] and challenge_of(env, token).used_at is not None


def test_two_factor_turned_off_after_the_password_step_cannot_finish(env):
    token = start_challenge(env)
    env.record.is_enabled = False
    response = totp_login(env, token, code_for(env.secret))
    assert response.status_code == 401 and response.json()["detail"] == BAD_CHALLENGE
    assert env.db.rows[AuthSession] == [] and challenge_of(env, token).used_at is not None


def test_secret_that_cannot_be_decrypted_fails_closed(env, monkeypatch):
    token = start_challenge(env)

    def broken(encrypted):
        raise InvalidToken()

    monkeypatch.setattr(two_factor, "decrypt_totp_secret", broken)
    response = totp_login(env, token, code_for(env.secret))
    assert response.status_code == 503
    assert response.json()["detail"] == "Two-factor authentication is temporarily unavailable."
    assert "set-cookie" not in response.headers and env.db.rows[AuthSession] == []
    row = challenge_of(env, token)
    assert row.failed_attempts == 0 and row.used_at is None


def test_code_step_keeps_its_row_locks(env):
    token = start_challenge(env)
    env.db.log.clear()
    totp_login(env, token, wrong_code(env.secret))
    assert ("select", LoginChallenge, True) in env.db.log
    assert ("select", TwoFactorAuth, True) in env.db.log


# ---------------------------------------------------------------- rate limiting of the code step

def test_wrong_codes_on_fresh_challenges_are_limited_per_user(env):
    for _ in range(PER_USER):
        assert totp_login(env, start_challenge(env), wrong_code(env.secret)).status_code == 401
    token = start_challenge(env)  # the password is right, so a new challenge is issued
    blocked = totp_login(env, token, code_for(env.secret))  # but even the right code is refused now
    assert blocked.status_code == 429
    assert blocked.json()["detail"] == two_factor.TOO_MANY_TOTP_LOGIN_ATTEMPTS
    assert 1 <= int(blocked.headers["retry-after"]) <= WINDOW
    assert "set-cookie" not in blocked.headers and env.db.rows[AuthSession] == []


def test_blocked_attempt_does_not_check_the_code_or_touch_the_challenge(env):
    for _ in range(PER_USER):
        totp_login(env, start_challenge(env), wrong_code(env.secret))
    token = start_challenge(env)
    checked_before = len(env.decrypt_calls)
    env.db.log.clear()
    assert totp_login(env, token, wrong_code(env.secret)).status_code == 429
    assert len(env.decrypt_calls) == checked_before  # the secret was never even decrypted
    row = challenge_of(env, token)
    assert row.failed_attempts == 0 and row.used_at is None
    assert ("rollback", None, False) in env.db.log and ("commit", None, False) not in env.db.log


def test_per_user_limit_holds_across_ip_addresses(env):
    for n in range(PER_USER):
        assert totp_login(env, start_challenge(env), wrong_code(env.secret), ip=f"10.0.1.{n}").status_code == 401
    blocked = totp_login(env, start_challenge(env), code_for(env.secret), ip="10.0.2.1")
    assert blocked.status_code == 429


def test_per_ip_limit_stops_one_address_trying_many_accounts(env):
    for n in range(PER_IP):
        account = another_account(env, n)
        assert totp_login(env, account.token, wrong_code(account.secret)).status_code == 401
    last = another_account(env, PER_IP)
    assert totp_login(env, last.token, code_for(last.secret)).status_code == 429
    elsewhere = totp_login(env, last.token, code_for(last.secret), ip="10.0.0.2")  # another address is unaffected
    assert elsewhere.status_code == 200


def test_correct_code_gives_the_attempts_back(env):
    for _ in range(PER_USER - 1):
        assert totp_login(env, start_challenge(env), wrong_code(env.secret)).status_code == 401
    assert totp_login(env, start_challenge(env), code_for(env.secret)).status_code == 200
    for _ in range(PER_USER):  # a fresh allowance after the successful login
        assert totp_login(env, start_challenge(env), wrong_code(env.secret)).status_code == 401
    assert totp_login(env, start_challenge(env), code_for(env.secret, 1)).status_code == 429


def test_wrong_codes_are_never_given_back(env):
    for _ in range(PER_USER):
        assert totp_login(env, start_challenge(env), wrong_code(env.secret)).status_code == 401
        # a correct password in between (which refunds the password limiter) must not refund the code limiter
        assert password_login(env).status_code == 200
    assert totp_login(env, start_challenge(env), code_for(env.secret)).status_code == 429


def test_block_lifts_after_the_window(env):
    for _ in range(PER_USER):
        totp_login(env, start_challenge(env), wrong_code(env.secret))
    token = start_challenge(env)
    assert totp_login(env, token, code_for(env.secret)).status_code == 429
    env.clock.now += WINDOW - 1
    assert totp_login(env, token, code_for(env.secret)).status_code == 429
    env.clock.now += 2
    assert totp_login(env, token, code_for(env.secret)).status_code == 200


def test_code_limit_does_not_use_up_the_password_limit(env):
    for _ in range(PER_USER):
        totp_login(env, start_challenge(env), wrong_code(env.secret))
    assert auth.login_limiter._attempts == {}
    assert password_login(env).status_code == 200
