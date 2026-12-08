"""Profile picture of the logged-in user, stored in public.user_avatars (migration 012).

Every route requires a valid session (current_user) and only ever reads or writes the row of that user, so one
account can never see or change another account's picture.
"""

import io
import logging

from fastapi import APIRouter, Depends, File, HTTPException, Response, UploadFile, status
from PIL import Image
from sqlalchemy import delete, func
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import current_user
from app.core.database import get_session
from app.models.user import User
from app.models.user_avatar import UserAvatar

router = APIRouter(prefix="/api/auth/me", tags=["auth"])
logger = logging.getLogger(__name__)

MAX_AVATAR_BYTES = 5 * 1024 * 1024  # the same limit the Profile page shows
CONTENT_TYPES = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}
STORAGE_UNAVAILABLE = "Your profile photo could not be reached right now. Please try again."


def _detect_content_type(data: bytes) -> str | None:
    """The type is decided by the image bytes, never by the file name or the browser's label."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            image_format = image.format
            image.verify()
    except Exception:
        return None
    return CONTENT_TYPES.get(image_format)


@router.get("/avatar")
async def get_avatar(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    try:
        avatar = await session.get(UserAvatar, user.id)
    except SQLAlchemyError:
        logger.exception("Loading the profile photo failed")
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=STORAGE_UNAVAILABLE)

    if avatar is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No profile photo has been saved.")

    return Response(
        content=avatar.image,
        media_type=avatar.content_type,
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.put("/avatar", status_code=status.HTTP_204_NO_CONTENT)
async def put_avatar(
    file: UploadFile = File(...),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    try:
        data = await file.read(MAX_AVATAR_BYTES + 1)
    finally:
        await file.close()

    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="The photo is empty.")
    if len(data) > MAX_AVATAR_BYTES:
        raise HTTPException(413, detail="Photo must be smaller than 5 MB.")

    content_type = _detect_content_type(data)
    if content_type is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Please select a JPG, PNG or WebP image.")

    # One atomic insert-or-replace, so two saves at the same time cannot collide.
    statement = insert(UserAvatar).values(user_id=user.id, content_type=content_type, image=data)
    statement = statement.on_conflict_do_update(
        index_elements=[UserAvatar.user_id],
        set_={"content_type": content_type, "image": data, "updated_at": func.now()},
    )
    try:
        await session.execute(statement)
        await session.commit()
    except SQLAlchemyError:
        await session.rollback()
        logger.exception("Saving the profile photo failed")
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=STORAGE_UNAVAILABLE)

    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/avatar", status_code=status.HTTP_204_NO_CONTENT)
async def delete_avatar(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
):
    try:
        await session.execute(delete(UserAvatar).where(UserAvatar.user_id == user.id))
        await session.commit()
    except SQLAlchemyError:
        await session.rollback()
        logger.exception("Removing the profile photo failed")
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=STORAGE_UNAVAILABLE)

    return Response(status_code=status.HTTP_204_NO_CONTENT)
