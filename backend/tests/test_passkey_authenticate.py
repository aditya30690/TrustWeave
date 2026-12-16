"""Tests for passkey login: the discoverable-credential flow.

Covers POST /api/auth/passkeys/authenticate/options and /authenticate/verify
in backend/app/api/passkeys.py, plus the registration setting the new flow
depends on (discoverable credentials).

No database is needed: a small fake session stands in for the AsyncSession.
The verify tests use a software authenticator that builds real WebAuthn
assertions, so the signature checking in py_webauthn really runs.
"""

import base64
import hashlib
import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

# Importing the app builds the database engine, which needs a database URL.
# Nothing connects to it in these tests.
os.environ.setdefault("SUPABASE_DB_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import cbor2
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import passkeys
from app.core.database import get_session
from app.models.passkey_credential import PasskeyCredential
from app.models.session import AuthSession
from app.models.user import User
from app.models.webauthn_challenge import WebAuthnChallenge

RP_ID = "localhost"
ORIGIN = "http://localhost:5173"
OPTIONS_URL = "/api/auth/passkeys/authenticate/options"
VERIFY_URL = "/api/auth/passkeys/authenticate/verify"
REGISTER_OPTIONS_URL = "/api/auth/passkeys/register/options"


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


class FakeSession:
    """Just enough of AsyncSession for these endpoints.

    rows maps a model class to the object session.scalar() returns for a
    select of that model. every_credential is what session.scalars() would
    return for a query of PasskeyCredential, so a test can tell if the
    endpoint reads other users' credentials.
    """

    def __init__(self, rows=None, every_credential=()):
        self.rows = rows or {}
        self.every_credential = list(every_credential)
        self.queried = []  # model classes the endpoint selected
        self.statements = []
        self.added = []
        self.commits = 0

    @staticmethod
    def _model(statement):
        return statement.column_descriptions[0]["entity"]

    async def scalar(self, statement):
        model = self._model(statement)
        self.queried.append(model)
        self.statements.append(statement)
        return self.rows.get(model)

    async def scalars(self, statement):
        model = self._model(statement)
        self.queried.append(model)
        self.statements.append(statement)
        return SimpleNamespace(all=lambda: list(self.every_credential))

    async def execute(self, statement):
        return None

    def add(self, obj):
        self.added.append(obj)

    async def commit(self):
        self.commits += 1


class SoftAuthenticator:
    """A software passkey: makes real WebAuthn login assertions."""

    def __init__(self):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.credential_id = os.urandom(32)
        numbers = self.key.public_key().public_numbers()
        # COSE_Key: EC2, ES256, P-256
        self.cose_public_key = cbor2.dumps(
            {1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32, "big"), -3: numbers.y.to_bytes(32, "big")}
        )

    def assertion(self, challenge: str, user_handle: bytes | None, sign_count: int = 1):
        client_data = json.dumps(
            {"type": "webauthn.get", "challenge": challenge, "origin": ORIGIN, "crossOrigin": False}
        ).encode()
        # flags 0x05 = user present + user verified
        auth_data = hashlib.sha256(RP_ID.encode()).digest() + bytes([0x05]) + sign_count.to_bytes(4, "big")
        signature = self.key.sign(auth_data + hashlib.sha256(client_data).digest(), ec.ECDSA(hashes.SHA256()))
        response = {
            "clientDataJSON": b64(client_data),
            "authenticatorData": b64(auth_data),
            "signature": b64(signature),
        }
        if user_handle is not None:
            response["userHandle"] = b64(user_handle)
        return {
            "id": b64(self.credential_id),
            "rawId": b64(self.credential_id),
            "type": "public-key",
            "response": response,
        }


def make_user() -> User:
    return User(id=uuid.uuid4(), email=f"{uuid.uuid4().hex[:8]}@example.com", name="Test User",
                is_active=True, is_email_verified=True)


def make_credential(user: User, authenticator: SoftAuthenticator) -> PasskeyCredential:
    return PasskeyCredential(
        id=uuid.uuid4(), user_id=user.id, credential_id=authenticator.credential_id,
        public_key=authenticator.cose_public_key, sign_count=0, transports=[],
        device_type="multi_device", backed_up=True, name="Test passkey",
    )


@pytest.fixture
def app(monkeypatch):
    passkeys.passkey_limiter.reset()

    monkeypatch.setattr(
        passkeys, "get_settings",
        lambda: SimpleNamespace(
            webauthn_rp_id=RP_ID,
            webauthn_rp_name="TrustWeave",
            webauthn_origin=ORIGIN,
        ),
    )

    application = FastAPI()
    application.include_router(passkeys.router)

    yield application

    passkeys.passkey_limiter.reset()


def client_with(app, session):
    async def fake_session():
        yield session

    app.dependency_overrides[get_session] = fake_session
    return TestClient(app)


# --------------------------------------------------------------------------
# /authenticate/options
# --------------------------------------------------------------------------


def test_options_never_expose_any_credential_ids(app):
    authenticators = [SoftAuthenticator(), SoftAuthenticator()]
    credentials = [make_credential(make_user(), a) for a in authenticators]
    session = FakeSession(every_credential=credentials)

    response = client_with(app, session).post(OPTIONS_URL)

    assert response.status_code == 200
    assert response.json()["options"]["allowCredentials"] == []
    for authenticator in authenticators:
        assert b64(authenticator.credential_id) not in response.text
    # The endpoint must not even read the credentials table.
    assert PasskeyCredential not in session.queried


def test_options_use_discoverable_flow_with_required_user_verification(app):
    session = FakeSession()
    body = client_with(app, session).post(OPTIONS_URL).json()
    options = body["options"]

    assert options["rpId"] == RP_ID
    assert options["userVerification"] == "required"
    assert len(unb64(options["challenge"])) >= 32
    assert body["challenge_id"] == options["challenge"]


def test_options_store_a_short_lived_challenge_not_tied_to_a_user(app):
    session = FakeSession()
    body = client_with(app, session).post(OPTIONS_URL).json()

    assert session.commits == 1
    [record] = session.added
    assert isinstance(record, WebAuthnChallenge)
    assert record.purpose == "authentication"
    assert record.user_id is None
    assert record.challenge == body["challenge_id"]
    lifetime = record.expires_at - datetime.now(timezone.utc)
    assert timedelta(minutes=4) < lifetime <= timedelta(minutes=5)


def test_options_are_public_and_work_when_nobody_has_a_passkey(app):
    # No login cookie, and no credentials anywhere: still the same 200 answer,
    # so the response does not reveal whether any passkeys exist.
    response = client_with(app, FakeSession()).post(OPTIONS_URL)

    assert response.status_code == 200
    assert response.json()["options"]["allowCredentials"] == []


# --------------------------------------------------------------------------
# /authenticate/verify
# --------------------------------------------------------------------------


def start_login(app, user=None, authenticator=None):
    """Runs the options step, then returns what the verify step needs."""
    user = user or make_user()
    authenticator = authenticator or SoftAuthenticator()
    credential = make_credential(user, authenticator)
    session = FakeSession()
    client = client_with(app, session)

    challenge_id = client.post(OPTIONS_URL).json()["challenge_id"]
    [challenge_record] = session.added
    session.added.clear()
    session.commits = 0
    session.rows = {WebAuthnChallenge: challenge_record, PasskeyCredential: credential, User: user}
    return client, session, user, authenticator, credential, challenge_id


def handle_of(user: User) -> bytes:
    # The user handle the registration step gives the authenticator.
    return str(user.id).encode("utf-8")


def test_login_succeeds_with_discoverable_credential(app):
    client, session, user, authenticator, credential, challenge_id = start_login(app)
    assertion = authenticator.assertion(challenge_id, handle_of(user), sign_count=7)

    response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

    assert response.status_code == 200
    assert response.json()["user"]["email"] == user.email
    assert "set-cookie" in response.headers
    assert [type(obj) for obj in session.added] == [AuthSession]
    assert session.added[0].user_id == user.id
    assert credential.sign_count == 7
    assert credential.last_used_at is not None
    assert session.commits == 1


def test_login_accepts_an_assertion_without_user_handle(app):
    # The spec only requires the check when a user handle is present.
    client, session, user, authenticator, _, challenge_id = start_login(app)
    assertion = authenticator.assertion(challenge_id, None)

    response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

    assert response.status_code == 200


def test_login_rejects_user_handle_of_another_user(app):
    client, session, user, authenticator, credential, challenge_id = start_login(app)
    other_user = make_user()
    assertion = authenticator.assertion(challenge_id, handle_of(other_user))

    response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

    assert response.status_code == 400
    assert "set-cookie" not in response.headers
    assert session.added == []
    assert session.commits == 0
    assert credential.sign_count == 0


def test_login_accepts_the_16_byte_user_handle_of_earlier_builds(app):
    # Passkeys registered before the user id was sent as text carry the raw
    # 16 bytes. They must keep working.
    client, session, user, authenticator, _, challenge_id = start_login(app)
    assertion = authenticator.assertion(challenge_id, user.id.bytes)

    response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

    assert response.status_code == 200


@pytest.mark.parametrize("bad_handle", ["!!!not-base64!!!", "", "AAAA"])
def test_login_rejects_malformed_or_wrong_user_handle(app, bad_handle):
    client, session, user, authenticator, _, challenge_id = start_login(app)
    assertion = authenticator.assertion(challenge_id, handle_of(user))
    assertion["response"]["userHandle"] = bad_handle

    response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

    # An empty handle counts as "not present", so only the others must fail.
    assert response.status_code == (200 if bad_handle == "" else 400)
    assert session.added == [] or bad_handle == ""


def test_login_rejects_unknown_credential(app):
    client, session, user, authenticator, _, challenge_id = start_login(app)
    session.rows[PasskeyCredential] = None
    assertion = authenticator.assertion(challenge_id, handle_of(user))

    response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

    assert response.status_code == 401
    assert session.added == []


def test_login_rejects_a_bad_signature(app):
    client, session, user, authenticator, _, challenge_id = start_login(app)
    assertion = authenticator.assertion(challenge_id, handle_of(user))
    signature = bytearray(unb64(assertion["response"]["signature"]))
    signature[-1] ^= 0xFF
    assertion["response"]["signature"] = b64(bytes(signature))

    response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

    assert response.status_code == 400
    assert session.added == []


def test_login_refuses_unverified_or_inactive_accounts(app):
    for field in ("is_active", "is_email_verified"):
        client, session, user, authenticator, _, challenge_id = start_login(app)
        setattr(user, field, False)
        assertion = authenticator.assertion(challenge_id, handle_of(user))

        response = client.post(VERIFY_URL, json={"challenge_id": challenge_id, "credential": assertion})

        assert response.status_code == 401
        assert session.added == []


# --------------------------------------------------------------------------
# Registration: the discoverable flow needs discoverable credentials
# --------------------------------------------------------------------------


def test_registration_requires_a_discoverable_credential_and_keeps_user_handle(app):
    user = make_user()
    own_credential = make_credential(user, SoftAuthenticator())
    session = FakeSession(every_credential=[own_credential])
    app.dependency_overrides[passkeys.current_user] = lambda: user

    response = client_with(app, session).post(REGISTER_OPTIONS_URL)

    assert response.status_code == 200
    options = response.json()["options"]
    assert options["authenticatorSelection"]["residentKey"] == "required"
    # Sign-in requires user verification, so registration must too (otherwise the passkey could never sign in).
    assert options["authenticatorSelection"]["userVerification"] == "required"
    # No attachment restriction: Windows Hello, Android, iPhone and phone-via-QR passkeys are all allowed.
    assert "authenticatorAttachment" not in options["authenticatorSelection"]
    # Windows Hello signs with RS256, phones with ES256.
    algs = {param["alg"] for param in options["pubKeyCredParams"]}
    assert {-7, -257} <= algs
    assert options["rp"]["id"] == passkeys.get_settings().webauthn_rp_id
    assert options["timeout"] == passkeys.PASSKEY_PROMPT_TIMEOUT_MS == 180_000
    # The user handle must match what the login check compares against.
    assert unb64(options["user"]["id"]) == handle_of(user)
    # Only this user's credentials are excluded, and the query is limited to them.
    assert [item["id"] for item in options["excludeCredentials"]] == [b64(own_credential.credential_id)]
    assert user.id in session.statements[0].compile().params.values()


@pytest.mark.parametrize(
    "body, attachment, hints",
    [
        ({"attachment": "platform"}, "platform", ["client-device"]),
        ({"attachment": "cross-platform"}, "cross-platform", ["hybrid", "security-key"]),
        ({}, None, []),
        (None, None, []),
    ],
)
def test_registration_can_ask_for_this_device_or_a_phone(app, body, attachment, hints):
    """'This device' opens Windows Hello / Touch ID / Android directly; security requirements never change."""
    user = make_user()
    app.dependency_overrides[passkeys.current_user] = lambda: user
    client = client_with(app, FakeSession(every_credential=[]))
    response = client.post(REGISTER_OPTIONS_URL, json=body) if body is not None else client.post(REGISTER_OPTIONS_URL)

    assert response.status_code == 200
    options = response.json()["options"]
    selection = options["authenticatorSelection"]
    assert selection.get("authenticatorAttachment") == attachment
    assert options.get("hints", []) == hints
    assert selection["userVerification"] == "required"
    assert selection["residentKey"] == "required"


def test_registration_rejects_an_unknown_attachment(app):
    user = make_user()
    app.dependency_overrides[passkeys.current_user] = lambda: user
    response = client_with(app, FakeSession(every_credential=[])).post(REGISTER_OPTIONS_URL, json={"attachment": "anything"})
    assert response.status_code == 422
