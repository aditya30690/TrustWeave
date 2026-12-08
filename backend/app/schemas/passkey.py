
from pydantic import BaseModel, ConfigDict, Field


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
