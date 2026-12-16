import json
import uuid
import base64
import secrets
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from webauthn import (
    generate_registration_options,
    verify_registration_response,
    generate_authentication_options,
    verify_authentication_response,
)
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import PublicKeyCredentialDescriptor
from webauthn.helpers import options_to_json
from webauthn.helpers.structs import (
    AuthenticatorAttachment,
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialHint,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.core.config import get_settings
from app.core.database import get_session
from app.api.auth import current_user, LoginRateLimiter, _client_ip
from app.models.user import User
from app.models.passkey_credential import PasskeyCredential
from app.models.webauthn_challenge import WebAuthnChallenge
from app.models.session import AuthSession
from app.core.session import (
    create_session_token,
    hash_session_token,
    session_expiry,
)
from app.api.auth import set_session_cookie
from app.services import security_events as sec
from app.schemas.passkey import (
    PasskeyRegistrationOptionsRequest,
    PasskeyRegistrationVerifyRequest,
    PasskeyAuthenticationVerifyRequest,
)


router = APIRouter(prefix="/api/auth/passkeys", tags=["passkeys"])

# How long the browser's passkey prompt stays open. Signing in with a phone (QR code / nearby device) often takes
# longer than a minute; every challenge still expires on the server after 5 minutes and can be used only once.
PASSKEY_PROMPT_TIMEOUT_MS = 180_000

HINTS = {
    "platform": [PublicKeyCredentialHint.CLIENT_DEVICE],
    "cross-platform": [PublicKeyCredentialHint.HYBRID, PublicKeyCredentialHint.SECURITY_KEY],
    None: [],
}
PASSKEY_WINDOW_SECONDS = 15 * 60
PASSKEY_MAX_PER_IP = 10

passkey_limiter = LoginRateLimiter(
    window_seconds=PASSKEY_WINDOW_SECONDS,
    max_per_account=PASSKEY_MAX_PER_IP,
    max_per_ip=PASSKEY_MAX_PER_IP,
    account_includes_ip=False,
)


@router.get("/health")
async def passkeys_health():
    return {"message": "Passkey router ready"}


@router.post("/register/options")
async def register_options(
    payload: PasskeyRegistrationOptionsRequest | None = None,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    settings = get_settings()
    attachment = payload.attachment if payload else None

    existing_credentials = (
        await session.scalars(
            select(PasskeyCredential).where(
                PasskeyCredential.user_id == user.id
            )
        )
    ).all()

    challenge_bytes = secrets.token_bytes(32)

    options = generate_registration_options(
        rp_id=settings.webauthn_rp_id,
        rp_name=settings.webauthn_rp_name,
        user_id=str(user.id).encode("utf-8"),
        user_name=user.email,
        user_display_name=user.name,
        challenge=challenge_bytes,
        timeout=PASSKEY_PROMPT_TIMEOUT_MS,
        # "This device" asks the built-in authenticator directly (Windows Hello, Touch ID, Android); "phone or
        # security key" asks for those. Hints are a browser UI preference only (WebAuthn Level 3).
        hints=HINTS[attachment],
        authenticator_selection=AuthenticatorSelectionCriteria(
            authenticator_attachment=AuthenticatorAttachment(attachment) if attachment else None,
            # Required, so every new passkey is discoverable: the login flow
            # below no longer lists credential IDs and relies on this.
            resident_key=ResidentKeyRequirement.REQUIRED,
            # Required (was "preferred"): sign-in requires user verification, so a passkey created without it
            # (fingerprint, face, PIN or screen lock) could never be used. Windows Hello, Android and iPhone passkeys
            # always verify the user. Without an attachment choice phones (QR / nearby device) are offered too.
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[
    PublicKeyCredentialDescriptor(id=credential.credential_id)
    for credential in existing_credentials
],
    )

    challenge_text = base64.urlsafe_b64encode(
        challenge_bytes
    ).decode("ascii").rstrip("=")

    session.add(
        WebAuthnChallenge(
            user_id=user.id,
            challenge=challenge_text,
            purpose="registration",
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
        )
    )

    await session.commit()

    return {
    "challenge_id": challenge_text,
    "options": json.loads(options_to_json(options)),
}


@router.post("/register/verify")
async def register_verify(
    payload: PasskeyRegistrationVerifyRequest,
    request: Request,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    settings = get_settings()
    now = datetime.now(timezone.utc)

    # Find and lock the registration challenge.
    challenge_record = await session.scalar(
        select(WebAuthnChallenge)
        .where(
            WebAuthnChallenge.challenge == payload.challenge_id,
            WebAuthnChallenge.user_id == user.id,
            WebAuthnChallenge.purpose == "registration",
            WebAuthnChallenge.used_at.is_(None),
            WebAuthnChallenge.expires_at > now,
        )
        .with_for_update()
    )

    if not challenge_record:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid, expired, or already used registration challenge.",
        )

    # Decode the expected challenge.
    expected_challenge = base64.urlsafe_b64decode(
        payload.challenge_id + "=" * (-len(payload.challenge_id) % 4)
    )

    # Verify the authenticator response cryptographically.
    try:
        verification = verify_registration_response(
            credential=payload.credential,
            expected_challenge=expected_challenge,
            expected_rp_id=settings.webauthn_rp_id,
            expected_origin=settings.webauthn_origin,
            require_user_verification=True,
        )
    except WebAuthnException:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Passkey registration verification failed.",
        )

    # Prevent duplicate credential registration.
    existing = await session.scalar(
        select(PasskeyCredential).where(
            PasskeyCredential.credential_id == verification.credential_id
        )
    )

    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This passkey is already registered.",
        )

    # Save the verified credential.
    credential = PasskeyCredential(
        user_id=user.id,
        credential_id=verification.credential_id,
        public_key=verification.credential_public_key,
        sign_count=verification.sign_count,
        transports=(
            payload.credential.get("response", {}).get("transports", [])
        ),
        device_type=verification.credential_device_type.value,
        backed_up=verification.credential_backed_up,
        name="My Passkey",
    )

    await session.execute(
    update(WebAuthnChallenge)
    .where(WebAuthnChallenge.id == challenge_record.id)
    .values(
        used_at=func.greatest(
            func.clock_timestamp(),
            WebAuthnChallenge.created_at,
        )
    )
)
    session.add(credential)

    await sec.record_event(session, user.id, "passkey_added", request)
    await session.commit()

    return {
        "message": "Passkey registered successfully.",
        "credential_id": base64.urlsafe_b64encode(
            verification.credential_id
        ).decode("ascii").rstrip("="),
        "device_type": verification.credential_device_type.value,
        "backed_up": verification.credential_backed_up,
    }


@router.post("/authenticate/options")
async def authenticate_options(
    request: Request,
    session: AsyncSession = Depends(get_session),
):
    reservation, retry_after = passkey_limiter.start_attempt(
        _client_ip(request), "passkey-authentication"
    )

    if reservation is None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many passkey attempts. Please try again later.",
            headers={"Retry-After": str(retry_after)},
        )
    settings = get_settings()

    # Discoverable-credential login. This public endpoint must not reveal any
    # credential ID, so it reads no credentials and sends an empty allow list.
    # The browser then offers the visitor's own passkeys for this site, and
    # /authenticate/verify finds the account from the passkey that was used.
    options = generate_authentication_options(
        rp_id=settings.webauthn_rp_id,
        user_verification=UserVerificationRequirement.REQUIRED,
        timeout=PASSKEY_PROMPT_TIMEOUT_MS,
    )

    challenge_text = base64.urlsafe_b64encode(
    options.challenge
).decode("ascii").rstrip("=")

    session.add(
        WebAuthnChallenge(
            user_id=None,
            challenge=challenge_text,
            purpose="authentication",
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
        )
    )

    await session.commit()

    options_json = json.loads(options_to_json(options))
    # An explicit empty list (not a missing key) means "any passkey for this
    # site", and keeps front-end code that reads allowCredentials working.
    options_json["allowCredentials"] = []

    return {
        "challenge_id": challenge_text,
        "options": options_json,
    }


def _user_handle_matches(credential: dict, owner_id) -> bool:
    """A discoverable credential reports the user handle that was given to the
    authenticator at registration. When it is present it must identify the
    account that owns this credential. It may be missing (for example with an
    allow list), and then there is nothing to compare."""
    response = credential.get("response")
    handle_text = response.get("userHandle") if isinstance(response, dict) else None
    if not handle_text:
        return True
    try:
        handle = base64.urlsafe_b64decode(handle_text + "=" * (-len(handle_text) % 4))
    except (TypeError, ValueError):
        return False
    # Registration uses the text form of the user id. The 16-byte form is also
    # accepted for passkeys registered by earlier builds.
    return handle in (str(owner_id).encode("utf-8"), owner_id.bytes)


@router.post("/authenticate/verify")
async def authenticate_verify(
    payload: PasskeyAuthenticationVerifyRequest,
    request: Request,
    response: Response,
    session: AsyncSession = Depends(get_session),
):
    reservation, retry_after = passkey_limiter.start_attempt(
        _client_ip(request), "passkey-authentication"
    )

    if reservation is None:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many passkey attempts. Please try again later.",
            headers={"Retry-After": str(retry_after)},
        )
    settings = get_settings()
    now = datetime.now(timezone.utc)

    # Find and lock the authentication challenge.
    challenge_record = await session.scalar(
        select(WebAuthnChallenge)
        .where(
            WebAuthnChallenge.challenge == payload.challenge_id,
            WebAuthnChallenge.purpose == "authentication",
            WebAuthnChallenge.used_at.is_(None),
            WebAuthnChallenge.expires_at > now,
        )
        .with_for_update()
    )

    if not challenge_record:
        raise HTTPException(
            status_code=400,
            detail="Invalid or expired authentication challenge.",
        )

    # Find the registered passkey.
    credential_id = base64.urlsafe_b64decode(
        payload.credential["id"] + "=" * (
            -len(payload.credential["id"]) % 4
        )
    )

    passkey = await session.scalar(
        select(PasskeyCredential).where(
            PasskeyCredential.credential_id == credential_id
        )
    )

    if not passkey:
        raise HTTPException(
            status_code=401,
            detail="Passkey not recognized.",
        )

    # Verify the authenticator response.
    expected_challenge = base64.urlsafe_b64decode(
        payload.challenge_id + "=" * (
            -len(payload.challenge_id) % 4
        )
    )

    try:
        verification = verify_authentication_response(
            credential=payload.credential,
            expected_challenge=expected_challenge,
            expected_rp_id=settings.webauthn_rp_id,
            expected_origin=settings.webauthn_origin,
            credential_public_key=passkey.public_key,
            credential_current_sign_count=passkey.sign_count,
            require_user_verification=True,
        )
    except WebAuthnException:
        raise HTTPException(
            status_code=400,
            detail="Passkey authentication failed.",
        )

    if not _user_handle_matches(payload.credential, passkey.user_id):
        raise HTTPException(
            status_code=400,
            detail="Passkey authentication failed.",
        )

    # Load the account belonging to this passkey.
    user = await session.scalar(
        select(User).where(User.id == passkey.user_id)
    )

    if not user or not user.is_active or not user.is_email_verified:
        raise HTTPException(
            status_code=401,
            detail="This account cannot log in.",
        )

    # Update the credential and consume the challenge.
    passkey.sign_count = verification.new_sign_count
    passkey.last_used_at = now
    await session.execute(
    update(WebAuthnChallenge)
    .where(WebAuthnChallenge.id == challenge_record.id)
    .values(
        used_at=func.greatest(
            func.clock_timestamp(),
            WebAuthnChallenge.created_at,
        )
    )
)

    # Create the normal TrustWeave login session.
    token = create_session_token()

    auth_session = AuthSession(
        id=uuid.uuid4(),
        user_id=user.id,
        token_hash=hash_session_token(token),
        expires_at=session_expiry(),
    )

    session.add(auth_session)
    await sec.note_session(session, auth_session.id, request)
    await sec.record_event(session, user.id, "login_passkey", request)
    await session.commit()

    set_session_cookie(response, token)

    return {
        "message": "Passkey authentication successful.",
        "user": {
            "id": str(user.id),
            "email": user.email,
            "name": user.name,
        },
    }






# ----------------------------------------------------------------------------------------- list and remove passkeys
@router.get("")
async def list_passkeys(user: User = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """The signed-in user's passkeys: name, type and dates only (never key material)."""
    rows = (
        await session.execute(
            select(PasskeyCredential).where(PasskeyCredential.user_id == user.id).order_by(PasskeyCredential.created_at.desc())
        )
    ).scalars().all()
    return {
        "passkeys": [
            {
                "id": str(row.id),
                "name": row.name or "Passkey",
                "device_type": row.device_type,
                "backed_up": bool(row.backed_up),
                "created_at": row.created_at.isoformat() if row.created_at else None,
                "last_used_at": row.last_used_at.isoformat() if row.last_used_at else None,
            }
            for row in rows
        ]
    }


@router.delete("/{passkey_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_passkey(
    passkey_id: str,
    request: Request,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    """Removes one of the signed-in user's passkeys. Another user's passkey is reported as not found."""
    import uuid as _uuid

    try:
        target = _uuid.UUID(passkey_id)
    except ValueError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Passkey not found.")
    row = await session.scalar(
        select(PasskeyCredential).where(PasskeyCredential.id == target, PasskeyCredential.user_id == user.id)
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Passkey not found.")
    await session.delete(row)
    await sec.record_event(session, user.id, "passkey_removed", request)
    await session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
