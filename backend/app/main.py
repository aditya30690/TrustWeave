import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import get_settings
from app.core.production_check import enforce_production_settings
from app.core.origin_gate import OriginGateMiddleware
from app.core.body_limit import BodySizeLimitMiddleware
from app.core.database import PUBLIC_MESSAGE, DatabaseUnavailableError, close_engine, keep_connection_warm, wait_for_database
from app.core.logging import setup_logging
from app.core.temp_storage import configure_temp_dir
from app.api import auth, email_analysis, health, image_analysis, signatures, verification, ai_image_analysis, payment_analysis, passkeys, weave_ai, two_factor
from app.api import ai_video_analysis
from app.api import voice_analysis
from app.api import risk_assessment
from app.api import avatar
from app.api import security_center
from app.api import research
from app.services.model_warmup import start_background_warmup
from app.services.model_memory import start_idle_release
from app.services.voiceguard_client import VoiceGuardClient

@asynccontextmanager
async def lifespan(app: FastAPI):
    # Refuse to start in production with settings that cannot work online or weaken security (see production_check.py).
    enforce_production_settings(get_settings())

    # A bounded check (a few attempts with backoff). If the database is unreachable the API still starts, so the
    # website can show a clear "database unavailable" message instead of "Failed to fetch"; database endpoints answer
    # 503 and recover on their own when the database is reachable again.
    await wait_for_database()

    # Uploaded videos and audio are analysed from a temporary file on the project drive (deleted after each request).
    configure_temp_dir()

    settings = get_settings()
    app.state.voiceguard = VoiceGuardClient(
        python_exe=settings.voiceguard_python,
        worker_dir=settings.voiceguard_dir,
        timeout=120,
    )

    # Background model loading (AI_MODEL_PRELOAD = none | light | all, see config.py). Never blocks startup.
    start_background_warmup(
        mode=settings.ai_model_preload,
        voiceguard_client=app.state.voiceguard if settings.preload_voiceguard else None,
        min_free_gb=settings.ai_preload_min_free_gb,
    )

    start_idle_release(settings.model_idle_unload_minutes)

    # Keeps one database connection warm (SELECT 1 every 2 minutes) so a sign-in after a quiet spell does not wait
    # ~2.5 s for a new connection to Supabase.
    keepalive = asyncio.create_task(keep_connection_warm())

    try:
        yield
    finally:
        keepalive.cancel()
        app.state.voiceguard.close()
        await close_engine()


async def validation_error_handler(request: Request, exc: RequestValidationError):
    # FastAPI's default 422 body echoes the submitted value, which would
    # send a rejected password straight back to the client (and into any
    # proxy/APM logs). Return only the field name and the message.
    errors = [
        {
            "field": ".".join(str(part) for part in error["loc"][1:]),
            "message": str(error["msg"]).removeprefix("Value error, "),
        }
        for error in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": errors})


async def database_unavailable_handler(request: Request, exc: DatabaseUnavailableError):
    # Registered on the app, so the response passes through the CORS middleware and the browser can read it.
    return JSONResponse(
        status_code=503,
        content={"detail": PUBLIC_MESSAGE, "code": "database_unavailable"},
        headers={"Retry-After": "30"},
    )


def create_app() -> FastAPI:
    settings = get_settings()
    setup_logging(settings)

    app = FastAPI(
        title=settings.app_name,
        debug=settings.debug,
        lifespan=lifespan,
    )

    # CSRF defence (added first, so it runs inside CORS and its 403 is readable by the browser): a state-changing
    # request that carries an Origin header must come from one of TrustWeave's own front-end origins. SameSite=Lax
    # already keeps the session cookie off cross-site requests; this rejects them explicitly as well. Requests without
    # an Origin header (curl, server-to-server, tests) are not browser cross-site requests and are not affected.
    allowed_origins = set(settings.allowed_origins_list)

    @app.middleware("http")
    async def reject_foreign_origins(request: Request, call_next):
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            origin = request.headers.get("origin")
            if origin and origin != "null" and origin not in allowed_origins:
                return JSONResponse(status_code=403, content={"detail": "Request origin not allowed."})
            if origin == "null":
                return JSONResponse(status_code=403, content={"detail": "Request origin not allowed."})
        return await call_next(request)

    # Upload cap (60 MB): oversized bodies are refused before they reach temporary storage. Inside CORS, so the
    # browser can read the 413.
    app.add_middleware(BodySizeLimitMiddleware)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # Added last, so it is the outermost layer: without Vercel's secret nothing else (CORS, routes, database) runs.
    if settings.origin_secret is not None:
        app.add_middleware(OriginGateMiddleware, secret=settings.origin_secret.get_secret_value())

    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(DatabaseUnavailableError, database_unavailable_handler)

    app.include_router(health.router)
    app.include_router(auth.router)
    app.include_router(avatar.router)
    app.include_router(security_center.router)
    app.include_router(passkeys.router)
    app.include_router(two_factor.router)
    app.include_router(verification.router)
    app.include_router(email_analysis.router)
    app.include_router(image_analysis.router)
    app.include_router(ai_image_analysis.router)
    app.include_router(ai_video_analysis.router)
    app.include_router(voice_analysis.router)
    app.include_router(risk_assessment.router)
    app.include_router(signatures.router)
    app.include_router(payment_analysis.router)
    app.include_router(weave_ai.router)
    app.include_router(research.router)

    return app


app = create_app()