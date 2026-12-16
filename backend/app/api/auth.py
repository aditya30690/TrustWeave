import uuid

import html
import math
import secrets
import time
import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from sqlalchemy import delete, or_, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import classify_db_error, get_session, mark_unavailable
from app.core.security import DUMMY_HASH, hash_password, verify_password
from app.core.session import create_session_token, hash_session_token, session_expiry
from app.models.user import User
from app.models.two_factor_auth import TwoFactorAuth
from app.models.login_challenge import LoginChallenge
from app.models.session import AuthSession
from app.schemas.auth import (
    AuthResponse,
    TwoFactorRequiredResponse,
    ChangePasswordRequest,
    LoginRequest,
    RegisterRequest,
    UserPublic,
    EmailTokenRequest,
    ForgotPasswordRequest,
    ResetPasswordRequest,
    UpdateProfileRequest,
    MessageResponse,
)
from app.schemas.notification_preferences import (
    NotificationPreferences,
    NotificationPreferencesUpdate,
    NotificationPreferencesResponse,
    
)

from starlette.concurrency import run_in_threadpool

from app.core.auth_token_service import (
    consume_auth_token,
    create_and_store_auth_token,
    invalidate_unused_auth_tokens,
)
from app.models.auth_token import (
    AuthToken,
    PURPOSE_EMAIL_VERIFICATION,
    PURPOSE_PASSWORD_RESET,
)
from app.services.email_service import send_email
from app.services import security_events as sec
from app.core.auth_tokens import hash_auth_token

router = APIRouter(prefix="/api/auth", tags=["auth"])
logger = logging.getLogger(__name__)

EMAIL_TAKEN = "An account with this email already exists."
BAD_CREDENTIALS = "Invalid email or password."
TOO_MANY_ATTEMPTS = "Too many failed login attempts. Please try again later."
TOO_MANY_EMAILS = "Too many requests. Please try again later."
INVALID_VERIFICATION_LINK = "Invalid or expired verification link."

# Login rate limiting. Repeated failed attempts are limited per (client IP + email), so one person cannot lock
# someone else's account from another address, and per client IP, so one machine cannot try many emails.
LOGIN_WINDOW_SECONDS = 15 * 60
LOGIN_MAX_PER_ACCOUNT_AND_IP = 5
LOGIN_MAX_PER_IP = 20
LOGIN_MAX_TRACKED_KEYS = 10_000

# Rate limiting for the endpoints that send an email (forgot-password and resend-verification, counted together).
# Every request counts, whether or not the address belongs to an account, so a 429 reveals nothing about which
# accounts exist. The limit is per email address (not per IP) so that a flood spread over many IPs cannot fill one
# person's inbox, plus a per-IP limit so one machine cannot fire at many addresses.
EMAIL_WINDOW_SECONDS = 60 * 60
EMAIL_MAX_PER_ADDRESS = 3
EMAIL_MAX_PER_IP = 10

# Registration rate limiting.
REGISTER_WINDOW_SECONDS = 60 * 60
REGISTER_MAX_PER_EMAIL = 5
REGISTER_MAX_PER_IP = 10


class LoginRateLimiter:
    """Counts login attempts in memory over a sliding window.

    An attempt is counted when it starts (before the slow password check), so a burst of parallel requests cannot all
    slip under the limit. A successful login gives its count back. Blocked requests are not counted, so being blocked
    never extends the block. Counts live in this process only: they reset on restart and are not shared between
    several workers or servers.
    """

    def __init__(
        self,
        clock=time.monotonic,
        *,
        window_seconds=None,
        max_per_account=None,
        max_per_ip=None,
        account_includes_ip=True,
    ):
        # Limits left as None follow the LOGIN_* constants above (read at use time).
        self._clock = clock
        self._window_seconds = window_seconds
        self._max_per_account = max_per_account
        self._max_per_ip = max_per_ip
        self._account_includes_ip = account_includes_ip
        self._attempts: dict[tuple, list[float]] = {}
        self._last_sweep = clock()

    @property
    def _window(self) -> int:
        return self._window_seconds if self._window_seconds is not None else LOGIN_WINDOW_SECONDS

    def reset(self) -> None:
        self._attempts.clear()
        self._last_sweep = self._clock()

    def _recent(self, key: tuple, now: float) -> list[float]:
        recent = [t for t in self._attempts.get(key, ()) if now - t < self._window]
        if recent:
            self._attempts[key] = recent
        else:
            self._attempts.pop(key, None)
        return recent

    def _trim(self, now: float) -> None:
        # Once per window (or whenever the table is too big), drop every entry whose attempts have all expired.
        if len(self._attempts) <= LOGIN_MAX_TRACKED_KEYS and now - self._last_sweep < self._window:
            return
        self._last_sweep = now
        for key in list(self._attempts):
            self._recent(key, now)
        # Still too many live keys: forget the oldest ones so memory stays bounded.
        while len(self._attempts) > LOGIN_MAX_TRACKED_KEYS:
            self._attempts.pop(next(iter(self._attempts)))

    def start_attempt(self, client_ip: str, email: str):
        """Returns (reservation, None) when the attempt may go ahead, or (None, retry_after_seconds) when blocked."""
        now = self._clock()
        account_key = ("account", client_ip, email) if self._account_includes_ip else ("account", email)
        ip_key = ("ip", client_ip)
        max_per_account = self._max_per_account if self._max_per_account is not None else LOGIN_MAX_PER_ACCOUNT_AND_IP
        max_per_ip = self._max_per_ip if self._max_per_ip is not None else LOGIN_MAX_PER_IP
        retry_after = 0
        for key, limit in ((account_key, max_per_account), (ip_key, max_per_ip)):
            recent = self._recent(key, now)
            if len(recent) >= limit:
                wait = recent[0] + self._window - now
                retry_after = max(retry_after, math.ceil(wait), 1)
        if retry_after:
            return None, retry_after
        for key in (account_key, ip_key):
            self._attempts.setdefault(key, []).append(now)
        self._trim(now)
        return (account_key, ip_key, now), None

    def finish_success(self, reservation) -> None:
        """A correct login: forget the failures for this account and address, and give back this IP attempt."""
        account_key, ip_key, started = reservation
        self._attempts.pop(account_key, None)
        times = self._attempts.get(ip_key)
        if times and started in times:
            times.remove(started)
            if not times:
                self._attempts.pop(ip_key, None)


login_limiter = LoginRateLimiter()

# One limiter shared by every endpoint that sends an email (forgot-password and resend-verification), so switching
# between them does not give extra attempts: 3 per email address and 10 per client IP per hour in total.
email_limiter = LoginRateLimiter(
    window_seconds=EMAIL_WINDOW_SECONDS, max_per_account=EMAIL_MAX_PER_ADDRESS, max_per_ip=EMAIL_MAX_PER_IP,
    account_includes_ip=False,
)

register_limiter = LoginRateLimiter(
    window_seconds=REGISTER_WINDOW_SECONDS,
    max_per_account=REGISTER_MAX_PER_EMAIL,
    max_per_ip=REGISTER_MAX_PER_IP,
    account_includes_ip=False,
)


def _client_ip(request: Request) -> str:
    # Behind a reverse proxy this is the proxy's address unless uvicorn is run with --proxy-headers and a restricted
    # --forwarded-allow-ips. X-Forwarded-For is not read here because a client can fake it; the only exception is the
    # origin gate (app/core/origin_gate.py), which records it only for requests that carry Vercel's secret.
    gated_ip = getattr(request.state, "client_ip", None)
    if gated_ip:
        return gated_ip
    return request.client.host if request.client else "unknown"


def _enforce_email_limit(limiter: LoginRateLimiter, request: Request, email: str) -> None:
    """Counts this request against the email limits and refuses it with a 429 when over them."""
    reservation, retry_after = limiter.start_attempt(_client_ip(request), email)
    if reservation is None:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail=TOO_MANY_EMAILS,
            headers={"Retry-After": str(retry_after)},
        )


def _send_email_quietly(to_email: str, subject: str, html_body: str, what: str) -> None:
    """Runs after the response has been sent (as a background task), so a slow or failing email provider can neither
    delay the response nor change it. Failures are logged."""
    try:
        send_email(to_email, subject, html_body)
    except Exception:
        logger.exception("Could not send %s email", what)


def _verification_email_html(name: str, link: str) -> str:
    # The name comes from the user, so it is escaped before it goes into HTML.
    return f"""
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto;">
        <h2>Welcome to TrustWeave, {html.escape(name)}!</h2>
        <p>Your account has been created successfully.</p>
        <p>Please verify your email address by clicking the button below:</p>
        <a href="{html.escape(link, quote=True)}"
           style="display: inline-block; padding: 12px 24px;
                  background: #6c5ce7; color: white;
                  text-decoration: none; border-radius: 6px;">
            Verify Email Address
        </a>
        <p>This link expires in 30 minutes and can only be used once.</p>
        <p>If you did not create this account, please ignore this email.</p>
        <p>Regards,<br>TrustWeave Team</p>
    </div>
    """


def _cookie_secure(settings) -> bool:
    """HTTPS-only cookies are forced on in production; on http://localhost (development) they stay optional."""
    return bool(settings.session_cookie_secure or settings.app_env == "production")


def set_session_cookie(response: Response, token: str) -> None:
    settings = get_settings()
    response.set_cookie(
        key=settings.session_cookie_name,
        value=token,
        max_age=settings.session_duration_days * 24 * 60 * 60,
        httponly=True,
        secure=_cookie_secure(settings),
        samesite="lax",
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    settings = get_settings()
    response.delete_cookie(
        key=settings.session_cookie_name,
        path="/",
        httponly=True,
        secure=_cookie_secure(settings),
        samesite="lax",
    )


async def current_user(
    request: Request,
    session: AsyncSession = Depends(get_session),
) -> User:
    settings = get_settings()
    token = request.cookies.get(settings.session_cookie_name)

    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Not authenticated.")

    token_hash = hash_session_token(token)
    # A database or connection failure must become a normal HTTP error. An unhandled exception is answered outside
    # the CORS middleware, so the browser would only report a misleading CORS error.
    try:
        auth_session = await session.scalar(
            select(AuthSession).where(
                AuthSession.token_hash == token_hash,
                AuthSession.revoked_at.is_(None),
                AuthSession.expires_at > datetime.now(timezone.utc),
            )
        )

        if auth_session is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Session expired or invalid.")

        user = await session.scalar(
            select(User).where(User.id == auth_session.user_id, User.is_active.is_(True))
        )
    except (SQLAlchemyError, OSError) as error:
        logger.exception("Session lookup failed")
        reason = classify_db_error(error)
        if reason:
            mark_unavailable(reason)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Could not check your sign-in status. Please try again.",
        )
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail="Not authenticated.")

    await sec.touch_session(session, auth_session.id)
    return user


@router.post("/register", response_model=MessageResponse, status_code=status.HTTP_201_CREATED)
async def register(
    payload: RegisterRequest,
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    email = str(payload.email).lower()
    reservation, retry_after = register_limiter.start_attempt(
        _client_ip(request), email
    )

    if reservation is None:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many registration attempts. Please try again later.",
            headers={"Retry-After": str(retry_after)},
        )

    if await session.scalar(select(User.id).where(User.email == email)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=EMAIL_TAKEN)

    user = User(
        name=payload.name,
        email=email,
        password_hash=await hash_password(payload.password),
    )
    session.add(user)

    try:
        await session.flush()

        raw_token = await create_and_store_auth_token(
            session,
            user.id,
            PURPOSE_EMAIL_VERIFICATION,
        )

        await session.commit()

    except IntegrityError:
        await session.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, detail=EMAIL_TAKEN)

    settings = get_settings()
    verification_link = (
        f"{settings.frontend_url.rstrip('/')}/verify-email?token={raw_token}"
    )

    email_html = _verification_email_html(payload.name, verification_link)

    try:
        await run_in_threadpool(
            send_email,
            email,
            "Verify your TrustWeave account",
            email_html,
        )
    except Exception:
        logger.exception("Verification email sending failed")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Your account was created, but the verification email "
                "could not be sent. Please try again."
            ),
        )

    return MessageResponse(
        message="Account created successfully. Please check your email to verify your account."
    )


@router.post("/verify-email", response_model=MessageResponse)
async def verify_email(
    payload: EmailTokenRequest,
    session: AsyncSession = Depends(get_session),
):
    # Spend the token in one atomic step; only one request can ever succeed with a given link.
    user_id = await consume_auth_token(session, payload.token, PURPOSE_EMAIL_VERIFICATION)

    if user_id is None:
        # The link cannot be used now. If it belongs to an account that is already verified (for example the link was
        # clicked twice), say so instead of reporting an error.
        existing_token = await session.scalar(
            select(AuthToken).where(
                AuthToken.token_hash == hash_auth_token(payload.token),
                AuthToken.purpose == PURPOSE_EMAIL_VERIFICATION,
            )
        )
        if existing_token is not None:
            existing_user = await session.scalar(
                select(User).where(User.id == existing_token.user_id)
            )
            if existing_user is not None and existing_user.is_email_verified:
                return MessageResponse(message="Your email address is already verified.")

        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=INVALID_VERIFICATION_LINK,
        )

    user = await session.scalar(select(User).where(User.id == user_id))

    if user is None:
        await session.rollback()  # give the token back
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=INVALID_VERIFICATION_LINK,
        )

    if user.is_email_verified:
        await session.commit()
        return MessageResponse(message="Your email address is already verified.")

    user.is_email_verified = True
    await session.commit()

    return MessageResponse(
        message="Your email address has been verified successfully. You can now log in."
    )


@router.post("/resend-verification", response_model=MessageResponse)
async def resend_verification(
    payload: ForgotPasswordRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
):
    email = str(payload.email).lower()

    # Rate limit first, before looking at the database, so the answer cannot reveal whether the account exists.
    _enforce_email_limit(email_limiter, request, email)

    # The same message whatever happens, to prevent email enumeration.
    generic_message = (
        "If an unverified account exists with this email address, "
        "a new verification link will be sent."
    )

    user = await session.scalar(
        select(User).where(
            User.email == email,
            User.is_active.is_(True),
        )
    )
    if user is None or user.is_email_verified:
        return MessageResponse(message=generic_message)

    try:
        # Only the newest link works.
        await invalidate_unused_auth_tokens(session, user.id, PURPOSE_EMAIL_VERIFICATION)
        raw_token = await create_and_store_auth_token(session, user.id, PURPOSE_EMAIL_VERIFICATION)
        await session.commit()
    except Exception:
        await session.rollback()
        logger.exception("Could not create verification token")
        return MessageResponse(message=generic_message)

    settings = get_settings()
    verification_link = f"{settings.frontend_url.rstrip('/')}/verify-email?token={raw_token}"
    background_tasks.add_task(
        _send_email_quietly,
        email,
        "Verify your TrustWeave account",
        _verification_email_html(user.name, verification_link),
        "verification",
    )
    return MessageResponse(message=generic_message)


@router.post("/forgot-password", response_model=MessageResponse)
async def forgot_password(
    payload: ForgotPasswordRequest,
    request: Request,
    background_tasks: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
):
    email = str(payload.email).lower()

    # Rate limit first, before looking at the database, so the answer cannot reveal whether the account exists.
    _enforce_email_limit(email_limiter, request, email)

    user = await session.scalar(
        select(User).where(
            User.email == email,
            User.is_active.is_(True),
        )
    )

    # Always return the same message to prevent email enumeration.
    generic_message = (
        "If an account exists with this email address, "
        "a password reset link will be sent."
    )

    if user is None:
        return MessageResponse(message=generic_message)

    try:
        # Only the newest link works.
        await invalidate_unused_auth_tokens(session, user.id, PURPOSE_PASSWORD_RESET)
        raw_token = await create_and_store_auth_token(
            session,
            user.id,
            PURPOSE_PASSWORD_RESET,
        )
        await session.commit()
    except Exception:
        await session.rollback()
        logger.exception("Could not create password reset token")
        return MessageResponse(message=generic_message)

    settings = get_settings()
    reset_link = (
        f"{settings.frontend_url.rstrip('/')}/reset-password?token={raw_token}"
    )

    email_html = f"""
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: auto;">
        <h2>TrustWeave Password Reset</h2>
        <p>We received a request to reset your TrustWeave account password.</p>
        <a href="{reset_link}"
           style="display: inline-block; padding: 12px 24px;
                  background: #6c5ce7; color: white;
                  text-decoration: none; border-radius: 6px;">
            Reset Password
        </a>
        <p>This link expires in 15 minutes and can only be used once.</p>
        <p>If you did not request a password reset, you can ignore this email.</p>
        <p>Regards,<br>TrustWeave Team</p>
    </div>
    """

    # Sent after the response, so a known and an unknown address take about the same time to answer.
    background_tasks.add_task(
        _send_email_quietly,
        email,
        "Reset your TrustWeave password",
        email_html,
        "password reset",
    )

    return MessageResponse(message=generic_message)


@router.post("/reset-password", response_model=MessageResponse)
async def reset_password(
    payload: ResetPasswordRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
):
    # Spend the token in one atomic step; only one request can ever succeed with a given link.
    user_id = await consume_auth_token(session, payload.token, PURPOSE_PASSWORD_RESET)

    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired password reset link.",
        )

    user = await session.scalar(
        select(User).where(
            User.id == user_id,
            User.is_active.is_(True),
        )
    )

    if user is None:
        await session.rollback()  # give the token back
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired password reset link.",
        )

    now = datetime.now(timezone.utc)

    user.password_hash = await hash_password(payload.new_password)
    # The link was emailed to this address, so using it also proves the person controls the mailbox.
    user.is_email_verified = True

    # Invalidate other unused password reset tokens.
    await invalidate_unused_auth_tokens(session, user.id, PURPOSE_PASSWORD_RESET)

    # Revoke all existing login sessions.
    active_sessions = await session.scalars(
        select(AuthSession).where(
            AuthSession.user_id == user.id,
            AuthSession.revoked_at.is_(None),
        )
    )

    for auth_session in active_sessions:
        auth_session.revoked_at = now

    await sec.record_event(session, user.id, "password_reset", request)
    await session.commit()

    clear_session_cookie(response)

    return MessageResponse(
        message="Password reset successfully. Please log in with your new password."
    )


@router.post(
    "/login",
    response_model=AuthResponse | TwoFactorRequiredResponse,
)
async def login(
    payload: LoginRequest,
    request: Request,
    response: Response,
    background_tasks: BackgroundTasks,
    session: AsyncSession = Depends(get_session),
):
    email = str(payload.email).lower()

    # Rate limit first, so blocked attempts do not cost a password hash or a database lookup.
    reservation, retry_after = login_limiter.start_attempt(_client_ip(request), email)
    if reservation is None:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail=TOO_MANY_ATTEMPTS,
            headers={"Retry-After": str(retry_after)},
        )

    user = await session.scalar(select(User).where(User.email == email))

    password_ok = await verify_password(
        user.password_hash if user else DUMMY_HASH, payload.password
    )

    if user is None or not password_ok or not user.is_active:
        if user is not None and not password_ok:
            # Recorded after the response is sent, so the answer takes the same time whether or not the account
            # exists (no account enumeration through timing).
            background_tasks.add_task(
                sec.record_event_detached, user.id, "login_failed", (request.headers.get("user-agent") or "")[:300]
            )
        raise HTTPException(
            status.HTTP_401_UNAUTHORIZED,
            detail=BAD_CREDENTIALS,
        )
    if not user.is_email_verified:
        # The password was right, so this is not a failed guess: give the attempt back and show the 403 every time.
        login_limiter.finish_success(reservation)
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Please verify your email address before logging in.",
        )

    login_limiter.finish_success(reservation)
        # Check whether two-factor authentication is enabled.
    two_factor_record = await session.scalar(
        select(TwoFactorAuth).where(
            TwoFactorAuth.user_id == user.id,
            TwoFactorAuth.is_enabled.is_(True),
        )
    )

    if two_factor_record is not None:
        # Take a row lock on this user first, so simultaneous password logins for the same account run one after
        # the other: each one deletes the previous challenge and adds its own, and only the last one stays valid.
        await session.execute(
            select(User.id).where(User.id == user.id).with_for_update()
        )

        # Only the newest challenge works: remove every earlier challenge of this user (expired, used or still
        # unused), so repeated password logins cannot pile up fresh sets of code guesses.
        await session.execute(
            delete(LoginChallenge).where(LoginChallenge.user_id == user.id)
        )

        # Generate a random challenge token. Store only its SHA-256 hash.
        challenge_token = secrets.token_urlsafe(32)
        challenge = LoginChallenge(
            user_id=user.id,
            token_hash=hash_session_token(challenge_token),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
        )

        session.add(challenge)
        await session.commit()

        return TwoFactorRequiredResponse(
            challenge_token=challenge_token
        )

        # Remove expired and revoked sessions.
    await session.execute(
        delete(AuthSession).where(
            or_(
                AuthSession.expires_at <= datetime.now(timezone.utc),
                AuthSession.revoked_at.is_not(None),
            )
        )
    )
    await session.flush()

    token = create_session_token()
    auth_session = AuthSession(
        id=uuid.uuid4(),
        user_id=user.id,
        token_hash=hash_session_token(token),
        expires_at=session_expiry(),
    )
    session.add(auth_session)
    await sec.note_session(session, auth_session.id, request)
    await sec.record_event(session, user.id, "login_success", request)
    await session.commit()

    set_session_cookie(response, token)
    return AuthResponse(user=UserPublic.model_validate(user))


@router.get("/me", response_model=UserPublic)
async def me(user: User = Depends(current_user)):
    return UserPublic.model_validate(user)


@router.patch("/me", response_model=UserPublic)
async def update_me(
    payload: UpdateProfileRequest,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    if payload.name != user.name:
        user.name = payload.name
        await session.commit()
    return UserPublic.model_validate(user)



@router.get(
    "/notification-preferences",
    response_model=NotificationPreferencesResponse,
)
async def get_notification_preferences(
    user: User = Depends(current_user),
):
    return NotificationPreferencesResponse.model_validate(user)

@router.put(
    "/notification-preferences",
    response_model=NotificationPreferencesResponse,
)
async def update_notification_preferences(
    payload: NotificationPreferencesUpdate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    user.notify_verification_activity = payload.notify_verification_activity
    user.notify_product_announcements = payload.notify_product_announcements
    user.notify_weekly_summary = payload.notify_weekly_summary

    await session.commit()
    await session.refresh(user)

    return NotificationPreferencesResponse.model_validate(user)



@router.post("/change-password", response_model=MessageResponse)
async def change_password(
    payload: ChangePasswordRequest,
    request: Request,
    response: Response,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    password_ok = await verify_password(
        user.password_hash, payload.current_password
    )

    if not password_ok:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect.",
        )

    if payload.current_password == payload.new_password:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="New password must be different from the current password.",
        )

    user.password_hash = await hash_password(payload.new_password)

    await session.execute(
        update(AuthSession)
        .where(
            AuthSession.user_id == user.id,
            AuthSession.revoked_at.is_(None),
        )
        .values(revoked_at=datetime.now(timezone.utc))
    )

    await sec.record_event(session, user.id, "password_changed", request)
    await session.commit()

    clear_session_cookie(response)

    return MessageResponse(message="Password changed successfully. Please log in again.")


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
):
    settings = get_settings()
    token = request.cookies.get(settings.session_cookie_name)

    if token:
        auth_session = await session.scalar(
            select(AuthSession).where(
                AuthSession.token_hash == hash_session_token(token),
                AuthSession.revoked_at.is_(None),
            )
        )
        if auth_session is not None:
            auth_session.revoked_at = datetime.now(timezone.utc)
            await sec.record_event(session, auth_session.user_id, "logout", request)
            await session.commit()

    clear_session_cookie(response)
    response.status_code = status.HTTP_204_NO_CONTENT
    return response
