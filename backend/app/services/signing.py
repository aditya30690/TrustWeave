"""Ed25519 signatures for TrustWeave provenance records.

What this module does
---------------------
It signs a small, fixed "provenance payload" that describes one saved fingerprint record (record id, SHA-256, file
name, file size, content type and the time the server signed it), and later checks that signature.

What a valid signature means
----------------------------
Only this: the TrustWeave server signed exactly this payload, and the payload still matches the stored record. It does
NOT prove who created the file, that the file was genuine when it was first uploaded, or that its content is true.

Key handling
------------
The private key is a 32-byte Ed25519 seed, supplied as base64 in the SIGNING_PRIVATE_KEY environment variable (see
app/core/config.py and docs/digital_signatures.md). This module never generates a key, never writes one anywhere and
never puts key material in an error message or a log line. A missing or malformed key stops signing; it does not fall
back to a new key.

This file imports only the `cryptography` package and the standard library, so it has no database or web code in it.
"""

import base64
import binascii
import hashlib
import hmac
import json
from dataclasses import dataclass
from datetime import datetime, timezone

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

ALGORITHM = "Ed25519"
# Written inside every payload, so a signature made for one purpose or format can never be replayed for another.
PAYLOAD_VERSION = "trustweave.provenance.v1"

# The four results a verification can have.
VALID = "VALID"
FILE_MODIFIED = "FILE_MODIFIED"
INVALID_SIGNATURE = "INVALID_SIGNATURE"
SIGNATURE_UNAVAILABLE = "SIGNATURE_UNAVAILABLE"

# Short machine-readable reasons that go with a status.
REASON_SHA256_MATCH = "SHA256_MATCH"
REASON_SHA256_DIFFERS = "SHA256_DIFFERS"
REASON_NO_SIGNATURE = "NO_SIGNATURE"
REASON_SIGNATURE_MISMATCH = "SIGNATURE_MISMATCH"
REASON_UNTRUSTED_KEY = "UNTRUSTED_KEY"
REASON_UNSUPPORTED_ALGORITHM = "UNSUPPORTED_ALGORITHM"
REASON_UNSUPPORTED_PAYLOAD = "UNSUPPORTED_PAYLOAD"
REASON_RECORD_CHANGED = "RECORD_CHANGED_AFTER_SIGNING"

SHA256_HEX_LENGTH = 64
_HEX = set("0123456789abcdef")


class SigningNotConfigured(Exception):
    """SIGNING_PRIVATE_KEY is not set."""


class SigningKeyInvalid(Exception):
    """SIGNING_PRIVATE_KEY is set but is not a base64 32-byte Ed25519 key. The message never contains the value."""


@dataclass(frozen=True)
class SigningKey:
    private_key: Ed25519PrivateKey
    public_key: Ed25519PublicKey
    public_key_b64: str
    key_id: str


def is_sha256_hex(value: object) -> bool:
    return isinstance(value, str) and len(value) == SHA256_HEX_LENGTH and set(value) <= _HEX


def key_id_for(public_key_raw: bytes) -> str:
    """A stable name for a public key: the SHA-256 of its 32 raw bytes, in lowercase hex."""
    return hashlib.sha256(public_key_raw).hexdigest()


def load_signing_key(secret: str | None) -> SigningKey:
    """Builds the signing key from the base64 text in SIGNING_PRIVATE_KEY.

    Raises SigningNotConfigured when nothing is set and SigningKeyInvalid when the value is not a 32-byte key. The same
    text always gives the same key, so the key does not change when the server restarts.
    """
    if secret is None or not secret.strip():
        raise SigningNotConfigured("SIGNING_PRIVATE_KEY is not set.")
    try:
        raw = base64.b64decode(secret.strip(), validate=True)
    except (binascii.Error, ValueError):
        raise SigningKeyInvalid("SIGNING_PRIVATE_KEY is not valid base64.") from None
    if len(raw) != 32:
        raise SigningKeyInvalid("SIGNING_PRIVATE_KEY must decode to exactly 32 bytes.")

    private_key = Ed25519PrivateKey.from_private_bytes(raw)
    public_key = private_key.public_key()
    public_raw = public_key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return SigningKey(
        private_key=private_key,
        public_key=public_key,
        public_key_b64=base64.b64encode(public_raw).decode("ascii"),
        key_id=key_id_for(public_raw),
    )


def utc_now() -> datetime:
    """The server's current time in UTC, to whole seconds. This is the only source of the signing time."""
    return datetime.now(timezone.utc).replace(microsecond=0)


def build_payload(
    *,
    record_id: str,
    sha256: str,
    filename: str,
    file_size_bytes: int,
    content_type: str | None,
    signed_at: datetime,
) -> str:
    """The canonical text that gets signed.

    Keys are sorted, there is no extra whitespace and every non-ASCII character is escaped, so the same record always
    produces exactly the same bytes on every machine. The time is written in UTC as YYYY-MM-DDTHH:MM:SSZ.
    """
    document = {
        "version": PAYLOAD_VERSION,
        "record_id": str(record_id),
        "sha256": sha256,
        "filename": filename,
        "file_size_bytes": int(file_size_bytes),
        "content_type": content_type,
        "signed_at": signed_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }
    return json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


def sign_payload(key: SigningKey, payload: str) -> str:
    """Returns the base64 Ed25519 signature of the payload text."""
    return base64.b64encode(key.private_key.sign(payload.encode("ascii"))).decode("ascii")


def signature_is_valid(public_key: Ed25519PublicKey, payload: str, signature_b64: str) -> bool:
    """True only for a correct signature. Malformed input counts as not valid; it never raises."""
    try:
        signature = base64.b64decode(signature_b64, validate=True)
        public_key.verify(signature, payload.encode("ascii"))
        return True
    except (InvalidSignature, binascii.Error, ValueError, UnicodeEncodeError):
        return False


def evaluate(row: dict | None, record: dict, key: SigningKey, uploaded_sha256: str) -> tuple[str, str]:
    """Decides the verification result. Returns (status, reason).

    `row` is the stored signature (or None), `record` is the current verification record, `key` is the server's own
    trusted key and `uploaded_sha256` is the hash of the file being checked.

    The signature is always checked with the server's own public key, never with a key taken from the database, so
    someone who can write to the database cannot make a forged signature valid by storing their own key next to it.
    """
    if row is None:
        return SIGNATURE_UNAVAILABLE, REASON_NO_SIGNATURE

    if row["algorithm"] != ALGORITHM:
        return INVALID_SIGNATURE, REASON_UNSUPPORTED_ALGORITHM

    if row["key_id"] != key.key_id or row["public_key"] != key.public_key_b64:
        return INVALID_SIGNATURE, REASON_UNTRUSTED_KEY

    payload = row["payload"]
    if not signature_is_valid(key.public_key, payload, row["signature"]):
        return INVALID_SIGNATURE, REASON_SIGNATURE_MISMATCH

    # The payload text is now known to be exactly what the server signed, so it is safe to read.
    try:
        signed = json.loads(payload)
    except ValueError:
        return INVALID_SIGNATURE, REASON_UNSUPPORTED_PAYLOAD
    if not isinstance(signed, dict) or signed.get("version") != PAYLOAD_VERSION:
        return INVALID_SIGNATURE, REASON_UNSUPPORTED_PAYLOAD

    # The record must still say what was signed. If the stored hash, name, size or type changed afterwards, the
    # signature no longer describes this record.
    record_sha256 = str(record["sha256"]).strip().lower()
    unchanged = (
        signed.get("record_id") == str(record["id"])
        and signed.get("sha256") == record_sha256
        and signed.get("filename") == record["filename"]
        and signed.get("file_size_bytes") == record["file_size_bytes"]
        and signed.get("content_type") == record["content_type"]
    )
    if not unchanged:
        return INVALID_SIGNATURE, REASON_RECORD_CHANGED

    signed_sha256 = signed.get("sha256")
    if is_sha256_hex(signed_sha256) and hmac.compare_digest(signed_sha256.encode("ascii"), uploaded_sha256.encode("ascii")):
        return VALID, REASON_SHA256_MATCH
    return FILE_MODIFIED, REASON_SHA256_DIFFERS
