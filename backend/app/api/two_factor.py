import uuid
import base64
import hashlib
import hmac
import io
import logging
import secrets
import time

from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

import pyotp
import qrcode

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import LoginRateLimiter, _client_ip, current_user, set_session_cookie
from app.core.database import get_session
from app.core.security import decrypt_totp_secret, encrypt_totp_secret
from app.core.session import (
    create_session_token,
    hash_session_token,
    session_expiry,
)
from app.models.login_challenge import LoginChallenge
from app.models.session import AuthSession
from app.models.two_factor_auth import TwoFactorAuth
from app.models.user import User
from app.services import security_events as sec
from app.schemas.auth import (
    AuthResponse,
    TOTPLoginRequest,
    TOTPSetupResponse,
    TOTPStatusResponse,
    TOTPVerifyRequest,
    UserPublic,
)
router = APIRouter(prefix="/api/auth/2fa", tags=["two-factor-auth"])

logger = logging.getLogger(__name__)

TOTP_WINDOW_SECONDS = 5 * 60
TOTP_MAX_ATTEMPTS = 5

_totp_attempts = defaultdict(deque)

# Rate limiting for the login step (POST /login below). It is separate from the setup limiter above and from the
# password login limiter in auth.py. Every submitted code counts when it arrives, before it is checked: per user (taken
# from the challenge, so it holds across all IP addresses and all challenges) and per client IP. Only a correct code
# gives its attempt back, so wrong codes keep counting. Counts live in this process only (see LoginRateLimiter).
TOTP_LOGIN_WINDOW_SECONDS = 10 * 60
TOTP_LOGIN_MAX_PER_USER = 5
TOTP_LOGIN_MAX_PER_IP = 20
TOO_MANY_TOTP_LOGIN_ATTEMPTS = "Too many verification attempts. Please try again later."

totp_login_limiter = LoginRateLimiter(
    window_seconds=TOTP_LOGIN_WINDOW_SECONDS,
    max_per_account=TOTP_LOGIN_MAX_PER_USER,
    max_per_ip=TOTP_LOGIN_MAX_PER_IP,
    account_includes_ip=False,
)


def check_totp_rate_limit(user_id):
    now = time.monotonic()
    attempts = _totp_attempts[user_id]

    while attempts and now - attempts[0] >= TOTP_WINDOW_SECONDS:
        attempts.popleft()

    if len(attempts) >= TOTP_MAX_ATTEMPTS:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many verification attempts. Please try again later.",
        )

    attempts.append(now)

@router.post("/setup", response_model=TOTPSetupResponse)
async def setup_totp(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    existing = await session.scalar(
        select(TwoFactorAuth).where(
            TwoFactorAuth.user_id == user.id
        )
    )

    if existing and existing.is_enabled:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Two-factor authentication is already enabled.",
        )

    # Generate a new TOTP secret.
    secret = pyotp.random_base32()

    # Encrypt before storing it in the database.
    encrypted_secret = encrypt_totp_secret(secret)

    if existing:
        existing.secret_encrypted = encrypted_secret
    else:
        session.add(
            TwoFactorAuth(
                user_id=user.id,
                secret_encrypted=encrypted_secret,
                is_enabled=False,
            )
        )

    await session.commit()

    # Generate the authenticator provisioning URI.
    provisioning_uri = pyotp.TOTP(secret).provisioning_uri(
        name=user.email,
        issuer_name="TrustWeave",
    )

    # Generate QR code.
    qr = qrcode.make(provisioning_uri)
    buffer = io.BytesIO()
    qr.save(buffer, format="PNG")

    qr_code = (
        "data:image/png;base64,"
        + base64.b64encode(buffer.getvalue()).decode("ascii")
    )

    return TOTPSetupResponse(
        secret=secret,
        provisioning_uri=provisioning_uri,
        qr_code=qr_code,
    )


@router.post("/verify-setup", response_model=TOTPStatusResponse)
async def verify_totp_setup(
    payload: TOTPVerifyRequest,
    request: Request,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    record = await session.scalar(
        select(TwoFactorAuth).where(
            TwoFactorAuth.user_id == user.id
        )
    )

    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Please start two-factor authentication setup first.",
        )

    if record.is_enabled:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Two-factor authentication is already enabled.",
        )

    check_totp_rate_limit(user.id)
    secret = decrypt_totp_secret(record.secret_encrypted)

    totp = pyotp.TOTP(secret)

    if not totp.verify(payload.code, valid_window=1):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired authenticator code.",
        )

    record.is_enabled = True
    # Ten single-use recovery codes, shown once; only their hashes are stored (needs migration 013).
    codes = sec.new_recovery_codes()
    try:
        async with session.begin_nested():
            await sec.store_recovery_codes(session, user.id, codes)
    except Exception as error:  # noqa: BLE001
        logger.warning("Recovery codes not stored (%s); two-factor stays enabled.", type(error).__name__)
        codes = None
    await sec.record_event(session, user.id, "2fa_enabled", request)
    await session.commit()

    return TOTPStatusResponse(enabled=True, recovery_codes=codes)


@router.get("/status", response_model=TOTPStatusResponse)
async def get_totp_status(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    record = await session.scalar(
        select(TwoFactorAuth).where(
            TwoFactorAuth.user_id == user.id
        )
    )

    return TOTPStatusResponse(
        enabled=bool(record and record.is_enabled)
    )


@router.post("/login", response_model=AuthResponse)
async def verify_totp_login(
    payload: TOTPLoginRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
):
    now = datetime.now(timezone.utc)

    # Find and lock the pending challenge.
    challenge_hash = hash_session_token(payload.challenge_token)

    challenge = await session.scalar(
        select(LoginChallenge)
        .where(
            LoginChallenge.token_hash == challenge_hash,
            LoginChallenge.used_at.is_(None),
            LoginChallenge.expires_at > now,
            LoginChallenge.failed_attempts < 5,
        )
        .with_for_update()
    )

    if challenge is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired login challenge.",
        )

    # Count this attempt before the submitted code is looked at, so a wrong code can never be tried for free.
    reservation, retry_after = totp_login_limiter.start_attempt(
        _client_ip(request), str(challenge.user_id)
    )
    if reservation is None:
        # Release the challenge row lock before answering.
        await session.rollback()
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=TOO_MANY_TOTP_LOGIN_ATTEMPTS,
            headers={"Retry-After": str(retry_after)},
        )

    # Load the user and enabled 2FA record.
    user = await session.scalar(
        select(User).where(
            User.id == challenge.user_id,
            User.is_active.is_(True),
            User.is_email_verified.is_(True),
        )
    )

    record = await session.scalar(
        select(TwoFactorAuth)
        .where(
            TwoFactorAuth.user_id == challenge.user_id,
            TwoFactorAuth.is_enabled.is_(True),
        )
        .with_for_update()
    )

    if user is None or record is None:
        challenge.used_at = now
        await session.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired login challenge.",
        )

    # Decrypt the authenticator secret.
    try:
        secret = decrypt_totp_secret(record.secret_encrypted)
    except Exception:
        await session.rollback()
        logger.exception("Could not decrypt TOTP secret during login.")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Two-factor authentication is temporarily unavailable.",
        )

    # Check the current and adjacent TOTP time steps.
    totp = pyotp.TOTP(secret)
    current_step = int(now.timestamp()) // totp.interval

    accepted_step = None

    for step in (current_step - 1, current_step, current_step + 1):
        expected_code = totp.at(step * totp.interval)

        if hmac.compare_digest(expected_code, payload.code):
            if record.last_totp_step is None or step > record.last_totp_step:
                accepted_step = step
                break

    if accepted_step is None:
        challenge.failed_attempts += 1

        if challenge.failed_attempts >= 5:
            challenge.used_at = now

        await session.commit()

        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired authenticator code.",
        )

    # Consume the challenge and record the accepted TOTP step.
    challenge.used_at = now
    record.last_totp_step = accepted_step

    # Create the authenticated session only after successful TOTP.
    token = create_session_token()

    auth_session = AuthSession(
        id=uuid.uuid4(),
        user_id=user.id,
        token_hash=hash_session_token(token),
        expires_at=session_expiry(),
    )

    session.add(auth_session)

    try:
        await session.commit()
    except Exception:
        await session.rollback()
        raise

    # The code was correct and everything is saved: give this attempt back and forget the earlier failures.
    totp_login_limiter.finish_success(reservation)
    await sec.note_session(session, auth_session.id, request)
    await sec.record_event(session, user.id, "login_2fa_success", request)
    await session.commit()

    # Set the login cookie after the transaction succeeds.
    set_session_cookie(response, token)

    return AuthResponse(user=UserPublic.model_validate(user))


# --------------------------------------------------------------------------------------------- recovery and disable
class RecoveryLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    challenge_token: str = Field(min_length=20, max_length=256)
    recovery_code: str = Field(min_length=12, max_length=32)


class TwoFactorReauthRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(min_length=1, max_length=128)
    code: str = Field(min_length=6, max_length=32)


@router.post("/login-recovery", response_model=AuthResponse)
async def verify_recovery_login(
    payload: RecoveryLoginRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
):
    """Second sign-in step with a single-use recovery code instead of an authenticator code."""
    now = datetime.now(timezone.utc)
    challenge = await session.scalar(
        select(LoginChallenge)
        .where(
            LoginChallenge.token_hash == hash_session_token(payload.challenge_token),
            LoginChallenge.used_at.is_(None),
            LoginChallenge.expires_at > now,
            LoginChallenge.failed_attempts < 5,
        )
        .with_for_update()
    )
    if challenge is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired login challenge.")
    reservation, retry_after = totp_login_limiter.start_attempt(_client_ip(request), str(challenge.user_id))
    if reservation is None:
        await session.rollback()
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS, detail=TOO_MANY_TOTP_LOGIN_ATTEMPTS, headers={"Retry-After": str(retry_after)}
        )
    user = await session.scalar(
        select(User).where(User.id == challenge.user_id, User.is_active.is_(True), User.is_email_verified.is_(True))
    )
    enabled = await session.scalar(
        select(TwoFactorAuth).where(TwoFactorAuth.user_id == challenge.user_id, TwoFactorAuth.is_enabled.is_(True))
    )
    if user is None or enabled is None or not await sec.consume_recovery_code(session, challenge.user_id, payload.recovery_code):
        challenge.failed_attempts += 1
        if challenge.failed_attempts >= 5:
            challenge.used_at = now
        await session.commit()
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Invalid or already used recovery code.")
    challenge.used_at = now
    token = create_session_token()
    auth_session = AuthSession(id=uuid.uuid4(), user_id=user.id, token_hash=hash_session_token(token), expires_at=session_expiry())
    session.add(auth_session)
    await sec.note_session(session, auth_session.id, request)
    await sec.record_event(session, user.id, "login_recovery_code", request)
    await session.commit()
    totp_login_limiter.finish_success(reservation)
    set_session_cookie(response, token)
    return AuthResponse(user=UserPublic.model_validate(user))


async def _reauth(request: Request, session: AsyncSession, user: User, password: str, code: str) -> None:
    from app.api.security_center import reauth_limiter

    reservation, retry_after = reauth_limiter.start_attempt(_client_ip(request), str(user.id))
    if reservation is None:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many attempts. Please wait a few minutes and try again.",
            headers={"Retry-After": str(retry_after)},
        )
    await sec.require_reauthentication(session, user, password, code)
    reauth_limiter.finish_success(reservation)


@router.post("/disable", response_model=TOTPStatusResponse)
async def disable_totp(
    payload: TwoFactorReauthRequest,
    request: Request,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    """Turns two-factor authentication off. Needs the password and a current code (or a recovery code)."""
    record = await session.scalar(
        select(TwoFactorAuth).where(TwoFactorAuth.user_id == user.id, TwoFactorAuth.is_enabled.is_(True))
    )
    if record is None:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Two-factor authentication is not enabled.")
    await _reauth(request, session, user, payload.password, payload.code)
    await session.delete(record)
    try:
        async with session.begin_nested():
            await session.execute(
                text("DELETE FROM public.totp_recovery_codes WHERE user_id = CAST(:u AS uuid)"), {"u": str(user.id)}
            )
    except Exception:  # noqa: BLE001 - migration 013 not applied: no codes exist
        pass
    await sec.record_event(session, user.id, "2fa_disabled", request)
    await session.commit()
    return TOTPStatusResponse(enabled=False)


@router.post("/recovery-codes", response_model=TOTPStatusResponse)
async def regenerate_recovery_codes(
    payload: TwoFactorReauthRequest,
    request: Request,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    """Replaces all recovery codes with ten new ones (old ones stop working). Needs password and a current code."""
    record = await session.scalar(
        select(TwoFactorAuth).where(TwoFactorAuth.user_id == user.id, TwoFactorAuth.is_enabled.is_(True))
    )
    if record is None:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Two-factor authentication is not enabled.")
    await _reauth(request, session, user, payload.password, payload.code)
    codes = sec.new_recovery_codes()
    try:
        async with session.begin_nested():
            await sec.store_recovery_codes(session, user.id, codes)
    except Exception:  # noqa: BLE001
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="Recovery codes need database migration 013 to be applied."
        )
    await sec.record_event(session, user.id, "recovery_codes_generated", request)
    await session.commit()
    return TOTPStatusResponse(enabled=True, recovery_codes=codes)
