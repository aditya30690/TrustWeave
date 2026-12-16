"""Production configuration check.

When APP_ENV=production the API refuses to start with settings that would silently break or weaken the live site
(for example a localhost CORS origin, a non-Secure session cookie or passkeys bound to localhost). The previous
deployment failures came from configuration that "worked" locally but not online, so these are checked at startup
instead of being discovered by users. Optional features that are simply not configured (Gemini, SMTP, signing key)
are reported as warnings: their endpoints already answer 503 with a clear message.
"""
from __future__ import annotations

import logging
from urllib.parse import urlparse

logger = logging.getLogger(__name__)

LOCAL_HOSTS = {"localhost", "127.0.0.1", "0.0.0.0", "::1"}


class ProductionConfigError(RuntimeError):
    """Raised at startup when APP_ENV=production and the configuration is unsafe or cannot work online."""


def _host(url: str) -> str:
    return (urlparse(url).hostname or "").lower()


def check_production_settings(settings) -> tuple[list[str], list[str]]:
    """Returns (errors, warnings). Errors block a production start; warnings are logged."""
    errors: list[str] = []
    warnings: list[str] = []
    if str(settings.app_env).lower() != "production":
        return errors, warnings

    if settings.debug:
        errors.append("DEBUG must be false in production (debug pages can reveal internals).")
    if not settings.session_cookie_secure:
        errors.append("SESSION_COOKIE_SECURE must be true in production (the session cookie must only travel over HTTPS).")

    origins = settings.allowed_origins_list
    if not origins:
        errors.append("ALLOWED_ORIGINS is empty: the website could not call the API.")
    for origin in origins:
        if _host(origin) in LOCAL_HOSTS:
            errors.append(f"ALLOWED_ORIGINS contains a local address ({origin}).")
        elif not origin.startswith("https://"):
            errors.append(f"ALLOWED_ORIGINS must use https:// ({origin}).")

    for name in ("frontend_url", "webauthn_origin"):
        value = str(getattr(settings, name) or "")
        if not value.startswith("https://") or _host(value) in LOCAL_HOSTS:
            errors.append(f"{name.upper()} must be the public https:// address of the website (got {value!r}).")

    rp_id = str(settings.webauthn_rp_id or "").lower()
    origin_host = _host(str(settings.webauthn_origin or ""))
    if rp_id in LOCAL_HOSTS or not rp_id:
        errors.append("WEBAUTHN_RP_ID must be the website's domain, not localhost.")
    elif origin_host and not (origin_host == rp_id or origin_host.endswith("." + rp_id)):
        errors.append(f"WEBAUTHN_RP_ID ({rp_id}) must equal or be a parent of the WEBAUTHN_ORIGIN host ({origin_host}).")
    if settings.webauthn_origin and origins and settings.webauthn_origin not in origins:
        warnings.append("WEBAUTHN_ORIGIN is not listed in ALLOWED_ORIGINS.")

    origin_secret = getattr(settings, "origin_secret", None)
    if origin_secret is not None and len(origin_secret.get_secret_value()) < 32:
        errors.append("ORIGIN_SECRET must be at least 32 characters (it is the only thing keeping the API Vercel-only).")

    optional = {
        "signing_private_key": "digital signatures",
        "totp_encryption_key": "two-factor authentication",
        "gemini_api_key": "the Weave AI assistant",
        "smtp_password": "verification and password-reset emails",
    }
    for name, feature in optional.items():
        if not getattr(settings, name, None):
            warnings.append(f"{name.upper()} is not set: {feature} will answer 503 until it is configured.")
    return errors, warnings


def enforce_production_settings(settings) -> None:
    errors, warnings = check_production_settings(settings)
    for message in warnings:
        logger.warning("Production configuration: %s", message)
    if errors:
        for message in errors:
            logger.error("Production configuration: %s", message)
        raise ProductionConfigError("Unsafe production configuration: " + " | ".join(errors))
