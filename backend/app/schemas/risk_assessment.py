"""Request and response shapes for the content-trust risk assessment (POST /api/risk/assess)."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ContentType = Literal["image", "audio", "video", "document", "message", "payment_proof", "other"]
Source = Literal["verified_direct", "known_unverified_channel", "unknown_sender", "public_web_social", "forwarded_chain", "unknown"]
YesNo = Literal["yes", "no", "unknown"]
IntegrityCheck = Literal["match", "mismatch", "no_saved_record", "not_run"]
MetadataCheck = Literal["present", "missing", "not_run"]
AiImageCheck = Literal["likely_authentic", "inconclusive", "likely_ai_generated", "not_run"]
# Where the AI image result came from: typed in by the user ("manual", the default) or produced by running the attached
# image through TrustWeave's AI image analysis ("automatic"). It only changes how the evidence is worded.
AiImageSource = Literal["manual", "automatic"]
VoiceCheck = Literal["bonafide", "spoof", "not_run"]
PaymentCheck = Literal["no_indicators", "indicators_found", "not_run"]

IMAGE_LIKE = {"image", "payment_proof"}
AUDIO_LIKE = {"audio", "video"}


class RiskAssessmentRequest(BaseModel):
    """What the user knows about one piece of content. Every answer is a fixed choice, so nothing free-form is scored."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    title: str | None = Field(default=None, max_length=80)
    content_type: ContentType

    source: Source = "unknown"
    asks_for_money_or_credentials: YesNo = "unknown"
    creates_urgency_or_pressure: YesNo = "unknown"
    sender_identity_confirmed: YesNo = "unknown"
    high_stakes: YesNo = "unknown"

    integrity_check: IntegrityCheck = "not_run"
    metadata_check: MetadataCheck = "not_run"
    ai_image_check: AiImageCheck = "not_run"
    ai_image_source: AiImageSource = "manual"
    voice_check: VoiceCheck = "not_run"
    payment_check: PaymentCheck = "not_run"

    @field_validator("title")
    @classmethod
    def clean_title(cls, value):
        if value is None or value == "":
            return None
        if any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError("The title must not contain control characters.")
        return value

    @model_validator(mode="after")
    def checks_must_fit_the_content(self):
        if self.content_type not in IMAGE_LIKE:
            if self.metadata_check != "not_run":
                raise ValueError("metadata_check applies only to image or payment screenshot content.")
            if self.ai_image_check != "not_run":
                raise ValueError("ai_image_check applies only to image or payment screenshot content.")
        if self.ai_image_source == "automatic" and self.ai_image_check == "not_run":
            raise ValueError("ai_image_source can be 'automatic' only when an AI image result is given.")
        if self.content_type not in AUDIO_LIKE and self.voice_check != "not_run":
            raise ValueError("voice_check applies only to audio or video content.")
        if self.content_type != "payment_proof" and self.payment_check != "not_run":
            raise ValueError("payment_check applies only to payment screenshot content.")
        return self


class RiskItem(BaseModel):
    id: str
    category: Literal["source", "behaviour", "technical"]
    title: str
    severity: Literal["low", "medium", "high", "critical"]
    priority: int
    points: int
    evidence: str
    why: str
    mitigations: list[str]


class UnknownItem(BaseModel):
    id: str
    title: str
    why_it_matters: str
    how_to_find_out: str


class PositiveItem(BaseModel):
    """A reassuring finding. It can earn a small fixed deduction, limited as described in the scoring method."""

    id: str
    title: str
    note: str
    nominal_deduction: int  # the fixed amount this finding is worth in the scoring table
    applied_deduction: int  # the amount that was actually deducted after the limits were applied (never more)


class Recommendation(BaseModel):
    priority: int
    kind: Literal["mitigation", "information_gap"]
    action: str
    addresses: list[str]


class Coverage(BaseModel):
    answered: int
    total: int
    percent: int
    confidence: Literal["low", "medium", "high"]
    note: str


class RiskAssessmentResponse(BaseModel):
    method_version: str
    assessed_at: str
    title: str | None
    content_type: str
    # Score breakdown: final score = min(100, gross_risk_points - deduction_points).
    score: int  # the final score, 0 to 100
    gross_risk_points: int  # sum of the matched risk rules, before any deduction
    deduction_points: int  # total deducted for positive findings (after the limits below)
    raw_points: int  # gross_risk_points - deduction_points, before the cap at 100
    capped: bool  # True when raw_points was above 100
    protected_points: int  # points of high and critical risks, which deductions can never reduce
    offsettable_points: int  # points of low and medium risks, the only ones deductions can reduce
    deduction_cap: int  # the most that can ever be deducted in total
    deduction_note: str  # plain-language account of how the deductions were limited
    level: Literal["low", "medium", "high", "critical"]
    level_label: str
    level_description: str
    summary: str
    category_points: dict[str, int]
    risks: list[RiskItem]
    unknowns: list[UnknownItem]
    positives: list[PositiveItem]
    recommendations: list[Recommendation]
    coverage: Coverage
    limitations: list[str]