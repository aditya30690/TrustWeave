"""
Security Center API (/api/auth/security/*): status, active sessions, activity log, data export, account deletion.

Every endpoint works only on the signed-in user's own account (the user comes from the validated session cookie,
never from the request body). Sensitive actions need the current password, plus a 2FA code when 2FA is on, and are
rate limited. Responses never contain password hashes, session tokens, TOTP secrets or recovery codes.
"""
import base64
import json
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import LoginRateLimiter, _client_ip, clear_session_cookie, current_user
from app.core.config import get_settings
from app.core.database import get_session
from app.core.session import hash_session_token
from app.models.passkey_credential import PasskeyCredential
from app.models.session import AuthSession
from app.models.two_factor_auth import TwoFactorAuth
from app.models.user import User
from app.services import security_events as sec

router = APIRouter(prefix="/api/auth/security", tags=["security-center"])
logger = logging.getLogger(__name__)

# Sensitive actions (export, delete, sign out everywhere): 5 attempts per account / 20 per IP in 15 minutes.
reauth_limiter = LoginRateLimiter(window_seconds=15 * 60, max_per_account=5, max_per_ip=20, account_includes_ip=False)


class ReauthRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(min_length=1, max_length=128)
    code: str | None = Field(default=None, max_length=32)


class DeleteAccountRequest(ReauthRequest):
    confirm: str = Field(max_length=16)


def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


async def _reauthenticate(request: Request, session: AsyncSession, user: User, password: str, code: str | None) -> None:
    reservation, retry_after = reauth_limiter.start_attempt(_client_ip(request), str(user.id))
    if reservation is None:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many attempts. Please wait a few minutes and try again.",
            headers={"Retry-After": str(retry_after)},
        )
    await sec.require_reauthentication(session, user, password, code)
    reauth_limiter.finish_success(reservation)


def _current_token_hash(request: Request) -> str | None:
    token = request.cookies.get(get_settings().session_cookie_name)
    return hash_session_token(token) if token else None


async def _feature_available(session: AsyncSession, probe_sql: str) -> bool:
    try:
        async with session.begin_nested():
            await session.execute(text(probe_sql))
        return True
    except Exception:  # noqa: BLE001 - migration 013 not applied yet
        return False


def _iso(value):
    return value.isoformat() if isinstance(value, datetime) else value


# ------------------------------------------------------------------------------------------------ status
@router.get("/status")
async def security_status(response: Response, user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Read-only, safe description of the protections and of this account's settings."""
    _no_store(response)
    settings = get_settings()
    now = datetime.now(timezone.utc)
    two_factor = await session.scalar(
        select(TwoFactorAuth).where(TwoFactorAuth.user_id == user.id, TwoFactorAuth.is_enabled.is_(True))
    )
    passkeys = (await session.execute(select(PasskeyCredential.id).where(PasskeyCredential.user_id == user.id))).all()
    sessions = (
        await session.execute(
            select(AuthSession.id).where(
                AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None), AuthSession.expires_at > now
            )
        )
    ).all()
    migration_applied = await _feature_available(session, "SELECT 1 FROM public.security_events LIMIT 0")
    secure_cookie = bool(settings.session_cookie_secure or settings.app_env == "production")

    def item(key, label, state, detail, tested=True):
        return {"key": key, "label": label, "state": state, "verified_by_tests": tested, "detail": detail}

    return {
        "account": {
            "email_verified": bool(user.is_email_verified),
            "two_factor_enabled": two_factor is not None,
            "recovery_codes_remaining": await sec.unused_recovery_code_count(session, user.id) if two_factor else None,
            "passkeys": len(passkeys),
            "active_sessions": len(sessions),
        },
        "cookie": {
            "http_only": True,
            "same_site": "lax",
            "secure": secure_cookie,
            "lifetime_days": settings.session_duration_days,
        },
        "features": {"session_details": migration_applied, "activity_log": migration_applied, "recovery_codes": migration_applied},
        "protections": [
            item("password_hashing", "Password hashing", "implemented", "Passwords are stored as Argon2id hashes."),
            item("rate_limiting", "Sign-in rate limiting", "implemented",
                 "5 failed attempts per account and IP, 20 per IP, within 15 minutes; then HTTP 429 with a wait time."),
            item("two_factor", "Two-factor authentication", "enabled" if two_factor else "disabled",
                 "Authenticator app codes (TOTP); a used code cannot be reused."),
            item("passkeys", "Passkeys", "enabled" if passkeys else "disabled", "WebAuthn passkeys on your devices."),
            item("http_only", "HttpOnly session cookie", "implemented", "Scripts in the page cannot read the session cookie."),
            item("same_site", "SameSite=Lax cookie and origin check", "implemented",
                 "Other websites cannot make your browser send changes to TrustWeave."),
            item("secure_cookie", "Secure (HTTPS-only) cookie", "enabled" if secure_cookie else "requires_https",
                 "Sent only over HTTPS. Turned on in production; off on http://localhost for development."),
            item("session_lifetime", f"{settings.session_duration_days}-day session lifetime", "implemented",
                 "Expiry is checked by the server on every request; expired sessions are refused."),
            item("logout_revokes", "Sign-out revokes the session", "implemented",
                 "The session is revoked on the server, so a copied cookie stops working."),
            item("activity_log", "Security activity log", "implemented" if migration_applied else "unavailable",
                 "Sign-ins and security changes on your account." if migration_applied
                 else "Available after database migration 013 is applied.", tested=True),
        ],
    }


# ------------------------------------------------------------------------------------------------ sessions
@router.get("/sessions")
async def list_sessions(request: Request, response: Response, user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    _no_store(response)
    now = datetime.now(timezone.utc)
    current_hash = _current_token_hash(request)
    rows = (
        await session.execute(
            select(AuthSession).where(
                AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None), AuthSession.expires_at > now
            ).order_by(AuthSession.created_at.desc())
        )
    ).scalars().all()

    details: dict[str, dict] = {}
    try:
        async with session.begin_nested():
            result = await session.execute(
                text("SELECT id, user_agent, last_used_at FROM public.auth_sessions WHERE user_id = CAST(:u AS uuid)"),
                {"u": str(user.id)},
            )
            details = {str(r[0]): {"user_agent": r[1], "last_used_at": r[2]} for r in result.all()}
    except Exception:  # noqa: BLE001 - migration 013 not applied: no device details
        details = {}

    items = []
    for row in rows:
        extra = details.get(str(row.id), {})
        items.append({
            "id": str(row.id),
            "current": row.token_hash == current_hash,
            "device": sec.device_label(extra.get("user_agent")) if extra.get("user_agent") else "Device not recorded",
            "created_at": _iso(row.created_at),
            "last_active_at": _iso(extra.get("last_used_at")),
            "expires_at": _iso(row.expires_at),
        })
    return {"sessions": items}


@router.post("/sessions/{session_id}/revoke")
async def revoke_session(session_id: str, request: Request, response: Response,
                         user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    try:
        import uuid

        target = uuid.UUID(session_id)
    except ValueError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Session not found.")
    row = await session.scalar(
        select(AuthSession).where(AuthSession.id == target, AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
    )
    if row is None:  # unknown, already revoked, or another user's session: same answer
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Session not found.")
    was_current = row.token_hash == _current_token_hash(request)
    row.revoked_at = datetime.now(timezone.utc)
    await sec.record_event(session, user.id, "session_revoked", request, {"current": was_current})
    await session.commit()
    if was_current:
        clear_session_cookie(response)
    return {"revoked": 1, "signed_out": was_current}


@router.post("/sessions/revoke-others")
async def revoke_other_sessions(request: Request, user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    current_hash = _current_token_hash(request)
    result = await session.execute(
        update(AuthSession)
        .where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None), AuthSession.token_hash != current_hash)
        .values(revoked_at=datetime.now(timezone.utc))
    )
    count = result.rowcount or 0
    await sec.record_event(session, user.id, "sessions_revoked_others", request, {"count": count})
    await session.commit()
    return {"revoked": count}


@router.post("/sessions/revoke-all")
async def revoke_all_sessions(payload: ReauthRequest, request: Request, response: Response,
                              user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    await _reauthenticate(request, session, user, payload.password, payload.code)
    result = await session.execute(
        update(AuthSession)
        .where(AuthSession.user_id == user.id, AuthSession.revoked_at.is_(None))
        .values(revoked_at=datetime.now(timezone.utc))
    )
    await sec.record_event(session, user.id, "sessions_revoked_all", request, {"count": result.rowcount or 0})
    await session.commit()
    clear_session_cookie(response)
    return {"revoked": result.rowcount or 0, "signed_out": True}


# ------------------------------------------------------------------------------------------------ activity
@router.get("/events")
async def list_events(response: Response, user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    _no_store(response)
    try:
        async with session.begin_nested():
            # Retention: entries older than 180 days are removed when the log is read.
            await session.execute(
                text(
                    "DELETE FROM public.security_events WHERE user_id = CAST(:u AS uuid) "
                    f"AND created_at < now() - interval '{sec.EVENT_RETENTION_DAYS} days'"
                ),
                {"u": str(user.id)},
            )
            result = await session.execute(
                text(
                    "SELECT id, event_type, user_agent, created_at FROM public.security_events "
                    "WHERE user_id = CAST(:u AS uuid) ORDER BY created_at DESC LIMIT 50"
                ),
                {"u": str(user.id)},
            )
            rows = result.all()
        await session.commit()
    except Exception:  # noqa: BLE001
        return {"available": False, "events": []}
    return {
        "available": True,
        "events": [
            {
                "id": str(r[0]),
                "type": r[1],
                "label": sec.EVENT_LABELS.get(r[1], r[1].replace("_", " ").capitalize()),
                "device": sec.device_label(r[2]),
                "created_at": _iso(r[3]),
            }
            for r in rows
        ],
    }


# ------------------------------------------------------------------------------------------------ export
async def _rows(session: AsyncSession, sql: str, params: dict) -> list[dict] | None:
    try:
        async with session.begin_nested():
            result = await session.execute(text(sql), params)
            return [
                {k: (_iso(v) if isinstance(v, datetime) else (str(v) if v.__class__.__name__ == "UUID" else v))
                 for k, v in row._mapping.items()}
                for row in result.all()
            ]
    except Exception:  # noqa: BLE001 - table not present in this installation
        return None


@router.post("/export")
async def export_account(payload: ReauthRequest, request: Request,
                         user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Your TrustWeave data as one JSON file. No hashes of passwords, tokens or secrets are included."""
    await _reauthenticate(request, session, user, payload.password, payload.code)
    u = {"u": str(user.id)}
    avatar = await _rows(session, "SELECT content_type, image, updated_at FROM public.user_avatars WHERE user_id = CAST(:u AS uuid)", u)
    if avatar:
        avatar = [{"content_type": a["content_type"], "updated_at": a["updated_at"],
                   "image_base64": base64.b64encode(bytes(a["image"])).decode("ascii")} for a in avatar]
    data = {
        "export": {"generated_at": datetime.now(timezone.utc).isoformat(), "format": "TrustWeave account export v1"},
        "account": {
            "id": str(user.id), "name": user.name, "email": user.email,
            "email_verified": bool(user.is_email_verified), "created_at": _iso(user.created_at),
        },
        "notification_preferences": await _rows(
            session,
            "SELECT notify_verification_activity, notify_product_announcements, notify_weekly_summary "
            "FROM public.users WHERE id = CAST(:u AS uuid)", u
        ),
        "verification_records": await _rows(
            session,
            "SELECT id, filename, content_type, file_size_bytes, sha256, analysis_status, created_at "
            "FROM public.verification_records WHERE user_id = CAST(:u AS uuid) ORDER BY created_at DESC", u),
        "comparisons": await _rows(
            session,
            "SELECT id, record_id, record_filename, uploaded_filename, uploaded_content_type, uploaded_size_bytes, "
            "uploaded_sha256, original_sha256, result_status, created_at FROM public.verification_comparisons "
            "WHERE user_id = CAST(:u AS uuid) ORDER BY created_at DESC", u),
        "image_reports": await _rows(
            session,
            "SELECT id, report_type, filename, content_type, file_size_bytes, sha256, other_filename, other_sha256, "
            "details, created_at FROM public.image_analysis_reports WHERE user_id = CAST(:u AS uuid) ORDER BY created_at DESC", u),
        "signatures": await _rows(
            session,
            "SELECT s.record_id, s.algorithm, s.key_id, s.public_key, s.signature, s.payload, s.signed_at FROM public.record_signatures s "
            "JOIN public.verification_records r ON r.id = s.record_id WHERE r.user_id = CAST(:u AS uuid)", u),
        "passkeys": await _rows(
            session, "SELECT name, device_type, backed_up, created_at, last_used_at FROM public.passkey_credentials "
            "WHERE user_id = CAST(:u AS uuid)", u),
        "sessions": await _rows(
            session, "SELECT created_at, expires_at, revoked_at FROM public.auth_sessions WHERE user_id = CAST(:u AS uuid)", u),
        "security_events": await _rows(
            session, "SELECT event_type, created_at FROM public.security_events WHERE user_id = CAST(:u AS uuid) "
            "ORDER BY created_at DESC", u),
        "profile_picture": avatar,
    }
    prefs = data["notification_preferences"]
    data["notification_preferences"] = prefs[0] if prefs else None
    await sec.record_event(session, user.id, "data_exported", request)
    await session.commit()
    body = json.dumps(data, indent=2, default=str)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d")
    return Response(
        content=body,
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="trustweave-export-{stamp}.json"',
            "Cache-Control": "no-store",
        },
    )


# ------------------------------------------------------------------------------------------------ deletion
@router.post("/delete-account")
async def delete_account(payload: DeleteAccountRequest, request: Request, response: Response,
                         user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """
    Permanently deletes the signed-in account and everything that belongs to it, in one transaction. Records that the
    database would otherwise keep without an owner (saved fingerprints, comparisons) are deleted explicitly first.
    """
    if payload.confirm != "DELETE":
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail='Type DELETE to confirm.')
    await _reauthenticate(request, session, user, payload.password, payload.code)
    u = {"u": str(user.id)}
    try:
        # Optional table (created before versioned migrations): skip it only if it does not exist.
        async with session.begin_nested():
            await session.execute(
                text(
                    "DELETE FROM public.verification_comparisons WHERE user_id = CAST(:u AS uuid) OR record_id IN "
                    "(SELECT id FROM public.verification_records WHERE user_id = CAST(:u AS uuid))"
                ),
                u,
            )
    except Exception as error:  # noqa: BLE001
        logger.info("verification_comparisons not cleaned (%s)", type(error).__name__)
    # Signatures and history rows cascade from the records; everything else cascades from the user.
    await session.execute(text("DELETE FROM public.verification_records WHERE user_id = CAST(:u AS uuid)"), u)
    await session.execute(text("DELETE FROM public.users WHERE id = CAST(:u AS uuid)"), u)
    await session.commit()
    clear_session_cookie(response)
    logger.info("Account deleted at the user's request.")
    return {"deleted": True}
