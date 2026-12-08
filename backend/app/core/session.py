
import hashlib
import secrets
from datetime import datetime, timedelta, timezone

from app.core.config import get_settings


def create_session_token() -> str:
    """Generate a cryptographically secure, random session token."""
    return secrets.token_urlsafe(32)


def hash_session_token(token: str) -> str:
    """Hash the token before storing it in the database."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def session_expiry() -> datetime:
    """Return the UTC expiry time for a new session."""
    settings = get_settings()
    return datetime.now(timezone.utc) + timedelta(
        days=settings.session_duration_days
    )
