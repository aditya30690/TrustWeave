from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse

from app.core.config import Settings, get_settings
from app.core.database import readiness
from app.services import model_warmup

router = APIRouter()


@router.get("/health")
def health_check(settings: Settings = Depends(get_settings)):
    """Liveness: the API process is running. It does not touch the database."""
    return {
        "status": "ok",
        "service": f"{settings.app_name} backend is healthy",
        "environment": settings.app_env,
    }


@router.get("/health/ready")
async def readiness_check():
    """
    Readiness: can the API serve requests that need the database right now?

    200 when a SELECT 1 succeeds, 503 otherwise. The check is cached for a few seconds and never returns the
    connection string, host or credentials, only a reason code and an explanation.
    """
    ok, state = await readiness()
    body = {
        "status": "ready" if ok else "degraded",
        "database": {
            "available": ok,
            "reason": state.get("reason"),
            "message": state.get("message"),
            "checked_at": state.get("checked_at"),
        },
        # Background loading of the AI models. Informational only: readiness depends on the database.
        "ai_models": {"warmup": model_warmup.status["state"], "models": model_warmup.status["models"]},
    }
    return JSONResponse(status_code=200 if ok else 503, content=body)
