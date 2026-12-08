import logging
import uuid
from datetime import timezone
from typing import Annotated

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

# Reuse the existing session lookup, upload hashing and file-type list, so there is one place that decides who is
# logged in and one place that computes SHA-256. Nothing is copied.
from app.api.verification import ALLOWED_TYPES, _hash_upload, _optional_user_id
from app.core.config import get_settings
from app.core.database import get_session
from app.schemas.signatures import SignResponse, VerifyResponse
from app.services import signing

router = APIRouter(prefix="/api/signatures", tags=["signatures"])
logger = logging.getLogger(__name__)

# What each result says. None of them claims who made the file or that its content is true.
MESSAGES = {
    signing.VALID: (
        "The saved signature is valid and this file has the same SHA-256 as the signed record. This shows the file is "
        "identical to the one TrustWeave signed. It does not prove who created the file or that its content is true."
    ),
    signing.FILE_MODIFIED: (
        "The saved signature is valid, but this file is different from the file that was signed."
    ),
    signing.INVALID_SIGNATURE: (
        "The saved signature could not be validated, so this record cannot be relied on."
    ),
    signing.SIGNATURE_UNAVAILABLE: "This record has not been signed.",
}

NOT_FOUND = "Verification record not found."


# Fixed SQL text; every value is a bound parameter. Ownership is part of the WHERE clause, so a record that belongs to
# someone else (or to nobody) is simply not found.
_SELECT_RECORD = text("""
    SELECT id, filename, content_type, file_size_bytes, sha256
    FROM public.verification_records
    WHERE id = CAST(:record_id AS uuid)
      AND user_id = CAST(:user_id AS uuid)
""")

_SELECT_SIGNATURE = text("""
    SELECT s.record_id, s.algorithm, s.key_id, s.public_key, s.signature,
           s.payload, s.payload_version, s.signed_at
    FROM public.record_signatures AS s
    JOIN public.verification_records AS r ON r.id = s.record_id
    WHERE s.record_id = CAST(:record_id AS uuid)
      AND r.user_id = CAST(:user_id AS uuid)
""")

# A record is signed once. If two requests race, the unique record_id makes the second insert do nothing.
_INSERT_SIGNATURE = text("""
    INSERT INTO public.record_signatures (
        record_id, algorithm, key_id, public_key, signature,
        payload, payload_version, signed_at
    )
    VALUES (
        CAST(:record_id AS uuid), :algorithm, :key_id, :public_key, :signature,
        :payload, :payload_version, CAST(:signed_at AS timestamptz)
    )
    ON CONFLICT (record_id) DO NOTHING
    RETURNING record_id
""")


def _no_cache(response: Response) -> None:
    # Per-user data must never be cached by the browser or a proxy.
    response.headers["Cache-Control"] = "no-store"


def _clean_record_id(record_id: str) -> str:
    try:
        return str(uuid.UUID(record_id))
    except ValueError:
        raise HTTPException(
            status_code=422,  # a literal: the HTTP_422_* constant was renamed between Starlette versions
            detail="record_id is not a valid record identifier.",
        ) from None


async def _require_user(request: Request, session: AsyncSession) -> str:
    user_id = await _optional_user_id(request, session)
    if user_id is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Log in to sign or verify your records.",
            headers={"Cache-Control": "no-store"},
        )
    return user_id


async def _owned_record(session: AsyncSession, record_id: str, user_id: str):
    result = await session.execute(_SELECT_RECORD, {"record_id": record_id, "user_id": user_id})
    record = result.mappings().first()
    if record is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)
    return record


async def _stored_signature(session: AsyncSession, record_id: str, user_id: str):
    result = await session.execute(_SELECT_SIGNATURE, {"record_id": record_id, "user_id": user_id})
    return result.mappings().first()


def _signing_key() -> signing.SigningKey:
    """Loads the server's key from configuration. A missing or malformed key is a 503, never a silent new key."""
    secret = get_settings().signing_private_key
    try:
        return signing.load_signing_key(secret.get_secret_value() if secret is not None else None)
    except signing.SigningNotConfigured:
        logger.error("Digital signing was requested but SIGNING_PRIVATE_KEY is not set.")
        detail = "Digital signatures are not configured on this server."
    except signing.SigningKeyInvalid:
        logger.error("Digital signing was requested but SIGNING_PRIVATE_KEY is not a valid key.")
        detail = "Digital signatures are not available because the server's signing key is invalid."
    raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=detail)


def _utc_text(value) -> str:
    return value.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _sign_response(row, *, already_signed: bool) -> SignResponse:
    return SignResponse(
        record_id=str(row["record_id"]),
        already_signed=already_signed,
        algorithm=row["algorithm"],
        key_id=row["key_id"],
        public_key=row["public_key"],
        signed_at=_utc_text(row["signed_at"]),
        payload_version=row["payload_version"],
        payload=row["payload"],
        signature=row["signature"],
        message=(
            "This record was already signed, so its original signature is returned unchanged."
            if already_signed
            else "The record was signed. The signature covers the record's SHA-256, file name, size, content type and "
            "signing time. It does not prove who created the file or that its content is true."
        ),
    )


@router.post("/records/{record_id}/sign", response_model=SignResponse)
async def sign_record(
    record_id: str,
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
):
    """
    Signs the logged-in user's own fingerprint record with the server's Ed25519 key.

    A record can be signed once; signing it again returns the first signature unchanged. Records that belong to
    someone else, or to nobody (anonymous fingerprints), are reported as not found.
    """
    _no_cache(response)

    try:
        user_id = await _require_user(request, session)  # log in first, then look at the input
        record_id = _clean_record_id(record_id)
        record = await _owned_record(session, record_id, user_id)

        existing = await _stored_signature(session, record_id, user_id)
        if existing is not None:
            return _sign_response(existing, already_signed=True)

        sha256 = str(record["sha256"]).strip().lower()
        if not signing.is_sha256_hex(sha256):
            logger.error("Record %s has a fingerprint that is not a SHA-256 hex digest; not signing it.", record_id)
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This record's fingerprint is not a valid SHA-256 value, so it cannot be signed.",
            )

        key = _signing_key()
        signed_at = signing.utc_now()
        payload = signing.build_payload(
            record_id=str(record["id"]),
            sha256=sha256,
            filename=record["filename"],
            file_size_bytes=record["file_size_bytes"],
            content_type=record["content_type"],
            signed_at=signed_at,
        )
        signature = signing.sign_payload(key, payload)

        inserted = await session.execute(
            _INSERT_SIGNATURE,
            {
                "record_id": record_id,
                "algorithm": signing.ALGORITHM,
                "key_id": key.key_id,
                "public_key": key.public_key_b64,
                "signature": signature,
                "payload": payload,
                "payload_version": signing.PAYLOAD_VERSION,
                "signed_at": signed_at,
            },
        )
        won_the_insert = inserted.scalar_one_or_none() is not None
        await session.commit()

        row = await _stored_signature(session, record_id, user_id)
        if row is None:  # cannot happen unless the record vanished mid-request
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=NOT_FOUND)

        response.status_code = status.HTTP_201_CREATED if won_the_insert else status.HTTP_200_OK
        logger.info("Signed record %s with key %s.", record_id, key.key_id)
        return _sign_response(row, already_signed=not won_the_insert)

    except HTTPException:
        await session.rollback()
        raise
    except SQLAlchemyError:
        await session.rollback()
        logger.exception("Failed to sign verification record")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not sign the verification record. Has the signature migration (005) been applied?",
        )


@router.post("/records/{record_id}/verify", response_model=VerifyResponse)
async def verify_record_signature(
    record_id: str,
    request: Request,
    response: Response,
    file: Annotated[UploadFile, File()],
    session: Annotated[AsyncSession, Depends(get_session)],
):
    """
    Checks an uploaded file against the logged-in user's own signed record.

    VALID: the signature is genuine and the file has the signed SHA-256.
    FILE_MODIFIED: the signature is genuine, but the file's SHA-256 is different.
    INVALID_SIGNATURE: the saved signature could not be validated.
    SIGNATURE_UNAVAILABLE: the record has no signature.

    VALID shows the file is identical to what was signed. It says nothing about who created it or whether it is true.
    """
    _no_cache(response)

    try:
        user_id = await _require_user(request, session)  # log in first, then look at the input
        record_id = _clean_record_id(record_id)
        record = await _owned_record(session, record_id, user_id)

        content_type = (file.content_type or "").lower()
        if content_type not in ALLOWED_TYPES:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="Unsupported file type.",
            )

        uploaded_sha256, _ = await _hash_upload(file)
        row = await _stored_signature(session, record_id, user_id)

        if row is None:
            verdict, reason = signing.SIGNATURE_UNAVAILABLE, signing.REASON_NO_SIGNATURE
        else:
            verdict, reason = signing.evaluate(row, record, _signing_key(), uploaded_sha256)

        checked = verdict in (signing.VALID, signing.FILE_MODIFIED)
        return VerifyResponse(
            record_id=str(record["id"]),
            status=verdict,
            reason=reason,
            filename=record["filename"],
            algorithm=row["algorithm"] if row is not None else None,
            key_id=row["key_id"] if row is not None else None,
            signed_at=_utc_text(row["signed_at"]) if row is not None else None,
            signed_sha256=str(record["sha256"]).strip().lower() if checked else None,
            uploaded_sha256=uploaded_sha256,
            message=MESSAGES[verdict],
        )

    except HTTPException:
        await session.rollback()
        raise
    except SQLAlchemyError:
        await session.rollback()
        logger.exception("Failed to verify record signature")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not read the signature from the database. Has the signature migration (005) been applied?",
        )
    finally:
        await file.close()
