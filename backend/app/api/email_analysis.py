from fastapi import APIRouter, Response

from app.schemas.email_analysis import EmailAnalysisRequest, EmailAnalysisResponse
from app.services.email_analyzer import analyze_email
from app.api.analysis_limits import light_rate_limit

router = APIRouter(prefix="/api/email", tags=["email-analysis"])


@router.post("/analyze", response_model=EmailAnalysisResponse, dependencies=[light_rate_limit])
def analyze(payload: EmailAnalysisRequest, response: Response):
    """
    Rule-based phishing / social-engineering indicator check.

    The pasted email is analysed in memory and never stored or logged, and
    no URL is visited. A plain `def` is used on purpose: FastAPI runs it in a
    worker thread, so the regex work does not block the event loop.
    """
    response.headers["Cache-Control"] = "no-store"
    return analyze_email(payload.text, payload.headers)
