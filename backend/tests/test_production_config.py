"""Regression tests: production settings that broke or weakened the live site must stop the API from starting."""
from types import SimpleNamespace

import pytest

from app.core.production_check import ProductionConfigError, check_production_settings, enforce_production_settings


def settings(**overrides):
    base = dict(
        app_env="production",
        debug=False,
        session_cookie_secure=True,
        allowed_origins_list=["https://trust-weave.vercel.app"],
        frontend_url="https://trust-weave.vercel.app",
        webauthn_origin="https://trust-weave.vercel.app",
        webauthn_rp_id="trust-weave.vercel.app",
        signing_private_key="set",
        totp_encryption_key="set",
        gemini_api_key="set",
        smtp_password="set",
    )
    base.update(overrides)
    return SimpleNamespace(**base)


def test_a_correct_production_configuration_passes():
    assert check_production_settings(settings()) == ([], [])
    enforce_production_settings(settings())  # does not raise


def test_development_is_never_blocked():
    errors, _ = check_production_settings(settings(app_env="development", debug=True, session_cookie_secure=False,
                                                   allowed_origins_list=["http://localhost:5173"]))
    assert errors == []


@pytest.mark.parametrize("override, fragment", [
    (dict(debug=True), "DEBUG"),
    (dict(session_cookie_secure=False), "SESSION_COOKIE_SECURE"),
    (dict(allowed_origins_list=["http://localhost:5173"]), "local address"),
    (dict(allowed_origins_list=["http://trust-weave.vercel.app"]), "https://"),
    (dict(allowed_origins_list=[]), "ALLOWED_ORIGINS is empty"),
    (dict(frontend_url="http://localhost:5173"), "FRONTEND_URL"),
    (dict(webauthn_origin="http://localhost:5173"), "WEBAUTHN_ORIGIN"),
    (dict(webauthn_rp_id="localhost"), "WEBAUTHN_RP_ID"),
    (dict(webauthn_rp_id="example.com"), "WEBAUTHN_RP_ID"),
])
def test_unsafe_production_settings_block_startup(override, fragment):
    errors, _ = check_production_settings(settings(**override))
    assert any(fragment in e for e in errors), errors
    with pytest.raises(ProductionConfigError):
        enforce_production_settings(settings(**override))


def test_missing_optional_secrets_are_warnings_not_errors():
    errors, warnings = check_production_settings(settings(gemini_api_key=None, smtp_password=None))
    assert errors == []
    assert any("GEMINI_API_KEY" in w for w in warnings) and any("SMTP_PASSWORD" in w for w in warnings)


def test_rp_id_may_be_a_parent_domain_of_the_origin():
    errors, _ = check_production_settings(settings(webauthn_origin="https://app.example.com", webauthn_rp_id="example.com",
                                                   allowed_origins_list=["https://app.example.com"],
                                                   frontend_url="https://app.example.com"))
    assert errors == []


# --- The Oracle deployment template must always describe a valid production setup --------------------------------
from pathlib import Path  # noqa: E402

DEPLOY_DIR = Path(__file__).resolve().parents[2] / "deploy" / "oracle"


def _template_values():
    values = {}
    for line in (DEPLOY_DIR / "backend.env.template").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            key, value = line.split("=", 1)
            values[key] = value
    return values


def test_oracle_env_template_passes_the_production_check():
    from app.core.config import Settings

    values = _template_values()
    values = {k: ("placeholder" if v.startswith("REPLACE-") else v) for k, v in values.items()}
    values["SUPABASE_DB_URL"] = "postgresql+asyncpg://user:pw@example.invalid:5432/postgres"
    configured = Settings(_env_file=None, **{k.lower(): v for k, v in values.items()})
    assert check_production_settings(configured) == ([], [])


def test_oracle_env_template_targets_the_live_site_and_holds_no_secrets():
    values = _template_values()
    assert values["WEBAUTHN_RP_ID"] == "trust-weave.vercel.app"
    assert values["WEBAUTHN_ORIGIN"] == values["FRONTEND_URL"] == values["ALLOWED_ORIGINS"] == "https://trust-weave.vercel.app"
    assert values["SESSION_COOKIE_SECURE"] == "true" and values["DEBUG"] == "false"
    for key in ("SUPABASE_DB_URL", "SIGNING_PRIVATE_KEY", "TOTP_ENCRYPTION_KEY", "SMTP_PASSWORD", "GEMINI_API_KEY"):
        assert values[key].startswith("REPLACE-"), f"{key} must stay a placeholder in the repository"


def test_caddy_keeps_the_api_private_behind_https():
    caddy = (DEPLOY_DIR / "Caddyfile.template").read_text(encoding="utf-8")
    script = (DEPLOY_DIR / "setup_server.sh").read_text(encoding="utf-8")
    assert "https://__PUBLIC_IP__" in caddy and "profile shortlived" in caddy
    assert "reverse_proxy 127.0.0.1:8000" in caddy
    # Only requests carrying Vercel's secret reach the API; everything else is refused (no X-Forwarded-For spoofing).
    assert '@from_vercel header X-Origin-Secret "__PROXY_SECRET__"' in caddy
    assert "handle @from_vercel" in caddy and "request_header -X-Origin-Secret" in caddy
    assert 'respond "Forbidden" 403' in caddy
    health = caddy.split("handle /health {", 1)[1].split("}", 1)[0]
    assert "request_header -X-Forwarded-For" in health  # the direct health check never trusts a forwarded address
    assert "s/__PROXY_SECRET__/" in script and 'chmod 600 "$SECRET_FILE"' in script and "chmod 640 /etc/caddy/Caddyfile" in script
    assert "-p 127.0.0.1:8000:7860" in script  # never exposed on a public port without TLS
    assert b"\r\n" not in (DEPLOY_DIR / "setup_server.sh").read_bytes()  # bash on Linux needs LF line endings
