"""Tests for the digital-signature backend (app/services/signing.py and /api/signatures).

No real database or network is used. The database is a small in-memory fake that answers the three fixed SQL
statements in app/api/signatures.py with the same rules the real SQL has (records are found only for their owner,
one signature per record). The real SQL text is checked separately for those rules at the bottom of this file.

Run from E:\\TrustWave\\backend:
    .\\.venv\\Scripts\\python.exe -m pytest tests\\test_signatures.py -v
"""

import base64
import hashlib
import json
import logging
import re
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr
from sqlalchemy.exc import SQLAlchemyError

from app.api import signatures as route
from app.core.config import Settings
from app.core.database import get_session
from app.services import signing

ALICE = "11111111-1111-1111-1111-111111111111"
BOB = "22222222-2222-2222-2222-222222222222"
RECORD_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
FILE_BYTES = b"%PDF-1.7 pretend this is the original document"
FIXED_TIME = datetime(2026, 11, 8, 17, 2, 11, tzinfo=timezone.utc)


def make_secret(seed: bytes = b"\x01" * 32) -> str:
    return base64.b64encode(seed).decode("ascii")


SECRET = make_secret()
KEY = signing.load_signing_key(SECRET)


# ------------------------------------------------------------------ in-memory database


class _Result:
    def __init__(self, row=None):
        self._row = row

    def mappings(self):
        return self

    def first(self):
        return self._row

    def scalar_one_or_none(self):
        return None if self._row is None else self._row["record_id"]


class FakeDb:
    """Holds records and signatures; answers the three statements used by the signature router."""

    def __init__(self):
        self.records = {}
        self.signatures = {}
        self.inserts = 0
        self.commits = 0
        self.rollbacks = 0
        self.error = None

    def add_record(self, *, owner=ALICE, record_id=RECORD_ID, data=FILE_BYTES, filename="report.pdf",
                   content_type="application/pdf", sha256=None):
        self.records[record_id] = {
            "id": uuid.UUID(record_id),
            "user_id": owner,
            "filename": filename,
            "content_type": content_type,
            "file_size_bytes": len(data),
            "sha256": sha256 if sha256 is not None else hashlib.sha256(data).hexdigest(),
        }

    async def execute(self, statement, params=None):
        if self.error:
            raise self.error
        params = params or {}
        record = self.records.get(params["record_id"])
        owned = record is not None and (record["user_id"] == params["user_id"] if "user_id" in params else True)
        if statement is route._SELECT_RECORD:
            return _Result(record if owned else None)
        if statement is route._SELECT_SIGNATURE:
            row = self.signatures.get(params["record_id"])
            return _Result(row if owned and row is not None else None)
        if statement is route._INSERT_SIGNATURE:
            if params["record_id"] in self.signatures:  # ON CONFLICT (record_id) DO NOTHING
                return _Result(None)
            self.inserts += 1
            self.signatures[params["record_id"]] = {
                "record_id": uuid.UUID(params["record_id"]),
                "algorithm": params["algorithm"],
                "key_id": params["key_id"],
                "public_key": params["public_key"],
                "signature": params["signature"],
                "payload": params["payload"],
                "payload_version": params["payload_version"],
                "signed_at": params["signed_at"],
            }
            return _Result(self.signatures[params["record_id"]])
        raise AssertionError("unexpected statement")

    async def commit(self):
        self.commits += 1

    async def rollback(self):
        self.rollbacks += 1


@pytest.fixture()
def db():
    return FakeDb()


@pytest.fixture()
def configured(monkeypatch):
    """The server has a signing key, and the clock is fixed so payloads are predictable."""
    monkeypatch.setattr(route, "get_settings", lambda: SimpleNamespace(signing_private_key=SecretStr(SECRET)))
    monkeypatch.setattr(signing, "utc_now", lambda: FIXED_TIME)


@pytest.fixture()
def as_user(monkeypatch):
    """Lets a test choose who is logged in (None means anonymous)."""
    state = {"user": ALICE}

    async def fake_lookup(request, session):
        return state["user"]

    monkeypatch.setattr(route, "_optional_user_id", fake_lookup)
    return state


@pytest.fixture()
def client(db):
    app = FastAPI()
    app.include_router(route.router)
    app.dependency_overrides[get_session] = lambda: db
    return TestClient(app, raise_server_exceptions=False)


def sign(client, record_id=RECORD_ID):
    return client.post(f"/api/signatures/records/{record_id}/sign")


def verify(client, data=FILE_BYTES, record_id=RECORD_ID, mime="application/pdf", name="report.pdf"):
    return client.post(f"/api/signatures/records/{record_id}/verify", files={"file": (name, data, mime)})


@pytest.fixture()
def signed(db, client, configured, as_user):
    db.add_record()
    assert sign(client).status_code == 201
    return db


# ------------------------------------------------------------------ signing a record


def test_signing_stores_a_signature_that_verifies_with_the_public_key(db, client, configured, as_user):
    db.add_record()
    response = sign(client)
    assert response.status_code == 201
    body = response.json()
    assert body["already_signed"] is False
    assert body["algorithm"] == "Ed25519"
    assert body["key_id"] == KEY.key_id and body["public_key"] == KEY.public_key_b64
    assert body["signed_at"] == "2026-11-08T17:02:11Z"

    # Check the signature independently of the app's own verify code.
    public = Ed25519PublicKey.from_public_bytes(base64.b64decode(body["public_key"]))
    public.verify(base64.b64decode(body["signature"]), body["payload"].encode("ascii"))  # raises if wrong

    stored = db.signatures[RECORD_ID]
    assert stored["signature"] == body["signature"] and stored["payload"] == body["payload"]
    assert db.inserts == 1 and db.commits == 1


def test_the_signed_payload_holds_exactly_the_agreed_fields(db, client, configured, as_user):
    db.add_record(filename="résumé 📄.pdf")
    payload = json.loads(sign(client).json()["payload"])
    assert payload == {
        "version": "trustweave.provenance.v1",
        "record_id": RECORD_ID,
        "sha256": hashlib.sha256(FILE_BYTES).hexdigest(),
        "filename": "résumé 📄.pdf",
        "file_size_bytes": len(FILE_BYTES),
        "content_type": "application/pdf",
        "signed_at": "2026-11-08T17:02:11Z",
    }


def test_signing_time_comes_from_the_server_clock_not_the_request(db, client, configured, as_user):
    db.add_record()
    response = client.post(f"/api/signatures/records/{RECORD_ID}/sign", params={"signed_at": "1999-01-01T00:00:00Z"},
                           json={"signed_at": "1999-01-01T00:00:00Z"})
    assert response.json()["signed_at"] == "2026-11-08T17:02:11Z"


def test_signing_twice_returns_the_first_signature_and_signs_nothing_new(signed, client):
    first = signed.signatures[RECORD_ID]["signature"]
    again = sign(client)
    assert again.status_code == 200
    assert again.json()["already_signed"] is True and again.json()["signature"] == first
    assert signed.inserts == 1


def test_losing_an_insert_race_returns_the_winning_signature(db, client, configured, as_user, monkeypatch):
    db.add_record()
    real_execute = db.execute

    async def racing_execute(statement, params=None):
        if statement is route._INSERT_SIGNATURE and RECORD_ID not in db.signatures:
            # Another request signs first, with a different time.
            other = signing.build_payload(record_id=RECORD_ID, sha256=hashlib.sha256(FILE_BYTES).hexdigest(),
                                          filename="report.pdf", file_size_bytes=len(FILE_BYTES),
                                          content_type="application/pdf",
                                          signed_at=datetime(2026, 1, 1, tzinfo=timezone.utc))
            await real_execute(route._INSERT_SIGNATURE, {
                "record_id": RECORD_ID, "algorithm": "Ed25519", "key_id": KEY.key_id, "public_key": KEY.public_key_b64,
                "signature": signing.sign_payload(KEY, other), "payload": other,
                "payload_version": signing.PAYLOAD_VERSION, "signed_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
            })
        return await real_execute(statement, params)

    monkeypatch.setattr(db, "execute", racing_execute)
    response = sign(client)
    assert response.status_code == 200 and response.json()["already_signed"] is True
    assert response.json()["signed_at"] == "2026-01-01T00:00:00Z"
    assert db.inserts == 1


def test_a_record_with_a_malformed_fingerprint_is_not_signed(db, client, configured, as_user):
    db.add_record(sha256="not-a-sha256")
    response = sign(client)
    assert response.status_code == 409
    assert db.signatures == {}


def test_uppercase_stored_hash_is_signed_in_lowercase(db, client, configured, as_user):
    db.add_record(sha256=hashlib.sha256(FILE_BYTES).hexdigest().upper())
    assert json.loads(sign(client).json()["payload"])["sha256"] == hashlib.sha256(FILE_BYTES).hexdigest()
    assert verify(client).json()["status"] == "VALID"


# ------------------------------------------------------------------ verifying: the four results


def test_valid(signed, client):
    response = verify(client)
    body = response.json()
    assert response.status_code == 200
    assert body["status"] == "VALID" and body["reason"] == "SHA256_MATCH"
    assert body["uploaded_sha256"] == body["signed_sha256"] == hashlib.sha256(FILE_BYTES).hexdigest()
    assert body["signed_at"] == "2026-11-08T17:02:11Z" and body["key_id"] == KEY.key_id
    assert "does not prove who created the file or that its content is true" in body["message"]


@pytest.mark.parametrize("changed", [FILE_BYTES + b" ", FILE_BYTES[:-1] + b"!", b"something else entirely"])
def test_file_modified(signed, client, changed):
    body = verify(client, data=changed).json()
    assert body["status"] == "FILE_MODIFIED" and body["reason"] == "SHA256_DIFFERS"
    assert body["uploaded_sha256"] == hashlib.sha256(changed).hexdigest()
    assert body["signed_sha256"] == hashlib.sha256(FILE_BYTES).hexdigest()


def test_signature_unavailable_when_the_record_was_never_signed(db, client, configured, as_user):
    db.add_record()
    body = verify(client).json()
    assert body["status"] == "SIGNATURE_UNAVAILABLE" and body["reason"] == "NO_SIGNATURE"
    assert body["algorithm"] is None and body["key_id"] is None and body["signed_at"] is None
    assert body["signed_sha256"] is None
    assert body["uploaded_sha256"] == hashlib.sha256(FILE_BYTES).hexdigest()


def test_unsigned_record_can_be_checked_even_without_a_server_key(db, client, as_user, monkeypatch):
    monkeypatch.setattr(route, "get_settings", lambda: SimpleNamespace(signing_private_key=None))
    db.add_record()
    assert verify(client).json()["status"] == "SIGNATURE_UNAVAILABLE"


def flip_base64(text: str) -> str:
    raw = bytearray(base64.b64decode(text))
    raw[0] ^= 0x01
    return base64.b64encode(bytes(raw)).decode("ascii")


def test_invalid_when_the_stored_signature_is_altered(signed, client):
    signed.signatures[RECORD_ID]["signature"] = flip_base64(signed.signatures[RECORD_ID]["signature"])
    body = verify(client).json()
    assert body["status"] == "INVALID_SIGNATURE" and body["reason"] == "SIGNATURE_MISMATCH"
    assert body["signed_sha256"] is None


@pytest.mark.parametrize("garbage", ["", "not base64 !!", "A" * 88, "QUJD"])
def test_invalid_when_the_stored_signature_is_garbage(signed, client, garbage):
    signed.signatures[RECORD_ID]["signature"] = garbage
    assert verify(client).json()["status"] == "INVALID_SIGNATURE"


def test_invalid_when_the_stored_payload_is_edited_without_resigning(signed, client):
    stored = signed.signatures[RECORD_ID]
    stored["payload"] = stored["payload"].replace(hashlib.sha256(FILE_BYTES).hexdigest(), hashlib.sha256(b"x").hexdigest())
    body = verify(client, data=b"x").json()
    assert body["status"] == "INVALID_SIGNATURE" and body["reason"] == "SIGNATURE_MISMATCH"


def test_invalid_when_the_record_changed_after_signing(signed, client):
    signed.records[RECORD_ID]["sha256"] = hashlib.sha256(b"swapped").hexdigest()
    body = verify(client, data=b"swapped").json()
    assert body["status"] == "INVALID_SIGNATURE" and body["reason"] == "RECORD_CHANGED_AFTER_SIGNING"


@pytest.mark.parametrize("field, value", [("filename", "other.pdf"), ("file_size_bytes", 1), ("content_type", "image/png")])
def test_invalid_when_other_record_details_changed_after_signing(signed, client, field, value):
    signed.records[RECORD_ID][field] = value
    assert verify(client).json()["reason"] == "RECORD_CHANGED_AFTER_SIGNING"


def test_a_forged_signature_with_the_attackers_own_key_is_invalid(signed, client):
    # Someone with database write access replaces the signature AND the stored public key with their own.
    attacker = signing.load_signing_key(make_secret(b"\x07" * 32))
    stored = signed.signatures[RECORD_ID]
    stored.update(signature=signing.sign_payload(attacker, stored["payload"]), public_key=attacker.public_key_b64,
                  key_id=attacker.key_id)
    body = verify(client).json()
    assert body["status"] == "INVALID_SIGNATURE" and body["reason"] == "UNTRUSTED_KEY"


def test_a_signature_made_with_a_replaced_server_key_is_invalid(signed, client, monkeypatch):
    monkeypatch.setattr(route, "get_settings", lambda: SimpleNamespace(signing_private_key=SecretStr(make_secret(b"\x09" * 32))))
    body = verify(client).json()
    assert body["status"] == "INVALID_SIGNATURE" and body["reason"] == "UNTRUSTED_KEY"


def test_an_unknown_algorithm_is_invalid(signed, client):
    signed.signatures[RECORD_ID]["algorithm"] = "RSA"
    assert verify(client).json()["reason"] == "UNSUPPORTED_ALGORITHM"


def test_a_payload_with_another_version_is_invalid_even_if_correctly_signed(signed, client):
    stored = signed.signatures[RECORD_ID]
    other = json.dumps({**json.loads(stored["payload"]), "version": "something.else"}, sort_keys=True, separators=(",", ":"))
    stored.update(payload=other, signature=signing.sign_payload(KEY, other))
    assert verify(client).json()["reason"] == "UNSUPPORTED_PAYLOAD"


def test_results_never_contain_scores_or_percentages(signed, client):
    for data in (FILE_BYTES, b"different"):
        body = verify(client, data=data).json()
        assert set(body) == {"record_id", "status", "reason", "filename", "algorithm", "key_id", "signed_at",
                             "signed_sha256", "uploaded_sha256", "message"}
        assert "%" not in body["message"]
    assert set(sign(client).json()) == {"record_id", "already_signed", "algorithm", "key_id", "public_key", "signed_at",
                                         "payload_version", "payload", "signature", "message"}


# ------------------------------------------------------------------ who may sign or verify


@pytest.mark.parametrize("action", ["sign", "verify"])
def test_anonymous_requests_are_refused(db, client, configured, as_user, action):
    db.add_record()
    as_user["user"] = None
    response = sign(client) if action == "sign" else verify(client)
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"
    assert db.signatures == {}


@pytest.mark.parametrize("action", ["sign", "verify"])
def test_another_users_record_looks_like_a_missing_one(db, client, configured, as_user, action):
    db.add_record(owner=ALICE)
    as_user["user"] = BOB
    response = sign(client) if action == "sign" else verify(client)
    missing = sign(client, str(uuid.uuid4())) if action == "sign" else verify(client, record_id=str(uuid.uuid4()))
    assert response.status_code == 404 and missing.status_code == 404
    assert response.json() == missing.json()  # same answer: nothing reveals that the record exists
    assert db.signatures == {}


@pytest.mark.parametrize("action", ["sign", "verify"])
def test_an_unowned_record_cannot_be_signed_or_verified(db, client, configured, as_user, action):
    db.add_record(owner=None)
    response = sign(client) if action == "sign" else verify(client)
    assert response.status_code == 404
    assert db.signatures == {}


def test_another_user_cannot_see_or_use_a_signed_record(signed, client, as_user):
    as_user["user"] = BOB
    assert verify(client).status_code == 404
    assert sign(client).status_code == 404
    assert signed.inserts == 1


def test_the_owner_still_works_after_another_user_was_refused(signed, client, as_user):
    as_user["user"] = BOB
    verify(client)
    as_user["user"] = ALICE
    assert verify(client).json()["status"] == "VALID"


# ------------------------------------------------------------------ server key configuration


def test_signing_without_a_key_is_a_clear_503_and_nothing_is_signed(db, client, as_user, monkeypatch):
    monkeypatch.setattr(route, "get_settings", lambda: SimpleNamespace(signing_private_key=None))
    db.add_record()
    response = sign(client)
    assert response.status_code == 503 and "not configured" in response.json()["detail"]
    assert db.signatures == {}


@pytest.mark.parametrize("bad", ["", "   ", "%%%not-base64%%%", make_secret(b"\x01" * 16), make_secret(b"\x01" * 33)])
def test_signing_with_a_broken_key_is_a_503_and_nothing_is_signed(db, client, as_user, monkeypatch, bad):
    monkeypatch.setattr(route, "get_settings", lambda: SimpleNamespace(signing_private_key=SecretStr(bad)))
    db.add_record()
    assert sign(client).status_code == 503
    assert db.signatures == {}


def test_verifying_a_signed_record_without_a_key_is_a_503_not_a_guess(signed, client, monkeypatch):
    monkeypatch.setattr(route, "get_settings", lambda: SimpleNamespace(signing_private_key=None))
    assert verify(client).status_code == 503


def test_the_private_key_never_appears_in_responses_or_logs(db, client, configured, as_user, caplog):
    db.add_record()
    with caplog.at_level(logging.DEBUG):
        texts = [sign(client).text, verify(client).text, sign(client).text]
        db.records[RECORD_ID]["sha256"] = "bad"
        texts.append(verify(client).text)
    raw_private = base64.b64decode(SECRET).hex()
    everything = "\n".join(texts) + "\n" + caplog.text
    assert SECRET not in everything and raw_private not in everything


def test_settings_hold_the_key_as_a_secret(monkeypatch):
    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql+asyncpg://t:t@localhost/t")
    monkeypatch.setenv("SIGNING_PRIVATE_KEY", SECRET)
    settings = Settings(_env_file=None)
    assert settings.signing_private_key.get_secret_value() == SECRET
    assert SECRET not in repr(settings) and SECRET not in str(settings)


def test_settings_still_load_without_a_signing_key(monkeypatch):
    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql+asyncpg://t:t@localhost/t")
    monkeypatch.delenv("SIGNING_PRIVATE_KEY", raising=False)
    assert Settings(_env_file=None).signing_private_key is None


# ------------------------------------------------------------------ input checks and failures


def test_a_bad_record_id_is_422(client, configured, as_user):
    assert sign(client, "not-a-uuid").status_code == 422
    assert verify(client, record_id="1; DROP TABLE x").status_code in (404, 422)


def test_unsupported_upload_type_is_415(signed, client):
    assert verify(client, data=b"MZ", mime="application/x-msdownload", name="a.exe").status_code == 415


def test_empty_upload_is_400(signed, client):
    assert verify(client, data=b"").status_code == 400


def test_oversized_upload_is_413(signed, client, monkeypatch):
    monkeypatch.setattr("app.api.verification.MAX_FILE_BYTES", 8)
    assert verify(client, data=b"123456789").status_code == 413


def test_a_database_error_is_a_generic_500_with_a_rollback(db, client, configured, as_user):
    db.add_record()
    db.error = SQLAlchemyError("secret internal detail")
    for response in (sign(client), verify(client)):
        assert response.status_code == 500 and "secret internal detail" not in response.text
    assert db.rollbacks == 2


# ------------------------------------------------------------------ the signing service on its own


def test_the_same_key_text_always_gives_the_same_key():
    again = signing.load_signing_key(SECRET)
    assert again.key_id == KEY.key_id and again.public_key_b64 == KEY.public_key_b64
    assert signing.load_signing_key(f"  {SECRET}\n").key_id == KEY.key_id  # whitespace around the value is ignored


def test_a_missing_key_raises_and_never_generates_one():
    for empty in (None, "", "   "):
        with pytest.raises(signing.SigningNotConfigured):
            signing.load_signing_key(empty)


def test_key_errors_do_not_contain_the_value():
    with pytest.raises(signing.SigningKeyInvalid) as error:
        signing.load_signing_key("SUPERSECRET-not-base64!")
    assert "SUPERSECRET" not in str(error.value)


def test_canonical_payload_is_exact_and_deterministic():
    payload = signing.build_payload(record_id=RECORD_ID, sha256="a" * 64, filename="é.pdf", file_size_bytes=5,
                                    content_type="application/pdf", signed_at=FIXED_TIME)
    assert payload == (
        '{"content_type":"application/pdf","file_size_bytes":5,"filename":"\\u00e9.pdf",'
        f'"record_id":"{RECORD_ID}","sha256":"{"a" * 64}","signed_at":"2026-11-08T17:02:11Z",'
        '"version":"trustweave.provenance.v1"}'
    )
    assert payload.isascii()


def test_payload_time_is_written_in_utc():
    from datetime import timedelta

    local = FIXED_TIME.astimezone(timezone(timedelta(hours=5, minutes=30)))
    payload = signing.build_payload(record_id=RECORD_ID, sha256="a" * 64, filename="f", file_size_bytes=1,
                                    content_type=None, signed_at=local)
    assert json.loads(payload)["signed_at"] == "2026-11-08T17:02:11Z"


def test_signature_check_never_raises_on_bad_input():
    public = KEY.public_key
    for bad in ("", "!!!", "AAAA", base64.b64encode(b"x" * 64).decode()):
        assert signing.signature_is_valid(public, "payload", bad) is False


def test_server_clock_helper_is_utc_and_whole_seconds():
    now = signing.utc_now()
    assert now.tzinfo is not None and now.utcoffset().total_seconds() == 0 and now.microsecond == 0
    assert abs((datetime.now(timezone.utc) - now).total_seconds()) < 5


# ------------------------------------------------------------------ key utility script and wiring

BACKEND = Path(__file__).resolve().parents[1]


def run_key_script():
    return subprocess.run([sys.executable, str(BACKEND / "scripts" / "generate_signing_key.py")],
                          capture_output=True, text=True, check=True, cwd=BACKEND).stdout


def test_key_script_prints_a_usable_key_and_matching_public_details():
    output = run_key_script()
    secret = re.search(r"^SIGNING_PRIVATE_KEY=(\S+)$", output, re.M).group(1)
    key = signing.load_signing_key(secret)  # the app accepts what the script prints
    assert key.key_id in output and key.public_key_b64 in output  # script and service agree on the key id


def test_key_script_gives_a_new_key_each_run_and_writes_no_file(tmp_path):
    first, second = run_key_script(), run_key_script()
    assert re.search(r"SIGNING_PRIVATE_KEY=(\S+)", first).group(1) != re.search(r"SIGNING_PRIVATE_KEY=(\S+)", second).group(1)
    before = sorted(p.name for p in BACKEND.iterdir())
    run_key_script()
    assert sorted(p.name for p in BACKEND.iterdir()) == before


def test_the_router_is_registered_in_the_app():
    from app.main import app

    paths = set(app.openapi()["paths"])  # works however this FastAPI version stores included routers
    assert "/api/signatures/records/{record_id}/sign" in paths
    assert "/api/signatures/records/{record_id}/verify" in paths
    assert "/api/verification/analyze" in paths and "/api/verification/compare" in paths  # existing ones are still there


def test_the_sql_checks_ownership_and_never_stores_a_private_key():
    for statement in (route._SELECT_RECORD, route._SELECT_SIGNATURE):
        assert "user_id = CAST(:user_id AS uuid)" in str(statement)
    insert = str(route._INSERT_SIGNATURE)
    assert "ON CONFLICT (record_id) DO NOTHING" in insert and "private" not in insert.lower()
    migration = (BACKEND / "sql" / "005_record_signatures.sql").read_text()
    assert "private" not in re.sub(r"--.*", "", migration).lower()
