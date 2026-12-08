
import hashlib
import secrets
from datetime import datetime, timedelta, timezone


EMAIL_VERIFICATION_EXPIRY_MINUTES = 30
PASSWORD_RESET_EXPIRY_MINUTES = 15


def create_auth_token() -> str:
    """Generate a cryptographically secure random token."""
    return secrets.token_urlsafe(32)


def hash_auth_token(token: str) -> str:
    """Return the SHA-256 hex digest; never store the raw token."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def auth_token_expiry(purpose: str) -> datetime:
    """Return the expiry time for the selected token purpose."""
    now = datetime.now(timezone.utc)

    if purpose == "email_verification":
        return now + timedelta(minutes=EMAIL_VERIFICATION_EXPIRY_MINUTES)

    if purpose == "password_reset":
        return now + timedelta(minutes=PASSWORD_RESET_EXPIRY_MINUTES)

    raise ValueError("Invalid authentication token purpose.")
