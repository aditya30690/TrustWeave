
import hashlib
import hmac
import json
import logging
import re
from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.database import get_session

router = APIRouter(prefix="/api/verification", tags=["verification"])
logger = logging.getLogger(__name__)

MAX_FILE_BYTES = 50 * 1024 * 1024
READ_CHUNK_BYTES = 1024 * 1024

ALLOWED_TYPES = {
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "video/mp4",
    "video/webm",
    "audio/mpeg",
    "audio/wav",
    "audio/ogg",
    "application/pdf",
}


async def _optional_user_id(request: Request, session: AsyncSession) -> str | None:
    """
    Returns the id of the logged-in user, or None for an anonymous request.

    The cookie holds a random token; only its SHA-256 hash is stored in
    auth_sessions. A session counts only if it is not revoked, not expired,
    and the user is still active. A missing, malformed or unknown cookie
    simply means "anonymous" - this never raises 401.
    """
    token = request.cookies.get(get_settings().session_cookie_name)
    if not token or len(token) > 256:
        return None

    token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
    result = await session.execute(
        text("""
            SELECT s.user_id
            FROM public.auth_sessions AS s
            JOIN public.users AS u ON u.id = s.user_id
            WHERE s.token_hash = :token_hash
              AND s.revoked_at IS NULL
              AND s.expires_at > now()
              AND u.is_active
        """),
        {"token_hash": token_hash},
    )
    user_id = result.scalar_one_or_none()
    return str(user_id) if user_id is not None else None


def _clean_filename(raw: str | None) -> str:
    """Keep only the base name, drop control characters, cap at 255 chars."""
    name = (raw or "").replace("\\", "/").split("/")[-1]
    name = "".join(ch for ch in name if ch.isprintable()).strip()
    return name[:255] or "unnamed-file"


async def _hash_upload(file: UploadFile) -> tuple[str, int]:
    """
    Reads the upload in chunks and returns (sha256_hex, size_in_bytes).
    Raises 413 if the file is over the size limit and 400 if it is empty.
    """
    digest = hashlib.sha256()
    total_bytes = 0

    while chunk := await file.read(READ_CHUNK_BYTES):
        total_bytes += len(chunk)

        if total_bytes > MAX_FILE_BYTES:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="File exceeds the 50 MB limit.",
            )

        digest.update(chunk)

    if total_bytes == 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The uploaded file is empty.",
        )

    return digest.hexdigest(), total_bytes


# The two INSERT statements below are fixed text (no user input is ever
# formatted into them); all values are bound parameters.
#
# Anonymous uploads use the original statement that does not mention
# user_id at all, so they keep working even if migration 002 has not been
# applied yet. Only logged-in uploads need verification_records.user_id.
_INSERT_RECORD_ANONYMOUS = text("""
    INSERT INTO public.verification_records (
        filename,
        content_type,
        file_size_bytes,
        sha256,
        analysis_status
    )
    VALUES (
        :filename,
        :content_type,
        :file_size_bytes,
        :sha256,
        'fingerprint_generated'
    )
    RETURNING
        id,
        filename,
        content_type,
        file_size_bytes,
        sha256,
        analysis_status,
        created_at
""")

_INSERT_RECORD_OWNED = text("""
    INSERT INTO public.verification_records (
        user_id,
        filename,
        content_type,
        file_size_bytes,
        sha256,
        analysis_status
    )
    VALUES (
        CAST(:user_id AS uuid),
        :filename,
        :content_type,
        :file_size_bytes,
        :sha256,
        'fingerprint_generated'
    )
    RETURNING
        id,
        filename,
        content_type,
        file_size_bytes,
        sha256,
        analysis_status,
        created_at
""")

# History row: only user_id and verification_record_id are supplied; id and
# created_at are left to their column defaults. The NOT EXISTS guard stops a
# second history row for the same user and record.
_INSERT_HISTORY = text("""
    INSERT INTO public.verification_history (user_id, verification_record_id)
    SELECT CAST(:user_id AS uuid), CAST(:record_id AS uuid)
    WHERE NOT EXISTS (
        SELECT 1 FROM public.verification_history
        WHERE user_id = CAST(:user_id AS uuid)
          AND verification_record_id = CAST(:record_id AS uuid)
    )
""")


@router.post("/analyze", status_code=status.HTTP_201_CREATED)
async def analyze_file(
    request: Request,
    file: Annotated[UploadFile, File()],
    session: Annotated[AsyncSession, Depends(get_session)],
):
    content_type = (file.content_type or "").lower()

    if content_type not in ALLOWED_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Unsupported file type.",
        )

    filename = _clean_filename(file.filename)

    try:
        sha256, total_bytes = await _hash_upload(file)

        # None for anonymous uploads -> the record stays unowned (user_id NULL).
        user_id = await _optional_user_id(request, session)

        params = {
            "filename": filename,
            "content_type": content_type,
            "file_size_bytes": total_bytes,
            "sha256": sha256,
        }

        if user_id is None:
            result = await session.execute(_INSERT_RECORD_ANONYMOUS, params)
        else:
            result = await session.execute(
                _INSERT_RECORD_OWNED, {**params, "user_id": user_id}
            )

        record = result.mappings().one()

        # Logged-in users also get a history row, written in the same
        # transaction as the record, so either both are saved or neither.
        if user_id is not None:
            await session.execute(
                _INSERT_HISTORY,
                {"user_id": user_id, "record_id": str(record["id"])},
            )

        await session.commit()

        return {
            "id": str(record["id"]),
            "filename": record["filename"],
            "content_type": record["content_type"],
            "file_size_bytes": record["file_size_bytes"],
            "sha256": record["sha256"],
            "analysis_status": record["analysis_status"],
            "ai_prediction": None,
            "ai_confidence": None,
            "risk_level": None,
            "trust_score": None,
            "provenance_status": "saved",
            # True only when a valid session owns this record; anonymous
            # fingerprints are saved but not linked to any account.
            "saved_to_history": user_id is not None,
            "created_at": record["created_at"].isoformat(),
            "message": (
                "Fingerprint generated and verification metadata saved. "
                "AI authenticity analysis is not connected yet."
            ),
        }

    except HTTPException:
        await session.rollback()
        raise
    except (SQLAlchemyError, OSError):
        await session.rollback()
        logger.exception("Failed to save verification record")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not save the verification record to the database.",
        )
    finally:
        await file.close()


_INSERT_COMPARISON = text("""
    INSERT INTO public.verification_comparisons (
        user_id, record_id, record_filename, uploaded_filename,
        uploaded_content_type, uploaded_size_bytes, uploaded_sha256,
        original_sha256, result_status
    )
    VALUES (
        CAST(:user_id AS uuid), CAST(:record_id AS uuid), :record_filename,
        :uploaded_filename, :uploaded_content_type, :uploaded_size_bytes,
        :uploaded_sha256, :original_sha256, :result_status
    )
    RETURNING id
""")

HISTORY_DEFAULT_LIMIT = 50
HISTORY_MAX_LIMIT = 100


@router.get("/history")
async def get_history(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    limit: Annotated[int, Query(ge=1, le=HISTORY_MAX_LIMIT)] = HISTORY_DEFAULT_LIMIT,
):
    """
    Returns the logged-in user's saved fingerprints, comparison reports and image reports,
    newest first, as one list. Each item has a `kind`.

    The user comes only from the session cookie, never from the request, and
    every query filters on that user_id, so other users' records (and
    unowned legacy records) are never returned. Only metadata is stored or
    returned: the uploaded files' contents are not kept.
    """
    # Per-user data must never be cached by the browser or a proxy.
    response.headers["Cache-Control"] = "no-store"

    try:
        user_id = await _optional_user_id(request, session)
        if user_id is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Log in to view your saved history.",
                # An exception response does not carry the header set above.
                headers={"Cache-Control": "no-store"},
            )

        result = await session.execute(
            text("""
                SELECT id, filename, content_type, file_size_bytes, sha256,
                       analysis_status, created_at
                FROM public.verification_records
                WHERE user_id = CAST(:user_id AS uuid)
                ORDER BY created_at DESC, id DESC
                LIMIT :limit
            """),
            {"user_id": user_id, "limit": limit},
        )
        items = [
            {
                "kind": "fingerprint",
                "id": str(row["id"]),
                "filename": row["filename"],
                "content_type": row["content_type"],
                "file_size_bytes": row["file_size_bytes"],
                "sha256": row["sha256"],
                "analysis_status": row["analysis_status"],
                "created_at": row["created_at"],
            }
            for row in result.mappings().all()
        ]

        # Comparison reports live in a table added by migration 003. If it
        # has not been created yet, the fingerprints are still returned and
        # the response says the reports are unavailable.
        comparisons_available = True
        try:
            result = await session.execute(
                text("""
                    SELECT id, record_id, record_filename, uploaded_filename,
                           uploaded_content_type, uploaded_size_bytes,
                           uploaded_sha256, original_sha256, result_status,
                           created_at
                    FROM public.verification_comparisons
                    WHERE user_id = CAST(:user_id AS uuid)
                    ORDER BY created_at DESC, id DESC
                    LIMIT :limit
                """),
                {"user_id": user_id, "limit": limit},
            )
            items += [
                {
                    "kind": "comparison",
                    "id": str(row["id"]),
                    "record_id": str(row["record_id"]) if row["record_id"] else None,
                    "record_filename": row["record_filename"],
                    "filename": row["uploaded_filename"],
                    "content_type": row["uploaded_content_type"],
                    "file_size_bytes": row["uploaded_size_bytes"],
                    "sha256": row["uploaded_sha256"],
                    "original_sha256": row["original_sha256"],
                    "result_status": row["result_status"],
                    "created_at": row["created_at"],
                }
                for row in result.mappings().all()
            ]
        except SQLAlchemyError:
            await session.rollback()
            comparisons_available = False
            logger.exception("Could not read comparison reports (migration 003 applied?)")

        # Image analysis reports live in a table added by migration 004. Same
        # rule: if it is missing, everything else is still returned.
        image_reports_available = True
        try:
            result = await session.execute(
                text("""
                    SELECT id, report_type, filename, content_type, file_size_bytes,
                           sha256, other_filename, other_sha256, details, created_at
                    FROM public.image_analysis_reports
                    WHERE user_id = CAST(:user_id AS uuid)
                    ORDER BY created_at DESC, id DESC
                    LIMIT :limit
                """),
                {"user_id": user_id, "limit": limit},
            )
            for row in result.mappings().all():
                details = row["details"]
                if isinstance(details, str):
                    details = json.loads(details)
                items.append(
                    {
                        "kind": "image_report",
                        "id": str(row["id"]),
                        "report_type": row["report_type"],
                        "filename": row["filename"],
                        "content_type": row["content_type"],
                        "file_size_bytes": row["file_size_bytes"],
                        "sha256": row["sha256"],
                        "other_filename": row["other_filename"],
                        "other_sha256": row["other_sha256"],
                        "details": details,
                        "created_at": row["created_at"],
                    }
                )
        except SQLAlchemyError:
            await session.rollback()
            image_reports_available = False
            logger.exception("Could not read image reports (migration 004 applied?)")

        items.sort(key=lambda item: (item["created_at"], item["id"]), reverse=True)
        items = items[:limit]
        for item in items:
            item["created_at"] = item["created_at"].isoformat()

        return {
            "count": len(items),
            "comparisons_available": comparisons_available,
            "image_reports_available": image_reports_available,
            "items": items,
        }

    except HTTPException:
        await session.rollback()
        raise
    except SQLAlchemyError:
        await session.rollback()
        logger.exception("Failed to load verification history")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not load your saved history.",
        )


# Record IDs are accepted as short text and matched with CAST(id AS text),
# so this works whatever type the `id` column has (uuid or integer).
RECORD_ID_PATTERN = re.compile(r"^[A-Za-z0-9-]{1,64}$")


@router.post("/compare")
async def compare_file(
    request: Request,
    record_id: Annotated[str, Form()],
    file: Annotated[UploadFile, File()],
    session: Annotated[AsyncSession, Depends(get_session)],
):
    """
    Re-hashes an uploaded file and compares it with the SHA-256 saved
    for an earlier verification record.

    MATCH means the bytes are identical to the file that was fingerprinted.
    It does NOT prove the file is authentic or human-made. MISMATCH means
    the bytes differ in some way.

    Open to everyone for unowned records (legacy and anonymous fingerprints).
    A record owned by a user can only be compared by that user; anyone else
    gets the same 404 as for a record that does not exist. When a logged-in
    user compares, the report is saved to their history.
    """
    record_id = record_id.strip()
    if not RECORD_ID_PATTERN.fullmatch(record_id):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="record_id is not a valid record identifier.",
        )

    content_type = (file.content_type or "").lower()
    if content_type not in ALLOWED_TYPES:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Unsupported file type.",
        )

    try:
        # Read-only lookup, done before hashing so a bad ID fails fast.
        result = await session.execute(
            text("""
                SELECT id, filename, sha256, user_id
                FROM public.verification_records
                WHERE CAST(id AS text) = :record_id
            """),
            {"record_id": record_id},
        )
        record = result.mappings().first()

        user_id = await _optional_user_id(request, session)
        owner_id = str(record["user_id"]) if record and record["user_id"] else None

        # A private record looks exactly like a missing one to everyone else.
        if record is None or (owner_id is not None and owner_id != user_id):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Verification record not found.",
            )

        uploaded_sha256, uploaded_size = await _hash_upload(file)
        original_sha256 = str(record["sha256"]).strip().lower()

        # Constant-time comparison of the two hex digests.
        is_match = hmac.compare_digest(
            original_sha256.encode("ascii"),
            uploaded_sha256.encode("ascii"),
        )

        # Save the report for logged-in users. It runs in a savepoint, so if
        # saving fails (for example migration 003 is not applied) the
        # comparison result is still returned and reported as not saved.
        comparison_id = None
        if user_id is not None:
            try:
                async with session.begin_nested():
                    saved = await session.execute(
                        _INSERT_COMPARISON,
                        {
                            "user_id": user_id,
                            "record_id": str(record["id"]),
                            "record_filename": record["filename"],
                            "uploaded_filename": _clean_filename(file.filename),
                            "uploaded_content_type": content_type,
                            "uploaded_size_bytes": uploaded_size,
                            "uploaded_sha256": uploaded_sha256,
                            "original_sha256": original_sha256,
                            "result_status": "MATCH" if is_match else "MISMATCH",
                        },
                    )
                    comparison_id = str(saved.scalar_one())
                await session.commit()
            except SQLAlchemyError:
                comparison_id = None
                logger.exception("Could not save comparison report")

        return {
            "record_id": str(record["id"]),
            "filename": record["filename"],
            "saved_to_history": comparison_id is not None,
            "comparison_id": comparison_id,
            "original_sha256": original_sha256,
            "uploaded_sha256": uploaded_sha256,
            "uploaded_file_size_bytes": uploaded_size,
            "match": is_match,
            "status": "MATCH" if is_match else "MISMATCH",
            "message": (
                "The uploaded file is byte-for-byte identical to the file "
                "fingerprinted in this record. This shows integrity only; "
                "it does not prove the file is authentic."
                if is_match
                else "The uploaded file differs from the file fingerprinted "
                "in this record."
            ),
        }

    except HTTPException:
        await session.rollback()
        raise
    except (SQLAlchemyError, OSError):
        await session.rollback()
        logger.exception("Failed to compare against verification record")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Could not read the verification record from the database.",
        )
    finally:
        await file.close()
