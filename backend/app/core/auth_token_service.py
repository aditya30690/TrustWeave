from datetime import datetime, timezone

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth_tokens import (
    create_auth_token,
    hash_auth_token,
    auth_token_expiry,
)
from app.models.auth_token import AuthToken


async def create_and_store_auth_token(
    session: AsyncSession,
    user_id,
    purpose: str,
) -> str:
    raw_token = create_auth_token()

    auth_token = AuthToken(
        user_id=user_id,
        purpose=purpose,
        token_hash=hash_auth_token(raw_token),
        expires_at=auth_token_expiry(purpose),
    )

    session.add(auth_token)
    await session.flush()

    return raw_token


async def find_valid_auth_token(
    session: AsyncSession,
    raw_token: str,
    purpose: str,
):
    token_hash = hash_auth_token(raw_token)

    result = await session.execute(
        select(AuthToken).where(
            AuthToken.token_hash == token_hash,
            AuthToken.purpose == purpose,
            AuthToken.used_at.is_(None),
            AuthToken.expires_at > datetime.now(timezone.utc),
        )
    )

    return result.scalar_one_or_none()


async def consume_auth_token(
    session: AsyncSession,
    raw_token: str,
    purpose: str,
):
    """
    Atomically spends a token. Returns the user_id it belongs to, or None if the token is unknown, already used,
    expired or for another purpose.

    The check and the "used" mark are ONE statement, so when two requests arrive with the same token at the same
    moment, the database lets exactly one of them through. (find_valid_auth_token followed by setting used_at cannot
    promise that.) The caller must commit to keep the token spent, or roll back to give it back.

    used_at is set from the database clock, because the table requires used_at >= created_at and created_at is also
    the database's clock. The application's own clock could be a little behind it.
    """
    result = await session.execute(
        update(AuthToken)
        .where(
            AuthToken.token_hash == hash_auth_token(raw_token),
            AuthToken.purpose == purpose,
            AuthToken.used_at.is_(None),
            AuthToken.expires_at > datetime.now(timezone.utc),
        )
        .values(used_at=func.now())
        .returning(AuthToken.user_id)
        .execution_options(synchronize_session=False)
    )
    return result.scalar_one_or_none()


async def invalidate_unused_auth_tokens(
    session: AsyncSession,
    user_id,
    purpose: str,
) -> None:
    """
    Spends every unused token of this purpose for this user, so that only the token issued next can be used.
    Runs in the caller's transaction (the caller commits).
    """
    await session.execute(
        update(AuthToken)
        .where(
            AuthToken.user_id == user_id,
            AuthToken.purpose == purpose,
            AuthToken.used_at.is_(None),
        )
        .values(used_at=func.now())
        .execution_options(synchronize_session=False)
    )
