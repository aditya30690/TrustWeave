"""Security audit finding 3: per-IP limits on the public analysis endpoints."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import (ai_image_analysis, ai_video_analysis, analysis_limits, email_analysis, image_analysis,
                     payment_analysis, risk_assessment, voice_analysis)

MODEL_ROUTES = {"/api/ai-image/analyze", "/api/ai-video/analyze", "/api/voice/analyze",
                "/api/image/analyze", "/api/image/compare"}  # the image endpoints also run the detectors
LIGHT_ROUTES = {"/api/payment/analyze", "/api/email/analyze", "/api/risk/assess"}


def _budget(route):
    for dependency in route.dependant.dependencies:
        if dependency.call is analysis_limits.model_rate_limit.dependency:
            return "model"
        if dependency.call is analysis_limits.light_rate_limit.dependency:
            return "light"
    return None


def test_every_public_analysis_endpoint_has_its_budget():
    modules = (ai_image_analysis, ai_video_analysis, voice_analysis, image_analysis, payment_analysis,
               email_analysis, risk_assessment)
    routes = {r.path: r for m in modules for r in m.router.routes if "POST" in getattr(r, "methods", ())}
    assert {path: _budget(routes[path]) for path in MODEL_ROUTES} == {path: "model" for path in MODEL_ROUTES}
    assert {path: _budget(routes[path]) for path in LIGHT_ROUTES} == {path: "light" for path in LIGHT_ROUTES}


def _email_client():
    app = FastAPI()
    app.include_router(email_analysis.router)
    app.include_router(risk_assessment.router)
    return TestClient(app)


def test_the_light_budget_refuses_with_429_and_retry_after(monkeypatch):
    monkeypatch.setattr(analysis_limits.light_limiter, "_max_per_account", 3)
    monkeypatch.setattr(analysis_limits.light_limiter, "_max_per_ip", 3)
    client = _email_client()
    codes = [client.post("/api/email/analyze", json={"text": "Hello, see you at lunch."}).status_code for _ in range(4)]
    assert codes == [200, 200, 200, 429]
    refused = client.post("/api/email/analyze", json={"text": "Hello"})
    assert refused.status_code == 429 and int(refused.headers["retry-after"]) > 0
    assert "Too many analyses" in refused.json()["detail"]


def test_budgets_are_per_ip_and_separate():
    limiter = analysis_limits.model_limiter
    for _ in range(analysis_limits.MODEL_MAX_PER_IP):
        assert limiter.start_attempt("203.0.113.1", "model")[0] is not None
    assert limiter.start_attempt("203.0.113.1", "model")[0] is None          # this address is over
    assert limiter.start_attempt("203.0.113.2", "model")[0] is not None      # another address is not
    assert analysis_limits.light_limiter.start_attempt("203.0.113.1", "light")[0] is not None  # other budget


@pytest.mark.parametrize("limit", [analysis_limits.MODEL_MAX_PER_IP, analysis_limits.LIGHT_MAX_PER_IP])
def test_limits_match_the_documented_budget(limit):
    assert limit in (20, 60) and analysis_limits.WINDOW_SECONDS == 600
