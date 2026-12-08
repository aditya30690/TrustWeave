from typing import Literal

from pydantic import BaseModel, Field, field_validator

MAX_EMAIL_CHARS = 50_000
MAX_HEADER_CHARS = 20_000

RiskLevel = Literal["low", "medium", "high"]
Severity = Literal["low", "medium", "high"]


class EmailAnalysisRequest(BaseModel):
    text: str = Field(max_length=MAX_EMAIL_CHARS)
    headers: str | None = Field(default=None, max_length=MAX_HEADER_CHARS)

    @field_validator("text")
    @classmethod
    def text_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("Paste the email text to analyze.")
        return value

    @field_validator("headers")
    @classmethod
    def blank_headers_become_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        value = value.strip()
        return value or None


class Evidence(BaseModel):
    rule_id: str
    category: str
    severity: Severity
    points: int
    title: str
    detail: str
    count: int
    examples: list[str]


class LinkResult(BaseModel):
    # Defanged (hxxp, [.]) so it can never be clicked or auto-linked.
    display: str
    flags: list[str]


class HeaderSummary(BaseModel):
    provided: bool
    from_display_name: str | None = None
    from_address: str | None = None
    reply_to: str | None = None
    return_path: str | None = None
    spf: str | None = None
    dkim: str | None = None
    dmarc: str | None = None


class AnalyzerInfo(BaseModel):
    method: str
    version: str
    ml_model: bool
    score_note: str
    medium_from: int
    high_from: int


class EmailAnalysisResponse(BaseModel):
    risk_level: RiskLevel
    risk_score: int
    summary: str
    evidence: list[Evidence]
    links: list[LinkResult]
    header_analysis: HeaderSummary
    limitations: list[str]
    analyzer: AnalyzerInfo
