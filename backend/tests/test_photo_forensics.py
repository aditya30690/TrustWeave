"""Smart Photo Comparison forensics: SSIM, pHash, per-image verdicts and the /api/image/compare additions.

The large detectors (Smaug, UnivFD) are replaced by the conftest stand-ins; no database is written to."""
import numpy as np
from PIL import Image, ImageFilter

from app.services import photo_forensics as pf
from app.services.image_analyzer import compare_image_bytes

from .images import encode, pattern

BASE = pattern(1)
PNG = encode(BASE, "PNG")

AI, AUTH = "LIKELY_AI_GENERATED", "LIKELY_AUTHENTIC"


def det(prediction):
    if prediction is None:
        return {"available": False, "status": "unavailable", "prediction": "UNAVAILABLE"}
    return {"available": True, "status": "success", "prediction": prediction}


def detectors(a, b, c):
    return {"detectra": det(a), "smaug": det(b), "univfd": det(c)}


def assessment(a, b, c):
    verdict, reason = pf.image_verdict(detectors(a, b, c))
    return {"verdict": verdict, "label": pf.VERDICTS[verdict], "reason": reason, "detectors": detectors(a, b, c)}


# ------------------------------------------------------------------------------------------- structure measures


def test_identical_images_have_ssim_one_and_zero_phash_distance():
    result = pf.structural_comparison(BASE, BASE.copy())
    assert result["ssim"] == 1.0 and result["phash_distance"] == 0 and result["same_scene_likely"] is True


def test_recompressed_and_resized_copies_stay_structurally_similar():
    jpeg = Image.open(__import__("io").BytesIO(encode(BASE, "JPEG", quality=60)))
    assert pf.structural_comparison(BASE, jpeg)["ssim"] > 0.8
    smaller = BASE.resize((128, 96))
    result = pf.structural_comparison(BASE, smaller)
    assert result["phash_distance"] <= pf.SAME_SCENE_PHASH_MAX_DISTANCE and result["same_scene_likely"]


def test_unrelated_images_are_not_the_same_scene():
    result = pf.structural_comparison(BASE, pattern(2))
    assert result["ssim"] < pf.SAME_SCENE_SSIM and result["phash_distance"] > pf.SAME_SCENE_PHASH_MAX_DISTANCE
    assert result["same_scene_likely"] is False


def test_blur_lowers_ssim_but_not_to_unrelated_levels():
    blurred = BASE.filter(ImageFilter.GaussianBlur(3))
    value = pf.structural_comparison(BASE, blurred)["ssim"]
    assert 0.3 < value < 1.0


def test_ssim_matches_known_values():
    rng = np.random.default_rng(0)
    a = rng.integers(0, 256, (64, 64)).astype(np.float64)
    assert abs(pf.ssim(a, a) - 1.0) < 1e-9
    assert pf.ssim(a, 255 - a) < 0  # inverted structure correlates negatively


def test_aspect_ratio_mismatch_is_reported():
    assert pf.structural_comparison(BASE, BASE.resize((256, 256)))["aspect_ratio_mismatch"] is True


# ---------------------------------------------------------------------------------------------- verdict rules


def test_verdicts_follow_the_detector_votes_only():
    assert pf.image_verdict(detectors(AUTH, AUTH, AUTH))[0] == "likely_authentic"
    assert pf.image_verdict(detectors(AI, AI, AUTH))[0] == "likely_ai_generated"
    assert pf.image_verdict(detectors(AUTH, AUTH, AI))[0] == "mixed_signals"
    assert pf.image_verdict(detectors(AI, None, None))[0] == "inconclusive"  # one result is not enough
    assert pf.image_verdict(detectors(AI, AUTH, None))[0] == "mixed_signals"


def test_agreement_status():
    assert pf.agreement_status(detectors(AI, AI, AI)) == "agree"
    assert pf.agreement_status(detectors(AI, AUTH, AI)) == "disagree"
    assert pf.agreement_status(detectors(AI, AUTH, None)) == "partial"
    assert pf.agreement_status(detectors(None, None, AI)) == "insufficient"


def test_possible_ai_modification_needs_same_scene_and_an_authentic_counterpart():
    a, b = assessment(AUTH, AUTH, AUTH), assessment(AI, AI, AUTH)
    pf.pair_verdicts(a, b, same_scene=True)
    assert a["verdict"] == "likely_authentic" and b["verdict"] == "possible_ai_modification"

    a, b = assessment(AUTH, AUTH, AUTH), assessment(AI, AI, AUTH)
    pf.pair_verdicts(a, b, same_scene=False)  # unrelated pictures: no modification claim
    assert b["verdict"] == "likely_ai_generated"

    a, b = assessment(AUTH, AI, AUTH), assessment(AI, AI, AUTH)
    pf.pair_verdicts(a, b, same_scene=True)  # no clearly authentic counterpart
    assert b["verdict"] == "likely_ai_generated" and a["verdict"] == "mixed_signals"


def test_a_model_failure_does_not_break_the_assessment(monkeypatch):
    def broken(image):
        raise RuntimeError("model crashed")

    monkeypatch.setattr("app.services.photo_forensics._run_detectra", lambda image: pf._unavailable("Detectra-OpenFake", "x"))
    monkeypatch.setattr("app.api.ai_image_analysis.get_univfd_detector", lambda: type("B", (), {"analyse": staticmethod(broken)})())
    result = pf.assess_image(PNG)
    assert result["detectors"]["detectra"]["available"] is False
    assert result["detectors"]["univfd"]["prediction"] == "UNAVAILABLE"
    assert result["verdict"] == "inconclusive"  # only Smaug answered


def test_invalid_bytes_are_assessed_as_inconclusive_not_an_error():
    result = pf.assess_image(b"not an image")
    assert result["verdict"] == "inconclusive"
    assert all(not d["available"] for d in result["detectors"].values())


# ------------------------------------------------------------------------------------------------- endpoint


def test_compare_result_includes_structure():
    result = compare_image_bytes(PNG, "a", None, encode(pattern(2), "PNG"), "b", None)
    assert {"ssim", "phash_distance", "phash_similarity", "same_scene_likely"} <= set(result["structure"])


def test_compare_endpoint_returns_assessments_for_both_images(client):
    other = encode(pattern(2), "PNG")
    body = client.post(
        "/api/image/compare",
        files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", other, "image/png")},
    ).json()
    for image in body["images"]:
        assessment_ = image["ai_assessment"]
        assert set(assessment_["detectors"]) == {"detectra", "smaug", "univfd"}
        assert assessment_["verdict"] in pf.VERDICTS
        assert "not proof" in assessment_["note"]
        assert image["c2pa_verification"]["status"] in ("not_found", "found", "error")
    assert 0 <= body["structure"]["phash_distance"] <= 64


def test_identical_files_are_assessed_once(client, monkeypatch):
    calls = []
    real = pf.assess_image

    def counting(data):
        calls.append(len(data))
        return real(data)

    monkeypatch.setattr("app.api.image_analysis.assess_image", counting)
    body = client.post(
        "/api/image/compare",
        files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", PNG, "image/png")},
    ).json()
    assert body["exact_match"] is True and len(calls) == 1
    assert body["images"][0]["ai_assessment"]["verdict"] == body["images"][1]["ai_assessment"]["verdict"]


def test_comparison_is_not_saved_without_consent(client, fake_session, logged_in):
    body = client.post(
        "/api/image/compare",
        files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", encode(pattern(2), "PNG"), "image/png")},
        data={"save_to_history": "false"},
    ).json()
    assert body["saved_to_history"] is False and body["save_status"] == "not_requested"
    assert fake_session.params == []


def test_saved_summary_contains_no_image_content(client, fake_session, logged_in):
    client.post(
        "/api/image/compare",
        files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", encode(pattern(2), "PNG"), "image/png")},
        data={"save_to_history": "true"},
    )
    details = fake_session.params[0]["details"]
    assert "ssim" in details and "ai_verdict_a" in details
    assert "phash_a" not in details and "exif_fields" not in str(details)
