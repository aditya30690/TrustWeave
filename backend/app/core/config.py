from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """
    Central application configuration, loaded from environment variables
    and, in local development, from a .env file.

    Real secrets must live in the local, gitignored .env file
    or in environment variables in production.
    """

    # --- App identity -----------------------------------------------
    app_name: str = "TrustWeave"
    app_env: str = "development"  # "development" | "production"
    debug: bool = True

    # --- Logging ----------------------------------------------------
    log_level: str = "INFO"

    # --- CORS -------------------------------------------------------
    # Comma-separated list of origins allowed to call this API.
    allowed_origins: str = (
        "http://localhost:5173,"
        "http://127.0.0.1:5173,"
        "http://localhost:5174,"
        "http://127.0.0.1:5174"
    )

    # --- Database ---------------------------------------------------
    # Loaded from the .env file.
    supabase_db_url: str

    # --- Persistent login sessions --------------------------------
    session_duration_days: int = 7
    session_cookie_name: str = "trustweave_session"
    session_cookie_secure: bool = False  # Local HTTP development only

    # --- Vercel-only access (tunnel hosting) -----------------------
    # When set, every request except GET /health must carry this value in X-Origin-Secret (added by Vercel's proxy,
    # see frontend/vercel.json and app/core/origin_gate.py). Used when the API is reached through a tunnel; on the
    # Oracle server Caddy performs the same check. Never put it in the repository or a VITE_ variable.
    origin_secret: SecretStr | None = None

    # --- Digital signatures ----------------------------------------
    # Base64 text of the 32-byte Ed25519 private key that signs provenance
    # records. Create it once with scripts/generate_signing_key.py and keep it
    # in the gitignored .env file or the host's secret store. It is optional so
    # the rest of the app starts without it; the signing endpoints answer 503
    # until it is set. SecretStr keeps it out of repr() and logs.
    signing_private_key: SecretStr | None = None
    # --- Two-Factor Authentication -------------------------------
    totp_encryption_key: SecretStr | None = None

    # --- Email service (SMTP, e.g. a free Gmail account) -----------
    # For Gmail: turn on 2-Step Verification, create an App Password
    # (Google Account > Security > App passwords) and put it in SMTP_PASSWORD
    # in the gitignored .env file. Your normal Gmail password will not work.
    # Optional so the app starts without it; emails fail (and the endpoints
    # handle that) until the username and password are set.
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = 587  # STARTTLS
    smtp_username: str | None = None
    smtp_password: SecretStr | None = None
    smtp_from_email: str | None = None  # defaults to smtp_username
    smtp_timeout_seconds: int = 15
    frontend_url: str = "http://localhost:5173"
        # --- WebAuthn / Passkeys ---------------------------------------
    webauthn_rp_id: str = "localhost"
    webauthn_rp_name: str = "TrustWeave"
    webauthn_origin: str = "http://localhost:5173"

    # --- AI model start-up -----------------------------------------
    # What to load in a background thread right after the API starts (startup and requests are never blocked):
    #   "none"   load every model on first use
    #   "light"  (default) only Detectra (small ONNX model, ~0.6 s); Smaug, UnivFD and VoiceGuard load on first use
    #   "all"    also Smaug and UnivFD (and VoiceGuard if PRELOAD_VOICEGUARD=true): no first-use wait (~1 minute),
    #            but about 7 GB (+1.8 GB VoiceGuard) is held from startup. Skipped automatically when less than
    #            AI_PRELOAD_MIN_FREE_GB of RAM is available. Use it on a server with enough memory, not on a busy laptop.
    ai_model_preload: str = "light"
    preload_voiceguard: bool = False
    ai_preload_min_free_gb: float = 10.0
    # Release Smaug/UnivFD after this many minutes without use (0 = keep them loaded). They load again on next use.
    # Useful on a machine with little memory, such as the laptop running the temporary tunnel demo.
    model_idle_unload_minutes: float = 0
    # VoiceGuard runs in its own Python environment (see voice_detection/). Override for another install location.
    voiceguard_python: str = r"E:\TrustWave\voice_detection\.venv\Scripts\python.exe"
    voiceguard_dir: str = r"E:\TrustWave\voice_detection"

    # --- Weave AI (Google Gemini) ----------------------------------
    # Put the key in GEMINI_API_KEY in the gitignored .env file or the host's
    # secret store. It is optional so the rest of the app starts without it;
    # the Weave AI endpoint should answer 503 until it is set. SecretStr keeps
    # it out of repr() and logs.
    gemini_api_key: SecretStr | None = None
    gemini_model: str = "gemini-3.6-flash"
    gemini_fallback_model: str = "gemini-3.5-flash"
    gemini_timeout_seconds: int = 30
    gemini_max_retries: int = 2

    @property
    def allowed_origins_list(self) -> list[str]:
        return [
            origin.strip()
            for origin in self.allowed_origins.split(",")
            if origin.strip()
        ]

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    """
    Returns a single cached Settings instance for the life of the process.
    """
    return Settings()
