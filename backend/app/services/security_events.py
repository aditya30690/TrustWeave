"""
Security Center helpers: audit events, session details and re-authentication.

Everything that writes the new tables of migration 013 runs inside a savepoint and swallows errors: if the migration
has not been applied yet (or the database hiccups), sign-in and every other request work exactly as before; only the
new history is missing. Nothing here stores passwords, raw tokens, secrets or recovery codes.
"""
import hashlib
import hmac
import json
import logging
import re
import secrets
import time
from datetime import datetime, timezone

import pyotp
from fastapi import HTTPException, Request, status
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import decrypt_totp_secret, verify_password

logger = logging.getLogger(__name__)

EVENT_RETENTION_DAYS = 180
SESSION_TOUCH_SECONDS = 300  # "last active" is updated at most every 5 minutes per session

# Every event type the app records, with the label shown to the user.
EVENT_LABELS = {
    "login_success": "Signed in with password",
    "login_2fa_success": "Signed in with password and two-factor code",
    "login_recovery_code": "Signed in with a recovery code",
    "login_passkey": "Signed in with a passkey",
    "login_failed": "Failed sign-in attempt (wrong password)",
    "logout": "Signed out",
    "password_changed": "Password changed",
    "password_reset": "Password reset by e-mail link",
    "2fa_enabled": "Two-factor authentication turned on",
    "2fa_disabled": "Two-factor authentication turned off",
    "recovery_codes_generated": "New recovery codes created",
    "passkey_added": "Passkey added",
    "passkey_removed": "Passkey removed",
    "session_revoked": "A session was signed out",
    "sessions_revoked_others": "All other sessions were signed out",
    "sessions_revoked_all": "Signed out everywhere",
    "data_exported": "Account data exported",
}


# ----------------------------------------------------------------------------------------------- device label
def device_label(user_agent: str | None) -> str:
    """A short, human-readable 'Browser on OS' from a User-Agent string. Nothing else is derived from it."""
    ua = user_agent or ""
    if not ua:
        return "Unknown device"
    browser = "Browser"
    for pattern, name in (
        (r"Edg/", "Edge"), (r"OPR/|Opera", "Opera"), (r"SamsungBrowser", "Samsung Internet"),
        (r"Firefox/", "Firefox"), (r"Chrome/|CriOS", "Chrome"), (r"Safari/", "Safari"),
        (r"python-httpx|testclient", "Test client"), (r"curl/", "curl"),
    ):
        if re.search(pattern, ua):
            browser = name
            break
    system = ""
    for pattern, name in (
        (r"Windows", "Windows"), (r"iPhone|iPad|iPod", "iOS"), (r"Android", "Android"),
        (r"Mac OS X|Macintosh", "macOS"), (r"CrOS", "ChromeOS"), (r"Linux", "Linux"),
    ):
        if re.search(pattern, ua):
            system = name
            break
    return f"{browser} on {system}" if system else browser


def _user_agent(request: Request | None) -> str | None:
    if request is None:
        return None
    value = request.headers.get("user-agent")
    return value[:300] if value else None


# ----------------------------------------------------------------------------------------------- writing
async def record_event(
    session: AsyncSession,
    user_id,
    event_type: str,
    request: Request | None = None,
    details: dict | None = None,
) -> bool:
    """Adds one audit event in a savepoint. Returns False (and changes nothing else) if it could not be stored."""
    try:
        async with session.begin_nested():
            await session.execute(
                text(
                    "INSERT INTO public.security_events (user_id, event_type, user_agent, details) "
                    "VALUES (CAST(:user_id AS uuid), :event_type, :user_agent, CAST(:details AS jsonb))"
                ),
                {
                    "user_id": str(user_id),
                    "event_type": event_type[:64],
                    "user_agent": _user_agent(request),
                    "details": json.dumps(details or {}),
                },
            )
        return True
    except Exception as error:  # noqa: BLE001 - the audit log must never break the action it records
        logger.warning("Security event %s not recorded (%s)", event_type, type(error).__name__)
        return False


async def record_event_detached(user_id, event_type: str, user_agent: str | None) -> None:
    """For background tasks (after the response was sent): own short session, never raises."""
    from app.core.database import async_session_factory

    try:
        async with async_session_factory() as own:
            await own.execute(
                text(
                    "INSERT INTO public.security_events (user_id, event_type, user_agent) "
                    "VALUES (CAST(:user_id AS uuid), :event_type, :user_agent)"
                ),
                {"user_id": str(user_id), "event_type": event_type[:64], "user_agent": (user_agent or None)},
            )
            await own.commit()
    except Exception as error:  # noqa: BLE001
        logger.warning("Security event %s not recorded (%s)", event_type, type(error).__name__)


async def note_session(session: AsyncSession, session_id, request: Request | None) -> None:
    """Stores the browser label and 'last active' time of a session (savepoint, never raises)."""
    try:
        async with session.begin_nested():
            await session.execute(
                text(
                    "UPDATE public.auth_sessions SET user_agent = :ua, last_used_at = now() "
                    "WHERE id = CAST(:id AS uuid)"
                ),
                {"ua": _user_agent(request), "id": str(session_id)},
            )
    except Exception as error:  # noqa: BLE001
        logger.debug("Session details not stored (%s)", type(error).__name__)
        return
    _mark_touched(session_id)


_last_touch: dict[str, float] = {}


def _mark_touched(session_id) -> None:
    """'last active' was just written for this session: the next request does not need to write it again."""
    if len(_last_touch) > 10000:
        _last_touch.clear()
    _last_touch[str(session_id)] = time.monotonic()


async def note_login(session: AsyncSession, session_id, user_id, event_type: str, request: Request | None = None) -> bool:
    """note_session + record_event for a new login in ONE statement inside ONE savepoint.

    The database is far from the server (about 150 ms per round trip), and the two separate savepoints cost seven
    round trips; this costs three. Same rows, same values, still best-effort (never breaks the login). If the
    combined statement fails, the two separate writes are tried exactly as before."""
    ua = _user_agent(request)
    try:
        async with session.begin_nested():
            await session.execute(
                text(
                    "WITH noted AS (UPDATE public.auth_sessions SET user_agent = :ua, last_used_at = now() "
                    "WHERE id = CAST(:session_id AS uuid)) "
                    "INSERT INTO public.security_events (user_id, event_type, user_agent, details) "
                    "VALUES (CAST(:user_id AS uuid), :event_type, :ua, CAST(:details AS jsonb))"
                ),
                {"ua": ua, "session_id": str(session_id), "user_id": str(user_id), "event_type": event_type[:64],
                 "details": "{}"},
            )
    except Exception as error:  # noqa: BLE001 - fall back to the separate best-effort writes
        logger.debug("Combined login note failed (%s); writing separately", type(error).__name__)
        await note_session(session, session_id, request)
        return await record_event(session, user_id, event_type, request)
    _mark_touched(session_id)
    return True


async def touch_session(session: AsyncSession, session_id) -> None:
    """Updates 'last active' at most once every 5 minutes per session (per process). Never raises."""
    key = str(session_id)
    now = time.monotonic()
    if now - _last_touch.get(key, -1e9) < SESSION_TOUCH_SECONDS:
        return
    _last_touch[key] = now
    if len(_last_touch) > 10000:
        _last_touch.clear()
    try:
        async with session.begin_nested():
            await session.execute(
                text("UPDATE public.auth_sessions SET last_used_at = now() WHERE id = CAST(:id AS uuid)"),
                {"id": key},
            )
        await session.commit()
    except Exception as error:  # noqa: BLE001
        logger.debug("Session last-active not updated (%s)", type(error).__name__)


# ----------------------------------------------------------------------------------------------- recovery codes
RECOVERY_CODE_COUNT = 10


def new_recovery_codes() -> list[str]:
    """Ten single-use codes like 'k7m2-x9qp-4tdw' (about 60 bits each)."""
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    return ["-".join("".join(secrets.choice(alphabet) for _ in range(4)) for _ in range(3)) for _ in range(RECOVERY_CODE_COUNT)]


def normalise_recovery_code(code: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (code or "").lower())


def hash_recovery_code(code: str) -> str:
    return hashlib.sha256(normalise_recovery_code(code).encode()).hexdigest()


async def store_recovery_codes(session: AsyncSession, user_id, codes: list[str]) -> None:
    """Replaces the user's recovery codes with these (hashes only). Raises if the table does not exist yet."""
    await session.execute(text("DELETE FROM public.totp_recovery_codes WHERE user_id = CAST(:u AS uuid)"), {"u": str(user_id)})
    for code in codes:
        await session.execute(
            text("INSERT INTO public.totp_recovery_codes (user_id, code_hash) VALUES (CAST(:u AS uuid), :h)"),
            {"u": str(user_id), "h": hash_recovery_code(code)},
        )


async def consume_recovery_code(session: AsyncSession, user_id, code: str) -> bool:
    """Marks a matching unused code as used. True only if one was found (single use, compared by hash)."""
    if len(normalise_recovery_code(code)) != 12:
        return False
    try:
        async with session.begin_nested():
            result = await session.execute(
                text(
                    "UPDATE public.totp_recovery_codes SET used_at = now() "
                    "WHERE user_id = CAST(:u AS uuid) AND code_hash = :h AND used_at IS NULL RETURNING id"
                ),
                {"u": str(user_id), "h": hash_recovery_code(code)},
            )
            return result.first() is not None
    except Exception as error:  # noqa: BLE001 - table missing: no recovery codes exist
        logger.warning("Recovery code check unavailable (%s)", type(error).__name__)
        return False


async def unused_recovery_code_count(session: AsyncSession, user_id) -> int | None:
    try:
        async with session.begin_nested():
            result = await session.execute(
                text("SELECT count(*) FROM public.totp_recovery_codes WHERE user_id = CAST(:u AS uuid) AND used_at IS NULL"),
                {"u": str(user_id)},
            )
            return int(result.scalar() or 0)
    except Exception:  # noqa: BLE001
        return None


# ----------------------------------------------------------------------------------------------- re-authentication
async def require_reauthentication(session: AsyncSession, user, password: str | None, code: str | None) -> None:
    """
    For sensitive actions (turning off 2FA, exporting or deleting the account, signing out everywhere): the current
    password, and when two-factor authentication is on, a current authenticator code or an unused recovery code.
    Raises 403 with a generic message otherwise. Callers rate-limit attempts.
    """
    from app.models.two_factor_auth import TwoFactorAuth

    if not password or not await verify_password(user.password_hash, password):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Your password is not correct.")

    record = await session.scalar(
        select(TwoFactorAuth).where(TwoFactorAuth.user_id == user.id, TwoFactorAuth.is_enabled.is_(True))
    )
    if record is None:
        return
    code = (code or "").strip()
    if not code:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Enter a code from your authenticator app or a recovery code.")
    if re.fullmatch(r"\d{6}", code):
        totp = pyotp.TOTP(decrypt_totp_secret(record.secret_encrypted))
        step_now = int(datetime.now(timezone.utc).timestamp()) // totp.interval
        for step in (step_now - 1, step_now, step_now + 1):
            if hmac.compare_digest(totp.at(step * totp.interval), code) and (
                record.last_totp_step is None or step > record.last_totp_step
            ):
                record.last_totp_step = step  # the same code cannot be used twice
                return
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="That authenticator code is not valid.")
    if await consume_recovery_code(session, user.id, code):
        return
    raise HTTPException(status.HTTP_403_FORBIDDEN, detail="That recovery code is not valid or was already used.")
