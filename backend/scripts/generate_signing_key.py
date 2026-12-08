"""Creates a new Ed25519 signing key for TrustWeave and prints it. Run it ONCE per environment.

    .\\.venv\\Scripts\\python.exe scripts\\generate_signing_key.py

It only prints. It does not write a file, read your .env, or touch the database, so running it again simply gives a
different key and changes nothing by itself. Copy the SIGNING_PRIVATE_KEY line into your gitignored .env file (or your
host's secret store). Never commit it, paste it into chat, or put it in the frontend.

If you replace the key later, every signature made with the old key stops verifying (see docs/digital_signatures.md).
"""

import base64
import hashlib

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def generate() -> dict[str, str]:
    private_key = Ed25519PrivateKey.generate()
    private_raw = private_key.private_bytes(
        serialization.Encoding.Raw, serialization.PrivateFormat.Raw, serialization.NoEncryption()
    )
    public_raw = private_key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    return {
        "private_key": base64.b64encode(private_raw).decode("ascii"),
        "public_key": base64.b64encode(public_raw).decode("ascii"),
        # Same rule as app/services/signing.py key_id_for(): SHA-256 of the raw public key. A test keeps them equal.
        "key_id": hashlib.sha256(public_raw).hexdigest(),
    }


def main() -> None:
    key = generate()
    print("New Ed25519 signing key (shown once; this script does not save it).")
    print()
    print("Add this line to your .env file, which must be gitignored:")
    print()
    print(f"SIGNING_PRIVATE_KEY={key['private_key']}")
    print()
    print("Public information (safe to share and to store):")
    print(f"  key id     : {key['key_id']}")
    print(f"  public key : {key['public_key']}")
    print()
    print("Keep a secure backup of the private key. Do not commit it, log it or send it to the frontend.")


if __name__ == "__main__":
    main()
