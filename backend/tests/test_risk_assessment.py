"""Tests for the content-trust risk assessment (rule engine and /api/risk endpoints).

Run from E:\\TrustWave\\backend:
    .\\.venv\\Scripts\\python.exe -m pytest tests\\test_risk_assessment.py -v

No database, model or network is involved, so these tests are fast and repeatable.
"""

import random

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import risk_assessment as route
from app.schemas.risk_assessment import AUDIO_LIKE, IMAGE_LIKE, RiskAssessmentRequest
from app.services import risk_assessment as engine

SAFE = {
    "content_type": "document",
    "source": "verified_direct",
    "asks_for_money_or_credentials": "no",
    "creates_urgency_or_pressure": "no",
    "sender_identity_confirmed": "yes",
    "high_stakes": "no",
    "integrity_check": "match",
}

SCAM = {
    "content_type": "message",
    "source": "unknown_sender",
    "asks_for_money_or_credentials": "yes",
    "creates_urgency_or_pressure": "yes",
    "sender_identity_confirmed": "no",
    "high_stakes": "yes",
    "integrity_check": "not_run",
}


@pytest.fixture()
def client():
    app = FastAPI()
    app.include_router(route.router)
    return TestClient(app)


def run(payload):
    return engine.assess(RiskAssessmentRequest(**payload))


# ---------------------------------------------------------------- scoring


def test_fully_safe_answers_give_zero_and_low():
    result = run(SAFE)
    assert result.score == 0 and result.level == "low"
    assert result.risks == [] and result.unknowns == []
    assert result.coverage.percent == 100 and result.coverage.confidence == "high"
    assert {item.id for item in result.positives} >= {"POS_SOURCE_VERIFIED", "POS_INTEGRITY_MATCH"}


def test_scam_pattern_scores_critical_with_exact_points():
    result = run(SCAM)
    # unknown sender 15 + money 20 + combo 10 + urgency 12 + identity 10 + high stakes 8
    assert result.raw_points == 75 and result.score == 75
    assert result.level == "critical" and result.capped is False
    assert [risk.id for risk in result.risks][0] == "CTX_MONEY_OR_CREDENTIALS"


def test_integrity_mismatch_alone_is_medium_but_critical_severity():
    result = run({**SAFE, "integrity_check": "mismatch"})
    assert result.score == 30 and result.level == "medium"
    assert result.risks[0].id == "TECH_INTEGRITY_MISMATCH" and result.risks[0].severity == "critical"


def test_score_is_capped_at_100():
    result = run({**SCAM, "content_type": "payment_proof", "integrity_check": "mismatch", "payment_check": "indicators_found",
                  "ai_image_check": "likely_ai_generated", "metadata_check": "missing"})
    assert result.raw_points == 151 and result.score == 100 and result.capped is True and result.level == "critical"


def test_unknown_answers_add_no_points_and_are_listed_separately():
    unknown = run({"content_type": "image"})
    assert unknown.score == 0 and unknown.risks == []
    assert len(unknown.unknowns) == 8  # 5 context factors + integrity + metadata + ai image
    assert unknown.coverage.percent == 0 and unknown.coverage.confidence == "low"
    answered_no = run({**SCAM, "asks_for_money_or_credentials": "unknown"})
    assert answered_no.score == 75 - 20 - 10  # no money rule and no combo rule, and no penalty for the unknown


def test_serious_risk_is_not_cancelled_by_positive_findings():
    without = run({**SCAM, "integrity_check": "not_run"})
    with_match = run({**SCAM, "integrity_check": "match"})
    assert without.score == 75
    assert with_match.deduction_points == 8 and with_match.score == 67
    assert with_match.score >= with_match.protected_points


def test_no_saved_record_is_an_unknown_not_a_risk():
    result = run({**SAFE, "integrity_check": "no_saved_record"})
    assert result.score == 0
    assert any(item.id == "UNKNOWN_INTEGRITY_CHECK" for item in result.unknowns)


def test_money_request_from_confirmed_known_sender_has_no_combo_rule():
    result = run({**SAFE, "asks_for_money_or_credentials": "yes"})
    ids = [risk.id for risk in result.risks]
    assert "CTX_MONEY_OR_CREDENTIALS" in ids and "COMBO_MONEY_UNCONFIRMED" not in ids


def test_same_answers_always_give_the_same_result():
    first, second = run(SCAM), run(SCAM)
    assert first.model_dump(exclude={"assessed_at"}) == second.model_dump(exclude={"assessed_at"})


def test_risks_are_ordered_by_points_with_priorities_one_to_n():
    result = run(SCAM)
    assert [risk.priority for risk in result.risks] == list(range(1, len(result.risks) + 1))
    points = [risk.points for risk in result.risks]
    assert points == sorted(points, reverse=True)


def test_recommendations_are_unique_prioritised_and_separate_from_risks():
    result = run({**SAFE, "integrity_check": "mismatch", "high_stakes": "yes"})
    actions = [item.action for item in result.recommendations]
    assert len(actions) == len(set(actions))
    assert result.recommendations[0].priority == 1 and result.recommendations[0].kind == "mitigation"
    gaps = run({"content_type": "document"}).recommendations
    assert gaps and all(item.kind == "information_gap" for item in gaps)


def test_score_always_equals_sum_of_listed_points_and_level_matches_thresholds():
    rng = random.Random(7)
    schema = RiskAssessmentRequest.model_fields
    for _ in range(400):
        content_type = rng.choice(["image", "audio", "video", "document", "message", "payment_proof", "other"])
        payload = {"content_type": content_type}
        for name in ("source", "asks_for_money_or_credentials", "creates_urgency_or_pressure", "sender_identity_confirmed", "high_stakes", "integrity_check"):
            payload[name] = rng.choice(schema[name].annotation.__args__)
        if content_type in IMAGE_LIKE:
            payload["metadata_check"] = rng.choice(schema["metadata_check"].annotation.__args__)
            payload["ai_image_check"] = rng.choice(schema["ai_image_check"].annotation.__args__)
        if content_type in AUDIO_LIKE:
            payload["voice_check"] = rng.choice(schema["voice_check"].annotation.__args__)
        if content_type == "payment_proof":
            payload["payment_check"] = rng.choice(schema["payment_check"].annotation.__args__)
        result = run(payload)
        gross = sum(risk.points for risk in result.risks)
        protected = sum(risk.points for risk in result.risks if risk.severity in ("high", "critical"))
        assert result.gross_risk_points == gross
        assert result.protected_points == protected and result.offsettable_points == gross - protected
        assert 0 <= result.deduction_points <= min(result.deduction_cap, result.offsettable_points)
        assert result.raw_points == gross - result.deduction_points
        assert result.score == min(100, result.raw_points)
        assert 0 <= result.score <= 100 and result.score >= min(100, protected)
        assert sum(item.applied_deduction for item in result.positives) == result.deduction_points
        assert all(0 <= item.applied_deduction <= item.nominal_deduction for item in result.positives)
        assert sum(result.category_points.values()) == gross
        low, high, level, _, _ = next(row for row in engine.LEVELS if row[0] <= result.score <= row[1])
        assert result.level == level
        assert 0 <= result.coverage.percent <= 100


def test_levels_cover_0_to_100_without_gaps():
    covered = []
    for low, high, *_ in engine.LEVELS:
        covered += list(range(low, high + 1))
    assert covered == list(range(0, 101))


# ---------------------------------------------------------------- validation


@pytest.mark.parametrize(
    "extra",
    [
        {"content_type": "image", "voice_check": "spoof"},
        {"content_type": "document", "ai_image_check": "likely_ai_generated"},
        {"content_type": "document", "metadata_check": "missing"},
        {"content_type": "audio", "payment_check": "indicators_found"},
        {"content_type": "image", "payment_check": "no_indicators"},
    ],
)
def test_checks_that_do_not_fit_the_content_type_are_refused(client, extra):
    assert client.post("/api/risk/assess", json=extra).status_code == 422


@pytest.mark.parametrize(
    "bad",
    [
        {},  # content_type is required
        {"content_type": "spreadsheet"},
        {"content_type": "image", "source": "my_friend"},
        {"content_type": "image", "high_stakes": "maybe"},
        {"content_type": "image", "surprise": 1},  # unknown fields are refused
        {"content_type": "image", "title": "x" * 81},
        {"content_type": "image", "title": "line\nbreak"},
        {"content_type": "image", "title": 5},
    ],
)
def test_invalid_input_is_refused(client, bad):
    assert client.post("/api/risk/assess", json=bad).status_code == 422


def test_invalid_json_and_wrong_method_are_refused(client):
    assert client.post("/api/risk/assess", content="not json", headers={"content-type": "application/json"}).status_code == 422
    assert client.get("/api/risk/assess").status_code == 405


def test_title_is_trimmed_and_blank_becomes_none(client):
    assert client.post("/api/risk/assess", json={"content_type": "image", "title": "  Taxi photo  "}).json()["title"] == "Taxi photo"
    assert client.post("/api/risk/assess", json={"content_type": "image", "title": "   "}).json()["title"] is None


# ---------------------------------------------------------------- positive findings and deductions


def test_positive_findings_reduce_low_and_medium_risks():
    forwarded = {"content_type": "document", "source": "forwarded_chain"}
    before = run(forwarded)
    after = run({**forwarded, "integrity_check": "match"})
    assert before.gross_risk_points == after.gross_risk_points == 10
    assert (before.score, after.deduction_points, after.score) == (10, 8, 2)


def test_deduction_never_exceeds_the_risk_points_it_can_offset():
    result = run({"content_type": "document", "source": "forwarded_chain", "integrity_check": "match", "sender_identity_confirmed": "yes"})
    assert result.offsettable_points == 10 and result.deduction_points == 10 and result.score == 0
    assert "limited" in result.deduction_note.lower()


def test_serious_risk_is_never_cancelled():
    result = run({"content_type": "message", "source": "verified_direct", "asks_for_money_or_credentials": "yes",
                  "sender_identity_confirmed": "yes", "integrity_check": "match"})
    assert result.gross_risk_points == 20 and result.protected_points == 20
    assert result.deduction_points == 0 and result.score == 20
    assert "high or critical" in result.deduction_note


def test_mixed_case_offsets_only_the_offsettable_part():
    result = run({"content_type": "document", "source": "forwarded_chain", "integrity_check": "mismatch", "sender_identity_confirmed": "yes"})
    assert (result.gross_risk_points, result.protected_points, result.offsettable_points) == (40, 30, 10)
    assert (result.deduction_points, result.score) == (5, 35)


def test_total_deduction_is_capped():
    result = run({"content_type": "image", "source": "verified_direct", "sender_identity_confirmed": "yes",
                  "integrity_check": "match", "metadata_check": "present", "ai_image_check": "likely_authentic",
                  "creates_urgency_or_pressure": "yes", "high_stakes": "yes"})
    assert result.offsettable_points >= engine.DEDUCTION_CAP
    assert result.deduction_points == engine.DEDUCTION_CAP
    assert result.score == result.gross_risk_points - engine.DEDUCTION_CAP
    assert "cap" in result.deduction_note


def test_unknown_answers_deduct_nothing():
    result = run({"content_type": "document", "source": "forwarded_chain"})
    assert result.deduction_points == 0 and result.positives == [] and result.score == 10
    assert result.deduction_note


def test_embedded_metadata_is_a_small_positive():
    result = run({"content_type": "image", "source": "forwarded_chain", "metadata_check": "present"})
    item = next(item for item in result.positives if item.id == "POS_METADATA_PRESENT")
    assert item.nominal_deduction == 2 and item.applied_deduction == 2
    assert result.score == result.gross_risk_points - 2


def test_absence_of_a_risk_is_not_deducted_twice():
    result = run({"content_type": "message", "source": "forwarded_chain", "asks_for_money_or_credentials": "no", "creates_urgency_or_pressure": "no"})
    for finding in ("POS_NO_MONEY_REQUEST", "POS_NO_URGENCY"):
        assert next(item for item in result.positives if item.id == finding).nominal_deduction == 0
    assert result.deduction_points == 0


def test_summary_and_method_version_mention_the_deductions():
    result = run({"content_type": "document", "source": "forwarded_chain", "integrity_check": "match"})
    assert "10 risk points" in result.summary and "8 deducted" in result.summary
    assert result.method_version == "1.1"


# ---------------------------------------------------------------- endpoints


def test_assess_endpoint_returns_the_structured_result(client):
    response = client.post("/api/risk/assess", json=SCAM)
    assert response.status_code == 200
    body = response.json()
    for key in ("score", "level", "level_label", "summary", "risks", "unknowns", "positives", "recommendations",
                "coverage", "limitations", "method_version", "assessed_at", "category_points",
                "gross_risk_points", "deduction_points", "raw_points", "protected_points", "offsettable_points", "deduction_cap", "deduction_note"):
        assert key in body
    assert body["score"] == 75 and body["level"] == "critical"
    assert body["risks"][0]["why"] and body["risks"][0]["mitigations"] and body["risks"][0]["evidence"]


def test_method_endpoint_matches_the_rules_actually_used(client):
    body = client.get("/api/risk/method").json()
    assert len(body["rules"]) == len(engine.RULES)
    assert {rule["id"]: rule["points"] for rule in body["rules"]} == {rule_id: rule.points for rule_id, rule in engine.RULES.items()}
    assert body["levels"][0]["min"] == 0 and body["levels"][-1]["max"] == 100


def test_method_endpoint_lists_the_deduction_rules_actually_used(client):
    body = client.get("/api/risk/method").json()
    assert body["method_version"] == "1.1"
    deductions = body["deductions"]
    assert deductions["cap"] == engine.DEDUCTION_CAP
    assert {rule["id"]: rule["points"] for rule in deductions["rules"]} == {key: value[2] for key, value in engine.POSITIVES.items()}
    assert set(deductions["protected_severities"]) == {"high", "critical"}


# ---------------------------------------------------------------- AI image result source (manual or automatic)

AUTOMATIC_WORDING = "The attached image was analysed automatically by TrustWeave's AI image check, which"


def test_ai_image_source_defaults_to_manual():
    assert RiskAssessmentRequest(content_type="image").ai_image_source == "manual"


def test_manual_ai_result_keeps_the_original_wording():
    likely_ai = run({"content_type": "image", "ai_image_check": "likely_ai_generated"}).risks[0]
    assert likely_ai.id == "TECH_AI_LIKELY_AI"
    assert likely_ai.evidence == "You entered that the AI image check said Likely AI-Generated."
    inconclusive = run({"content_type": "image", "ai_image_check": "inconclusive"}).risks[0]
    assert inconclusive.evidence == "You entered that the AI image check was Inconclusive."


def test_automatic_ai_result_says_it_was_analysed_automatically():
    base = {"content_type": "image", "ai_image_source": "automatic"}
    likely_ai = run({**base, "ai_image_check": "likely_ai_generated"}).risks[0]
    assert likely_ai.evidence == f"{AUTOMATIC_WORDING} said Likely AI-Generated."
    inconclusive = run({**base, "ai_image_check": "inconclusive"}).risks[0]
    assert inconclusive.evidence == f"{AUTOMATIC_WORDING} was Inconclusive."
    assert "You entered" not in likely_ai.evidence and "You entered" not in inconclusive.evidence


@pytest.mark.parametrize("check,points", [("likely_ai_generated", 18), ("inconclusive", 4), ("likely_authentic", 0)])
def test_automatic_and_manual_ai_results_score_the_same(check, points):
    manual = run({"content_type": "image", "ai_image_check": check})
    automatic = run({"content_type": "image", "ai_image_check": check, "ai_image_source": "automatic"})
    assert manual.score == automatic.score == points
    assert [risk.id for risk in manual.risks] == [risk.id for risk in automatic.risks]
    assert [risk.points for risk in manual.risks] == [risk.points for risk in automatic.risks]
    assert manual.coverage == automatic.coverage


def test_automatic_likely_authentic_is_a_positive_not_a_risk():
    result = run({"content_type": "image", "ai_image_check": "likely_authentic", "ai_image_source": "automatic"})
    assert result.score == 0 and result.risks == []
    assert any(item.id == "POS_AI_LIKELY_AUTHENTIC" for item in result.positives)


def test_automatic_source_also_works_for_a_payment_screenshot():
    result = run({"content_type": "payment_proof", "ai_image_check": "likely_ai_generated", "ai_image_source": "automatic"})
    assert result.score == 18
    assert result.risks[0].evidence.startswith(AUTOMATIC_WORDING)


def test_ai_image_unknown_suggests_attaching_the_image():
    unknown = next(item for item in run({"content_type": "image"}).unknowns if item.id == "UNKNOWN_AI_IMAGE_CHECK")
    assert "Attach the image" in unknown.how_to_find_out


@pytest.mark.parametrize(
    "bad",
    [
        {"content_type": "image", "ai_image_source": "automatic"},  # automatic, but no result given
        {"content_type": "image", "ai_image_source": "automatic", "ai_image_check": "not_run"},
        {"content_type": "document", "ai_image_source": "automatic", "ai_image_check": "likely_ai_generated"},
        {"content_type": "image", "ai_image_source": "robot", "ai_image_check": "inconclusive"},
        {"content_type": "image", "ai_image_source": None, "ai_image_check": "inconclusive"},
    ],
)
def test_invalid_ai_image_source_is_refused(client, bad):
    assert client.post("/api/risk/assess", json=bad).status_code == 422


def test_request_without_the_new_field_still_works(client):
    response = client.post("/api/risk/assess", json={"content_type": "image", "ai_image_check": "likely_ai_generated"})
    assert response.status_code == 200
    assert response.json()["risks"][0]["evidence"].startswith("You entered")


def test_endpoint_accepts_the_automatic_source(client):
    response = client.post(
        "/api/risk/assess",
        json={"content_type": "image", "ai_image_check": "likely_ai_generated", "ai_image_source": "automatic"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["score"] == 18
    assert body["risks"][0]["evidence"].startswith(AUTOMATIC_WORDING)