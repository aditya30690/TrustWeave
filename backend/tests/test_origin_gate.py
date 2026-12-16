"""Tunnel hosting: only requests carrying Vercel's secret reach the API, and only they may set the client IP."""
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.api.auth import _client_ip
from app.core.origin_gate import OriginGateMiddleware, first_forwarded_ip
from app.core.production_check import check_production_settings

SECRET = "s" * 40


def make_client() -> TestClient:
    app = FastAPI()

    @app.get("/health")
    def health():
        return {"status": "ok"}

    @app.get("/health/ready")
    def ready():
        return {"status": "ready"}

    @app.api_route("/api/whoami", methods=["GET", "POST"])
    def whoami(request: Request):
        return {"ip": _client_ip(request), "secret_seen": request.headers.get("x-origin-secret")}

    app.add_middleware(OriginGateMiddleware, secret=SECRET)
    return TestClient(app)


def test_requests_without_the_secret_are_refused():
    client = make_client()
    assert client.get("/api/whoami").status_code == 403
    assert client.post("/api/whoami").status_code == 403
    assert client.get("/api/whoami", headers={"X-Origin-Secret": "wrong"}).status_code == 403
    assert client.get("/api/whoami", headers={"X-Origin-Secret": SECRET[:-1]}).status_code == 403
    assert client.get("/health/ready").status_code == 403  # database details stay private
    assert client.options("/api/whoami", headers={"Origin": "https://evil.example"}).status_code == 403


def test_only_the_liveness_check_is_public():
    assert make_client().get("/health").json() == {"status": "ok"}


def test_vercel_requests_pass_and_the_secret_is_not_handed_on():
    response = make_client().get("/api/whoami", headers={"X-Origin-Secret": SECRET})
    assert response.status_code == 200
    assert response.json()["secret_seen"] is None


def test_forwarded_ip_is_trusted_only_with_the_secret():
    client = make_client()
    forwarded = {"X-Forwarded-For": "203.0.113.7, 198.51.100.2"}
    trusted = client.get("/api/whoami", headers={**forwarded, "X-Origin-Secret": SECRET}).json()
    assert trusted["ip"] == "203.0.113.7"  # the visitor as Vercel recorded it, not the proxy appended after it

    # Without the secret a faked header never reaches the rate limiter: the request is refused outright.
    assert client.get("/api/whoami", headers={"X-Forwarded-For": "1.2.3.4"}).status_code == 403


def test_a_garbage_forwarded_header_falls_back_to_the_socket_address():
    ip = make_client().get("/api/whoami", headers={"X-Origin-Secret": SECRET, "X-Forwarded-For": "not-an-ip"}).json()["ip"]
    assert ip == "testclient"
    assert first_forwarded_ip("2001:db8::1, 10.0.0.1") == "2001:db8::1"
    assert first_forwarded_ip("") is None


def test_a_short_secret_is_rejected():
    with pytest.raises(ValueError):
        OriginGateMiddleware(lambda *a: None, secret="short")
    base = dict(
        app_env="production", debug=False, session_cookie_secure=True,
        allowed_origins_list=["https://trust-weave.vercel.app"], frontend_url="https://trust-weave.vercel.app",
        webauthn_origin="https://trust-weave.vercel.app", webauthn_rp_id="trust-weave.vercel.app",
        signing_private_key="set", totp_encryption_key="set", gemini_api_key="set", smtp_password="set",
    )
    errors, _ = check_production_settings(SimpleNamespace(**base, origin_secret=SecretStr("short")))
    assert any("ORIGIN_SECRET" in e for e in errors)
    assert check_production_settings(SimpleNamespace(**base, origin_secret=SecretStr(SECRET))) == ([], [])


def test_without_the_setting_the_app_is_unchanged():
    from app.main import app
    assert not any(m.cls is OriginGateMiddleware for m in app.user_middleware)
