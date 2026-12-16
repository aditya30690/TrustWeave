
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class PasskeyRegistrationOptionsRequest(BaseModel):
    """Optional choice of where the new passkey lives.

    "platform": this device's built-in authenticator (Windows Hello fingerprint/face/PIN, Touch ID / Face ID, Android
    screen lock), so the browser opens it directly instead of offering phones and security keys first.
    "cross-platform": a phone (QR code / nearby device) or a security key. None: let the browser offer everything.
    Only the location changes; user verification is required either way.
    """

    model_config = ConfigDict(extra="forbid")

    attachment: Literal["platform", "cross-platform"] | None = None


class PasskeyRegistrationVerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    credential: dict
    challenge_id: str = Field(min_length=43, max_length=43)


class PasskeyAuthenticationVerifyRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    credential: dict
    challenge_id: str = Field(min_length=1, max_length=256)


class PasskeyDeleteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    credential_id: str = Field(min_length=1, max_length=2048)


class PasskeyRenameRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    credential_id: str = Field(min_length=1, max_length=2048)
    name: str = Field(min_length=1, max_length=80)
