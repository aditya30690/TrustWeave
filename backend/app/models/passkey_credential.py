
import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    LargeBinary,
    String,
    Text,
    func,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.models.base import Base
from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    JSON,
    LargeBinary,
    String,
    Text,
    func,
)


class PasskeyCredential(Base):
    """
    Mirrors migration 007: stores a user's public WebAuthn credential data.
    The authenticator's private key is never stored on the server.
    """

    __tablename__ = "passkey_credentials"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)

    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE")
    )

    credential_id: Mapped[bytes] = mapped_column(
        LargeBinary, unique=True, nullable=False
    )

    public_key: Mapped[bytes] = mapped_column(
        LargeBinary, nullable=False
    )

    sign_count: Mapped[int] = mapped_column(
        BigInteger, default=0, nullable=False
    )

    transports: Mapped[list[str]] = mapped_column(
    ARRAY(Text()).with_variant(JSON(), "sqlite"),
    default=list,
    nullable=False,
)

    device_type: Mapped[str] = mapped_column(String(20), nullable=False)

    backed_up: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False
    )

    name: Mapped[str | None] = mapped_column(String(80), nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    last_used_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
