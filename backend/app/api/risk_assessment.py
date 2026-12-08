from fastapi import APIRouter

from app.schemas.risk_assessment import RiskAssessmentRequest, RiskAssessmentResponse
from app.services.risk_assessment import assess, method_description

router = APIRouter(prefix="/api/risk", tags=["Risk Assessment"])


@router.post("/assess", response_model=RiskAssessmentResponse)
async def assess_risk(payload: RiskAssessmentRequest):
    """Scores one piece of content from fixed-choice answers. Nothing is stored and no outside service is called."""
    return assess(payload)


@router.get("/method")
async def risk_method():
    """The complete scoring table and principles used by /assess."""
    return method_description()