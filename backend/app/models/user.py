import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, String, Text, func, text
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base


class User(Base):
    """
    Mirrors sql/001_create_users.sql. Keep the two in sync.
    Emails are always stored lowercase (enforced by a DB check constraint).
    """

    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(254), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    password_hash: Mapped[str] = mapped_column(Text)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=text("true"))
    # Added by migration 006. Accounts that existed then are verified; new accounts start unverified.
    is_email_verified: Mapped[bool] = mapped_column(Boolean, server_default=text("false"))
    notify_verification_activity: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )

    notify_product_announcements: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )

    notify_weekly_summary: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
