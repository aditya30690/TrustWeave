"""Email verification, resend verification, forgot/reset password and their rate limits (app/api/auth.py).

These tests use a real (temporary SQLite) database with the project's real models, because what matters here is what
the SQL does: a token can be spent once, newer tokens replace older ones, and so on. Only the email provider is
replaced (by a list that records what would have been sent) and the clock and client address are controlled.

They need the `aiosqlite` package (a test-only dependency: pip install aiosqlite). Without it, the tests that use the
database are skipped; the limiter tests below do not need it.
"""

import os

os.environ.setdefault("SUPABASE_DB_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import asyncio
import re
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.api import auth
from app.core.auth_token_service import consume_auth_token, invalidate_unused_auth_tokens
from app.core.auth_tokens import create_auth_token, hash_auth_token
from app.core.database import get_session
from app.core.security import hash_password
from app.main import app
from app.models.auth_token import PURPOSE_EMAIL_VERIFICATION, PURPOSE_PASSWORD_RESET, AuthToken
from app.models.base import Base
from app.models.session import AuthSession
from app.models.user import User

EMAIL = "alice@example.com"
PASSWORD = "correct horse 42"
NEW_PASSWORD = "a brand new pass 99"
EMAIL_LIMIT = auth.EMAIL_MAX_PER_ADDRESS
IP_LIMIT = auth.EMAIL_MAX_PER_IP
WINDOW = auth.EMAIL_WINDOW_SECONDS


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def db(tmp_path):
    pytest.importorskip("aiosqlite")
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.db'}", poolclass=NullPool)

    async def create():
        async with engine.begin() as connection:
            await connection.run_sync(Base.metadata.create_all)

    asyncio.run(create())
    return SimpleNamespace(Session=async_sessionmaker(engine, expire_on_commit=False))


@pytest.fixture
def env(db, monkeypatch):
    """A client wired to the temporary database, with a recorded outbox, a fake clock and a controllable address."""
    sent = []
    clock = Clock()
    monkeypatch.setattr(auth, "send_email", lambda to, subject, body: sent.append(SimpleNamespace(to=to, subject=subject, html=body)))
    monkeypatch.setattr(auth, "_client_ip", lambda request: request.headers.get("x-test-ip", "10.0.0.1"))
    limiters = (auth.login_limiter, auth.email_limiter)
    for limiter in limiters:
        limiter.reset()
        monkeypatch.setattr(limiter, "_clock", clock)

    async def session_override():
        async with db.Session() as session:
            yield session

    app.dependency_overrides[get_session] = session_override
    client = TestClient(app, raise_server_exceptions=False)  # no `with`: the startup database check is not run
    yield SimpleNamespace(client=client, db=db, sent=sent, clock=clock, monkeypatch=monkeypatch)
    app.dependency_overrides.clear()
    for limiter in limiters:
        limiter.reset()


# ------------------------------------------------------------------ helpers

def seed_user(db, email=EMAIL, password=PASSWORD, verified=False, active=True, name="Alice"):
    async def go():
        async with db.Session() as session:
            user = User(
                name=name, email=email, password_hash=await hash_password(password),
                is_active=active, is_email_verified=verified,
            )
            session.add(user)
            await session.commit()
            return user.id

    return asyncio.run(go())


def seed_token(db, user_id, purpose, expires_in=timedelta(minutes=10), used=False):
    raw = create_auth_token()

    async def go():
        async with db.Session() as session:
            session.add(AuthToken(
                user_id=user_id, purpose=purpose, token_hash=hash_auth_token(raw),
                expires_at=datetime.now(timezone.utc) + expires_in,
                used_at=datetime.now(timezone.utc) if used else None,
            ))
            await session.commit()

    asyncio.run(go())
    return raw


def get_user(db, email=EMAIL):
    async def go():
        async with db.Session() as session:
            return await session.scalar(select(User).where(User.email == email))

    return asyncio.run(go())


def token_states(db, user_id, purpose):
    """[(is_used, hash)] for the user's tokens of one purpose."""
    async def go():
        async with db.Session() as session:
            rows = await session.scalars(select(AuthToken).where(AuthToken.user_id == user_id, AuthToken.purpose == purpose))
            return [(row.used_at is not None, row.token_hash) for row in rows]

    return asyncio.run(go())


def token_from(message):
    return re.search(r"token=([A-Za-z0-9_\-]+)", message.html).group(1)


def post(env, path, body, ip=None):
    return env.client.post(f"/api/auth/{path}", json=body, headers={"x-test-ip": ip} if ip else {})


def verify(env, token):
    return post(env, "verify-email", {"token": token})


# ------------------------------------------------------------------ verify-email

def test_valid_link_verifies_the_account(env):
    user_id = seed_user(env.db)
    token = seed_token(env.db, user_id, PURPOSE_EMAIL_VERIFICATION)
    response = verify(env, token)
    assert response.status_code == 200
    assert "verified successfully" in response.json()["message"]
    assert get_user(env.db).is_email_verified is True
    assert [used for used, _ in token_states(env.db, user_id, PURPOSE_EMAIL_VERIFICATION)] == [True]


def test_clicking_the_link_twice_says_already_verified(env):
    user_id = seed_user(env.db)
    token = seed_token(env.db, user_id, PURPOSE_EMAIL_VERIFICATION)
    assert verify(env, token).status_code == 200
    again = verify(env, token)
    assert again.status_code == 200
    assert again.json()["message"] == "Your email address is already verified."


def test_expired_unknown_and_wrong_purpose_links_are_refused(env):
    user_id = seed_user(env.db)
    expired = seed_token(env.db, user_id, PURPOSE_EMAIL_VERIFICATION, expires_in=timedelta(minutes=-1))
    reset_link = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET)
    for token in (expired, create_auth_token(), reset_link):
        response = verify(env, token)
        assert response.status_code == 400
        assert response.json()["detail"] == auth.INVALID_VERIFICATION_LINK
    assert get_user(env.db).is_email_verified is False
    assert [used for used, _ in token_states(env.db, user_id, PURPOSE_PASSWORD_RESET)] == [False]  # not spent by mistake


def test_expired_link_of_an_already_verified_account_says_already_verified(env):
    user_id = seed_user(env.db, verified=True)
    expired = seed_token(env.db, user_id, PURPOSE_EMAIL_VERIFICATION, expires_in=timedelta(minutes=-1))
    assert verify(env, expired).json()["message"] == "Your email address is already verified."


# ------------------------------------------------------------------ atomic single use

PURPOSES = [PURPOSE_EMAIL_VERIFICATION, PURPOSE_PASSWORD_RESET]


@pytest.mark.parametrize("purpose", PURPOSES)
def test_a_token_can_be_spent_only_once(env, purpose):
    user_id = seed_user(env.db)
    token = seed_token(env.db, user_id, purpose)

    async def spend():
        async with env.db.Session() as session:
            result = await consume_auth_token(session, token, purpose)
            await session.commit()
            return result

    assert asyncio.run(spend()) == user_id
    assert asyncio.run(spend()) is None


@pytest.mark.parametrize("purpose", PURPOSES)
def test_simultaneous_requests_with_one_token_let_exactly_one_through(env, purpose):
    user_id = seed_user(env.db)
    token = seed_token(env.db, user_id, purpose)

    async def race():
        async def one():
            async with env.db.Session() as session:
                result = await consume_auth_token(session, token, purpose)
                await session.commit()
                return result

        return await asyncio.gather(*(one() for _ in range(8)))

    results = asyncio.run(race())
    assert results.count(user_id) == 1 and results.count(None) == 7


def test_simultaneous_resets_change_the_password_once(env):
    user_id = seed_user(env.db, verified=True)
    token = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET)
    from concurrent.futures import ThreadPoolExecutor

    def attempt(n):
        return post(env, "reset-password", {"token": token, "new_password": f"password number {n}0"}).status_code

    with ThreadPoolExecutor(max_workers=4) as pool:
        codes = list(pool.map(attempt, range(4)))
    assert sorted(codes) == [200, 400, 400, 400]


def test_consume_respects_purpose_and_expiry(env):
    user_id = seed_user(env.db)
    expired = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET, expires_in=timedelta(minutes=-1))
    other = seed_token(env.db, user_id, PURPOSE_EMAIL_VERIFICATION)

    async def spend(token, purpose):
        async with env.db.Session() as session:
            return await consume_auth_token(session, token, purpose)

    assert asyncio.run(spend(expired, PURPOSE_PASSWORD_RESET)) is None
    assert asyncio.run(spend(other, PURPOSE_PASSWORD_RESET)) is None


def test_invalidate_only_touches_this_users_tokens_of_this_purpose(env):
    alice = seed_user(env.db)
    bob = seed_user(env.db, email="bob@example.com", name="Bob")
    seed_token(env.db, alice, PURPOSE_PASSWORD_RESET)
    seed_token(env.db, alice, PURPOSE_EMAIL_VERIFICATION)
    seed_token(env.db, bob, PURPOSE_PASSWORD_RESET)

    async def go():
        async with env.db.Session() as session:
            await invalidate_unused_auth_tokens(session, alice, PURPOSE_PASSWORD_RESET)
            await session.commit()

    asyncio.run(go())
    assert [u for u, _ in token_states(env.db, alice, PURPOSE_PASSWORD_RESET)] == [True]
    assert [u for u, _ in token_states(env.db, alice, PURPOSE_EMAIL_VERIFICATION)] == [False]
    assert [u for u, _ in token_states(env.db, bob, PURPOSE_PASSWORD_RESET)] == [False]


# ------------------------------------------------------------------ resend-verification

def test_resend_sends_a_new_link_and_retires_the_old_one(env):
    user_id = seed_user(env.db)
    old = seed_token(env.db, user_id, PURPOSE_EMAIL_VERIFICATION)
    response = post(env, "resend-verification", {"email": EMAIL})
    assert response.status_code == 200
    assert len(env.sent) == 1 and env.sent[0].to == EMAIL
    new = token_from(env.sent[0])
    assert verify(env, old).status_code == 400  # the old link no longer works
    assert verify(env, new).status_code == 200  # the new one does
    assert get_user(env.db).is_email_verified is True


def test_resend_answers_the_same_for_unknown_verified_and_inactive_accounts(env):
    seed_user(env.db, email="verified@example.com", verified=True)
    seed_user(env.db, email="inactive@example.com", active=False)
    seed_user(env.db)
    bodies = []
    for address in ("nobody@example.com", "verified@example.com", "inactive@example.com", EMAIL):
        response = post(env, "resend-verification", {"email": address}, ip=f"10.9.0.{len(bodies)}")
        assert response.status_code == 200
        bodies.append(response.json())
    assert all(body == bodies[0] for body in bodies)
    assert [message.to for message in env.sent] == [EMAIL]  # only the real unverified account got an email


def test_resend_is_limited_per_address_even_from_many_ips(env):
    seed_user(env.db)
    for n in range(EMAIL_LIMIT):
        assert post(env, "resend-verification", {"email": EMAIL}, ip=f"10.1.0.{n}").status_code == 200
    blocked = post(env, "resend-verification", {"email": EMAIL}, ip="10.1.0.99")
    assert blocked.status_code == 429
    assert blocked.headers["retry-after"] == str(WINDOW)
    assert blocked.json()["detail"] == auth.TOO_MANY_EMAILS
    assert len(env.sent) == EMAIL_LIMIT


def test_resend_limit_applies_equally_to_unknown_addresses(env):
    for n in range(EMAIL_LIMIT):
        assert post(env, "resend-verification", {"email": "nobody@example.com"}, ip=f"10.2.0.{n}").status_code == 200
    unknown = post(env, "resend-verification", {"email": "nobody@example.com"}, ip="10.2.0.99")
    seed_user(env.db)
    for n in range(EMAIL_LIMIT):
        post(env, "resend-verification", {"email": EMAIL}, ip=f"10.3.0.{n}")
    known = post(env, "resend-verification", {"email": EMAIL}, ip="10.3.0.99")
    assert (unknown.status_code, unknown.json()) == (known.status_code, known.json()) == (429, {"detail": auth.TOO_MANY_EMAILS})


def test_resend_limit_per_ip_and_recovery_after_the_window(env):
    for n in range(IP_LIMIT):
        assert post(env, "resend-verification", {"email": f"user{n}@example.com"}).status_code == 200
    assert post(env, "resend-verification", {"email": "fresh@example.com"}).status_code == 429
    assert post(env, "resend-verification", {"email": "fresh@example.com"}, ip="10.7.7.7").status_code == 200
    env.clock.now += WINDOW + 1
    assert post(env, "resend-verification", {"email": "fresh@example.com"}).status_code == 200


def test_retry_after_counts_down_and_blocked_requests_do_not_extend_the_block(env):
    seed_user(env.db)
    for n in range(EMAIL_LIMIT):
        assert post(env, "forgot-password", {"email": EMAIL}, ip=f"10.6.0.{n}").status_code == 200
    env.clock.now += 100
    first = post(env, "resend-verification", {"email": EMAIL}, ip="10.6.1.1")
    assert first.status_code == 429 and first.headers["retry-after"] == str(WINDOW - 100)
    env.clock.now += 400
    second = post(env, "forgot-password", {"email": EMAIL}, ip="10.6.1.2")
    assert second.status_code == 429 and second.headers["retry-after"] == str(WINDOW - 500)
    env.clock.now = 1000.0 + WINDOW + 1  # measured from the first requests, not from the blocked ones
    assert post(env, "forgot-password", {"email": EMAIL}, ip="10.6.1.3").status_code == 200


def test_blocked_requests_send_no_email_and_issue_no_token(env):
    user_id = seed_user(env.db)
    for n in range(EMAIL_LIMIT):
        post(env, "resend-verification", {"email": EMAIL}, ip=f"10.8.0.{n}")
    sent_before = len(env.sent)
    tokens_before = len(token_states(env.db, user_id, PURPOSE_EMAIL_VERIFICATION))
    assert post(env, "forgot-password", {"email": EMAIL}, ip="10.8.1.1").status_code == 429
    assert len(env.sent) == sent_before
    assert len(token_states(env.db, user_id, PURPOSE_EMAIL_VERIFICATION)) == tokens_before
    assert token_states(env.db, user_id, PURPOSE_PASSWORD_RESET) == []


# ------------------------------------------------------------------ forgot-password

def test_forgot_password_emails_a_working_link(env):
    seed_user(env.db, verified=True)
    response = post(env, "forgot-password", {"email": EMAIL})
    assert response.status_code == 200
    assert len(env.sent) == 1 and env.sent[0].to == EMAIL and "reset-password?token=" in env.sent[0].html


def test_forgot_password_looks_the_same_for_unknown_addresses(env):
    seed_user(env.db, verified=True)
    known = post(env, "forgot-password", {"email": EMAIL})
    unknown = post(env, "forgot-password", {"email": "nobody@example.com"})
    assert (known.status_code, known.json()) == (unknown.status_code, unknown.json())
    assert len(env.sent) == 1


def test_a_new_reset_request_retires_the_previous_link(env):
    user_id = seed_user(env.db, verified=True)
    post(env, "forgot-password", {"email": EMAIL})
    post(env, "forgot-password", {"email": EMAIL}, ip="10.0.0.2")
    first, second = (token_from(message) for message in env.sent)
    states = token_states(env.db, user_id, PURPOSE_PASSWORD_RESET)
    assert sorted(used for used, _ in states) == [False, True]
    assert post(env, "reset-password", {"token": first, "new_password": NEW_PASSWORD}).status_code == 400
    assert post(env, "reset-password", {"token": second, "new_password": NEW_PASSWORD}).status_code == 200


def test_forgot_password_is_limited_per_address(env):
    seed_user(env.db)
    for n in range(EMAIL_LIMIT):
        assert post(env, "forgot-password", {"email": EMAIL}, ip=f"10.4.0.{n}").status_code == 200
    blocked = post(env, "forgot-password", {"email": EMAIL}, ip="10.4.0.99")
    assert blocked.status_code == 429 and blocked.headers["retry-after"] == str(WINDOW)


def test_forgot_password_and_resend_share_one_allowance(env):
    seed_user(env.db)
    # Switching endpoints does not give extra attempts: 3 requests per address in total.
    assert post(env, "forgot-password", {"email": EMAIL}, ip="10.5.0.1").status_code == 200
    assert post(env, "resend-verification", {"email": EMAIL}, ip="10.5.0.2").status_code == 200
    assert post(env, "forgot-password", {"email": EMAIL}, ip="10.5.0.3").status_code == 200
    assert post(env, "resend-verification", {"email": EMAIL}, ip="10.5.0.4").status_code == 429
    assert post(env, "forgot-password", {"email": EMAIL}, ip="10.5.0.5").status_code == 429
    assert post(env, "forgot-password", {"email": "other@example.com"}, ip="10.5.0.6").status_code == 200


def test_the_per_ip_allowance_is_shared_across_both_endpoints(env):
    for n in range(IP_LIMIT):
        endpoint = "forgot-password" if n % 2 else "resend-verification"
        assert post(env, endpoint, {"email": f"user{n}@example.com"}).status_code == 200
    assert post(env, "forgot-password", {"email": "fresh@example.com"}).status_code == 429
    assert post(env, "resend-verification", {"email": "fresh@example.com"}).status_code == 429


def test_a_failing_email_provider_does_not_change_the_response(env):
    seed_user(env.db, verified=True)
    expected = post(env, "forgot-password", {"email": "nobody@example.com"}).json()

    def broken(*args):
        raise RuntimeError("provider down")

    env.monkeypatch.setattr(auth, "send_email", broken)
    response = post(env, "forgot-password", {"email": EMAIL})
    assert response.status_code == 200 and response.json() == expected


def test_background_sender_swallows_and_logs_errors(env, caplog):
    def broken(*args):
        raise RuntimeError("provider down")

    env.monkeypatch.setattr(auth, "send_email", broken)
    auth._send_email_quietly("a@example.com", "s", "<p>x</p>", "test")  # must not raise
    assert "Could not send test email" in caplog.text
    assert "a@example.com" not in caplog.text


# ------------------------------------------------------------------ reset-password

def test_reset_changes_password_verifies_email_and_revokes_sessions(env):
    user_id = seed_user(env.db, verified=False)
    token = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET)
    other = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET)

    async def add_session():
        async with env.db.Session() as session:
            session.add(AuthSession(user_id=user_id, token_hash=hash_auth_token("some-session"), expires_at=datetime.now(timezone.utc) + timedelta(days=1)))
            await session.commit()

    asyncio.run(add_session())
    response = post(env, "reset-password", {"token": token, "new_password": NEW_PASSWORD})
    assert response.status_code == 200
    assert 'trustweave_session=""' in response.headers["set-cookie"] or "Max-Age=0" in response.headers["set-cookie"]
    assert get_user(env.db).is_email_verified is True  # decision: a reset proves control of the mailbox
    assert all(used for used, _ in token_states(env.db, user_id, PURPOSE_PASSWORD_RESET))  # this token and the other one

    async def sessions():
        async with env.db.Session() as session:
            return [row.revoked_at for row in await session.scalars(select(AuthSession))]

    assert all(revoked is not None for revoked in asyncio.run(sessions()))
    assert post(env, "login", {"email": EMAIL, "password": PASSWORD}).status_code == 401
    assert post(env, "login", {"email": EMAIL, "password": NEW_PASSWORD}).status_code == 200
    assert post(env, "reset-password", {"token": other, "new_password": NEW_PASSWORD}).status_code == 400


def test_reset_link_cannot_be_used_twice(env):
    user_id = seed_user(env.db, verified=True)
    token = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET)
    assert post(env, "reset-password", {"token": token, "new_password": NEW_PASSWORD}).status_code == 200
    again = post(env, "reset-password", {"token": token, "new_password": "yet another pass 7"})
    assert again.status_code == 400
    assert post(env, "login", {"email": EMAIL, "password": NEW_PASSWORD}).status_code == 200


def test_expired_and_wrong_purpose_reset_links_are_refused(env):
    user_id = seed_user(env.db, verified=True)
    expired = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET, expires_in=timedelta(minutes=-1))
    verification = seed_token(env.db, user_id, PURPOSE_EMAIL_VERIFICATION)
    for token in (expired, verification, create_auth_token()):
        response = post(env, "reset-password", {"token": token, "new_password": NEW_PASSWORD})
        assert response.status_code == 400
        assert response.json()["detail"] == "Invalid or expired password reset link."


def test_weak_password_is_rejected_and_the_link_is_kept(env):
    user_id = seed_user(env.db, verified=True)
    token = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET)
    assert post(env, "reset-password", {"token": token, "new_password": "short1"}).status_code == 422
    assert post(env, "reset-password", {"token": token, "new_password": "onlyletterslong"}).status_code == 422
    assert [used for used, _ in token_states(env.db, user_id, PURPOSE_PASSWORD_RESET)] == [False]
    assert post(env, "reset-password", {"token": token, "new_password": NEW_PASSWORD}).status_code == 200


def test_inactive_account_cannot_reset_and_the_link_is_not_spent(env):
    user_id = seed_user(env.db, verified=True, active=False)
    token = seed_token(env.db, user_id, PURPOSE_PASSWORD_RESET)
    assert post(env, "reset-password", {"token": token, "new_password": NEW_PASSWORD}).status_code == 400
    assert [used for used, _ in token_states(env.db, user_id, PURPOSE_PASSWORD_RESET)] == [False]


def test_a_token_whose_user_is_missing_is_refused_and_not_spent(env):
    # No such user (the database normally prevents this with a foreign key; SQLite here does not enforce it).
    orphan = uuid.uuid4()
    reset = seed_token(env.db, orphan, PURPOSE_PASSWORD_RESET)
    verification = seed_token(env.db, orphan, PURPOSE_EMAIL_VERIFICATION)
    assert post(env, "reset-password", {"token": reset, "new_password": NEW_PASSWORD}).status_code == 400
    assert verify(env, verification).status_code == 400
    # The failed requests were rolled back, so neither link was used up.
    assert [used for used, _ in token_states(env.db, orphan, PURPOSE_PASSWORD_RESET)] == [False]
    assert [used for used, _ in token_states(env.db, orphan, PURPOSE_EMAIL_VERIFICATION)] == [False]


# ------------------------------------------------------------------ login (unverified accounts)

def test_unverified_correct_password_is_403_and_does_not_count_as_a_failed_guess(env):
    seed_user(env.db, verified=False)
    for _ in range(auth.LOGIN_MAX_PER_ACCOUNT_AND_IP + 3):
        response = post(env, "login", {"email": EMAIL, "password": PASSWORD})
        assert response.status_code == 403
        assert "verify your email" in response.json()["detail"]
    # Real wrong guesses are still limited.
    for _ in range(auth.LOGIN_MAX_PER_ACCOUNT_AND_IP):
        assert post(env, "login", {"email": EMAIL, "password": "wrong password 1"}).status_code == 401
    assert post(env, "login", {"email": EMAIL, "password": "wrong password 1"}).status_code == 429


def test_verified_login_still_works_and_sets_the_cookie(env):
    seed_user(env.db, verified=True)
    response = post(env, "login", {"email": EMAIL, "password": PASSWORD})
    assert response.status_code == 200 and "HttpOnly" in response.headers["set-cookie"]
    assert response.json()["user"]["email"] == EMAIL


# ------------------------------------------------------------------ registration

def test_registration_escapes_the_name_in_the_email(env):
    name = '"><img src=x onerror=alert(1)> <b>Bob</b>'
    response = post(env, "register", {"name": name, "email": "bob@example.com", "password": PASSWORD})
    assert response.status_code == 201
    html_body = env.sent[0].html
    assert "<img" not in html_body and "<b>Bob" not in html_body
    assert "&lt;img src=x onerror=alert(1)&gt;" in html_body and "&quot;&gt;" in html_body
    user = get_user(env.db, "bob@example.com")
    assert user.is_email_verified is False and user.name == name  # stored as typed, escaped only where it is shown as HTML


def test_registration_link_works_and_a_failed_send_keeps_the_account(env):
    assert post(env, "register", {"name": "Bob", "email": "bob@example.com", "password": PASSWORD}).status_code == 201
    assert verify(env, token_from(env.sent[0])).status_code == 200
    assert get_user(env.db, "bob@example.com").is_email_verified is True

    def broken(*args):
        raise RuntimeError("provider down")

    env.monkeypatch.setattr(auth, "send_email", broken)
    failed = post(env, "register", {"name": "Cy", "email": "cy@example.com", "password": PASSWORD})
    assert failed.status_code == 503 and "could not be sent" in failed.json()["detail"]
    assert get_user(env.db, "cy@example.com") is not None
    assert post(env, "register", {"name": "Cy", "email": "cy@example.com", "password": PASSWORD}).status_code == 409


# ------------------------------------------------------------------ limiter (no database needed)

def test_limiter_keyed_on_address_alone_counts_across_ips():
    limiter = auth.LoginRateLimiter(clock=Clock(), window_seconds=100, max_per_account=2, max_per_ip=50, account_includes_ip=False)
    assert limiter.start_attempt("1.1.1.1", "a@example.com")[0] is not None
    assert limiter.start_attempt("2.2.2.2", "a@example.com")[0] is not None
    assert limiter.start_attempt("3.3.3.3", "a@example.com") == (None, 100)
    assert limiter.start_attempt("3.3.3.3", "b@example.com")[0] is not None


def test_default_limiter_still_follows_the_login_constants(monkeypatch):
    limiter = auth.LoginRateLimiter(clock=Clock())
    monkeypatch.setattr(auth, "LOGIN_MAX_PER_ACCOUNT_AND_IP", 1)
    assert limiter.start_attempt("1.1.1.1", "a@example.com")[0] is not None
    assert limiter.start_attempt("1.1.1.1", "a@example.com")[0] is None
