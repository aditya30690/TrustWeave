import re
import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


class RegisterRequest(BaseModel):
    # Unknown fields (e.g. "role") are rejected, not silently ignored.
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=2, max_length=80)
    email: EmailStr
    password: str = Field(min_length=10, max_length=128)

    @field_validator("name", mode="before")
    @classmethod
    def tidy_name(cls, value):
        # Trim and collapse whitespace. Passwords are never altered.
        if isinstance(value, str):
            return " ".join(value.split())
        return value

    @field_validator("name")
    @classmethod
    def name_is_printable(cls, value: str) -> str:
        if not value.isprintable():
            raise ValueError("Name contains unsupported characters.")
        return value

    @field_validator("email")
    @classmethod
    def email_fits_column(cls, value: str) -> str:
        if len(value) > 254:
            raise ValueError("Email address is too long.")
        return value

    @field_validator("password")
    @classmethod
    def password_policy(cls, value: str) -> str:
        # Same rule as the Register page: letters AND numbers.
        if not re.search(r"[A-Za-z]", value) or not re.search(r"\d", value):
            raise ValueError("Password must include both letters and numbers.")
        return value


class LoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    # No password policy at login (older accounts may predate a rule change).
    # The max length just bounds the work done per request.
    password: str = Field(min_length=1, max_length=128)


class ChangePasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str = Field(min_length=1, max_length=128)
    new_password: str = Field(min_length=10, max_length=128)

    @field_validator("new_password")
    @classmethod
    def password_policy(cls, value: str) -> str:
        if not re.search(r"[A-Za-z]", value) or not re.search(r"\d", value):
            raise ValueError("Password must include both letters and numbers.")
        return value



class UserPublic(BaseModel):
    """What the API may reveal about a user. Never includes password_hash."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    email: str
    created_at: datetime
    is_email_verified: bool


class AuthResponse(BaseModel):
    user: UserPublic

class TwoFactorRequiredResponse(BaseModel):
    two_factor_required: bool = True
    challenge_token: str

class EmailTokenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=20, max_length=256)


class ForgotPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr


class ResetPasswordRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(min_length=20, max_length=256)
    new_password: str = Field(min_length=10, max_length=128)

    @field_validator("new_password")
    @classmethod
    def password_policy(cls, value: str) -> str:
        if not re.search(r"[A-Za-z]", value) or not re.search(r"\d", value):
            raise ValueError("Password must include both letters and numbers.")
        return value


class UpdateProfileRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=2, max_length=80)

    @field_validator("name", mode="before")
    @classmethod
    def tidy_name(cls, value):
        if isinstance(value, str):
            return " ".join(value.split())
        return value

    @field_validator("name")
    @classmethod
    def name_is_printable(cls, value: str) -> str:
        if not value.isprintable():
            raise ValueError("Name contains unsupported characters.")
        return value


class MessageResponse(BaseModel):
    message: str

class TOTPSetupResponse(BaseModel):
    secret: str
    provisioning_uri: str
    qr_code: str


class TOTPLoginRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    challenge_token: str = Field(min_length=20, max_length=256)
    code: str = Field(min_length=6, max_length=6)

    @field_validator("code")
    @classmethod
    def validate_code(cls, value: str) -> str:
        if not value.isdigit():
            raise ValueError("TOTP code must contain exactly 6 digits.")
        return value

class TOTPVerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=6, max_length=6)

    @field_validator("code")
    @classmethod
    def validate_code(cls, value: str) -> str:
        if not value.isdigit():
            raise ValueError("TOTP code must contain exactly 6 digits.")
        return value


class TOTPStatusResponse(BaseModel):
    enabled: bool
    # Returned once, right after two-factor authentication is turned on (or codes are regenerated). Never stored.
    recovery_codes: list[str] | None = None