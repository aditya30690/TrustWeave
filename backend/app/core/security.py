from argon2 import PasswordHasher, Type
from cryptography.fernet import Fernet
from app.core.config import get_settings
from argon2.exceptions import InvalidHashError, VerificationError
from starlette.concurrency import run_in_threadpool

# Argon2id with the library's recommended default parameters. The salt is
# random per hash and stored inside the hash string itself.
_hasher = PasswordHasher(type=Type.ID)

# Verified against when a login email doesn't exist, so "unknown email" and
# "wrong password" take about the same time.
DUMMY_HASH = _hasher.hash("trustweave-timing-equalisation")


def _verify_sync(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerificationError, InvalidHashError):
        return False


# Hashing is deliberately slow and CPU/memory heavy, so it runs in a worker
# thread instead of blocking the event loop.
async def hash_password(password: str) -> str:
    return await run_in_threadpool(_hasher.hash, password)


async def verify_password(password_hash: str, password: str) -> bool:
    return await run_in_threadpool(_verify_sync, password_hash, password)

def encrypt_totp_secret(secret: str) -> str:
    settings = get_settings()

    if not settings.totp_encryption_key:
        raise RuntimeError("TOTP encryption key is not configured.")

    key = settings.totp_encryption_key.get_secret_value().encode()
    return Fernet(key).encrypt(secret.encode()).decode()


def decrypt_totp_secret(encrypted_secret: str) -> str:
    settings = get_settings()

    if not settings.totp_encryption_key:
        raise RuntimeError("TOTP encryption key is not configured.")

    key = settings.totp_encryption_key.get_secret_value().encode()
    return Fernet(key).decrypt(encrypted_secret.encode()).decode()