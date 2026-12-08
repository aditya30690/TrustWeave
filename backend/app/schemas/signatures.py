"""Response shapes for the digital-signature endpoints (/api/signatures).

There is deliberately no score, percentage or confidence field here: a signature check has exactly four outcomes.
"""

from typing import Literal

from pydantic import BaseModel

SignatureStatus = Literal["VALID", "FILE_MODIFIED", "INVALID_SIGNATURE", "SIGNATURE_UNAVAILABLE"]
SignatureReason = Literal[
    "SHA256_MATCH",
    "SHA256_DIFFERS",
    "NO_SIGNATURE",
    "SIGNATURE_MISMATCH",
    "UNTRUSTED_KEY",
    "UNSUPPORTED_ALGORITHM",
    "UNSUPPORTED_PAYLOAD",
    "RECORD_CHANGED_AFTER_SIGNING",
]


class SignResponse(BaseModel):
    record_id: str
    already_signed: bool  # True when the record had been signed before; nothing was signed again
    algorithm: str
    key_id: str
    public_key: str  # base64 of the 32 raw public-key bytes
    signed_at: str  # UTC time the server recorded when it signed
    payload_version: str
    payload: str  # the exact canonical text that was signed
    signature: str  # base64
    message: str


class VerifyResponse(BaseModel):
    record_id: str
    status: SignatureStatus
    reason: SignatureReason
    filename: str  # the record's file name, as saved
    algorithm: str | None  # None when the record has no signature
    key_id: str | None
    signed_at: str | None
    signed_sha256: str | None  # the SHA-256 the signature covers (only when the signature checked out)
    uploaded_sha256: str  # the SHA-256 of the file you just uploaded
    message: str
