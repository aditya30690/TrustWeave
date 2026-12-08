"""send_email over SMTP (app/services/email_service.py). A fake SMTP class is used, so nothing touches the network."""

import os

os.environ.setdefault("SUPABASE_DB_URL", "postgresql+asyncpg://test:test@localhost:5432/test")

import smtplib

import pytest
from pydantic import SecretStr

from app.core.config import Settings, get_settings
from app.services import email_service

HTML = (
    '<div><h2>Welcome &amp; hello</h2><p>Verify:</p>'
    '<a href="http://localhost:5173/verify-email?token=abc_DEF-123" style="x">Verify Email Address</a>'
    "<p>Regards,<br>TrustWeave Team</p></div>"
)


class FakeSMTP:
    instances = []

    def __init__(self, host, port, timeout=None):
        self.host, self.port, self.timeout = host, port, timeout
        self.calls, self.message, self.fail_login = [], None, False
        FakeSMTP.instances.append(self)

    def __enter__(self):
        return self

    def ehlo(self):
        self.calls.append("ehlo")
        return (250, b"OK")

    def __exit__(self, *exc):
        self.calls.append("close")

    def starttls(self, context=None):
        self.calls.append("starttls")
        self.context = context

    def login(self, user, password):
        self.calls.append("login")
        self.credentials = (user, password)
        if self.fail_login:
            raise RuntimeError("auth failed")

    def send_message(self, message):
        self.calls.append("send")
        self.message = message


def settings(**overrides):
    values = dict(
        supabase_db_url="postgresql+asyncpg://x:y@localhost/z",
        smtp_username="sender@gmail.com",
        smtp_password=SecretStr("app-password-1234"),
    )
    values.update(overrides)
    return Settings(_env_file=None, **values)


@pytest.fixture
def smtp(monkeypatch):
    FakeSMTP.instances = []
    monkeypatch.setattr(email_service.smtplib, "SMTP", FakeSMTP)
    monkeypatch.setattr(email_service, "get_settings", lambda: settings())
    return FakeSMTP


def test_sends_over_starttls_in_the_right_order(smtp):
    email_service.send_email("bob@outlook.com", "Verify your account", HTML)
    server = smtp.instances[0]
    assert (server.host, server.port, server.timeout) == ("smtp.gmail.com", 587, 15)
    assert server.calls == ["ehlo", "starttls", "ehlo", "login", "send", "close"] # never logs in before the connection is encrypted
    assert server.credentials == ("sender@gmail.com", "app-password-1234")
    assert server.context.check_hostname and server.context.verify_mode.name == "CERT_REQUIRED"


def test_message_headers_and_both_bodies(smtp):
    email_service.send_email("bob@outlook.com", "Verify your account", HTML)
    message = smtp.instances[0].message
    assert message["To"] == "bob@outlook.com"
    assert message["Subject"] == "Verify your account"
    assert message["From"] == "TrustWeave <sender@gmail.com>"
    plain = message.get_body(preferencelist=("plain",)).get_content()
    html = message.get_body(preferencelist=("html",)).get_content()
    assert "http://localhost:5173/verify-email?token=abc_DEF-123" in plain  # the link survives in plain text
    assert "Welcome & hello" in plain and "<" not in plain
    assert "<a href=" in html


def test_from_address_can_be_overridden(monkeypatch, smtp):
    monkeypatch.setattr(email_service, "get_settings", lambda: settings(smtp_from_email="noreply@gmail.com"))
    email_service.send_email("bob@yahoo.com", "s", HTML)
    assert smtp.instances[0].message["From"] == "TrustWeave <noreply@gmail.com>"


@pytest.mark.parametrize("overrides", [{"smtp_username": None}, {"smtp_password": None}])
def test_missing_configuration_raises_and_connects_to_nothing(monkeypatch, smtp, overrides):
    monkeypatch.setattr(email_service, "get_settings", lambda: settings(**overrides))
    with pytest.raises(RuntimeError, match="not configured"):
        email_service.send_email("bob@outlook.com", "s", HTML)
    assert smtp.instances == []


def test_a_failure_is_raised_and_never_contains_the_password(smtp, monkeypatch):
    class Failing(FakeSMTP):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, **kwargs)
            self.fail_login = True

    monkeypatch.setattr(email_service.smtplib, "SMTP", Failing)
    with pytest.raises(RuntimeError) as error:
        email_service.send_email("bob@outlook.com", "s", HTML)
    assert "app-password-1234" not in str(error.value)


def test_header_injection_in_the_recipient_is_refused(smtp):
    with pytest.raises(ValueError):
        email_service.send_email("bob@outlook.com\nBcc: evil@example.com", "s", HTML)
    assert smtp.instances == [] or "send" not in smtp.instances[0].calls


def test_password_is_hidden_in_settings_repr():
    assert "app-password-1234" not in repr(settings())


# ---- safety: the test run must never be able to send a real email ----
# These two tests protect the autouse fixture and the blank credentials in tests/conftest.py.


def test_real_credentials_from_the_env_file_never_reach_the_tests():
    # Unpatched, real settings: backend/.env may hold a real Gmail login, but conftest.py blanks it for the tests.
    loaded = get_settings()
    assert not loaded.smtp_username and not loaded.smtp_password
    with pytest.raises(RuntimeError, match="not configured"):
        email_service.send_email("bob@outlook.com", "s", HTML)


def test_no_real_mail_connection_can_be_opened(monkeypatch):
    with pytest.raises(RuntimeError, match="blocked in tests"):
        smtplib.SMTP("smtp.gmail.com", 587)
    with pytest.raises(RuntimeError, match="blocked in tests"):
        smtplib.SMTP_SSL("smtp.gmail.com", 465)
    # Even with credentials present, email_service reaches the blocker. If it ever imported SMTP by name
    # (from smtplib import SMTP) it would bypass the block, and this assertion would fail.
    monkeypatch.setattr(email_service, "get_settings", lambda: settings())
    with pytest.raises(RuntimeError, match="blocked in tests"):
        email_service.send_email("bob@outlook.com", "s", HTML)
