import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class LoginChallenge(Base):
    """
    Mirrors sql/010_login_challenges_and_totp_replay.sql. Keep the two in sync.
    A short-lived, single-use challenge that is created after a correct password for an account with two-factor
    authentication enabled. The login session is created only after the authenticator code has been checked.
    Only the SHA-256 hash of the challenge token is stored, never the token. A challenge is usable only while used_at
    is NULL and expires_at is in the future.
    """

    __tablename__ = "login_challenges"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    token_hash: Mapped[str] = mapped_column(Text, unique=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    failed_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
