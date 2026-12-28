"""Phase 8: pilot fetchers, voice evaluation and validation helpers. Stand-ins only: no network, no model."""

import base64
import io
import json

from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api import research
from app.research import evaluate, fetch_pilot, validate, voice_eval


def _png(colour):
    buffer = io.BytesIO()
    Image.new("RGB", (80, 80), colour).save(buffer, format="PNG")
    return base64.b64encode(buffer.getvalue()).decode()


def test_pilot_fetch_is_balanced_capped_and_records_provenance(tmp_path, monkeypatch):
    def row(offset):
        label = "1" if offset % 2 else "0"
        return ({"label": label, "model_name": f"gen{offset % 12}" if label == "1" else "", "real_source": "coco",
                 "architecture": "GAN", "image_name": f"{offset}.png", "format": "PNG", "nsfw_flag": "False",
                 "image_data": _png((offset % 255, 0, 0))}, 1000)

    monkeypatch.setattr(fetch_pilot, "_row", row)
    monkeypatch.setattr(fetch_pilot.time, "sleep", lambda s: None)
    picked = fetch_pilot.fetch(tmp_path, per_class=4, per_generator=1, per_real_source=4)
    labels = [p["label"] for p in picked]
    assert labels.count("ai") == 4 and labels.count("real") == 4
    assert len({p["generator"] for p in picked if p["label"] == "ai"}) == 4  # one per generator
    manifest = (tmp_path / "manifest.csv").read_text().splitlines()
    assert manifest[0] == "path,label" and len(manifest) == 9
    assert "CC BY-NC-SA 4.0" in (tmp_path / "README.txt").read_text()
    again = fetch_pilot.fetch(tmp_path, per_class=4, per_generator=1, per_real_source=4)  # resumes from the cache
    assert [p["sha256"] for p in again] == [p["sha256"] for p in picked]


def test_voice_evaluation_uses_the_production_conversion_and_records_real_metrics(tmp_path, monkeypatch):
    rows = [{"path": str(tmp_path / f"{i}.wav"), "label": "spoof" if i % 2 else "real"} for i in range(4)]
    monkeypatch.setattr(voice_eval, "RESULTS_DIR", tmp_path / "results")
    (tmp_path / "tmp").mkdir()
    import app.api.voice_analysis as va

    monkeypatch.setattr(va, "convert_audio", lambda src, dst: dst.write_bytes(b"RIFF"))
    answers = iter([{"prediction": "BONAFIDE", "spoof_score": 0.1}, {"prediction": "SPOOF", "spoof_score": 0.9},
                    {"prediction": "SPOOF", "spoof_score": 0.7}, {"prediction": "BONAFIDE", "spoof_score": 0.2}])
    result = voice_eval.run(rows, lambda path: next(answers), "t", {"source": "x"}, {})
    m = result["metrics"]["voiceguard"]
    assert result["modality"] == "voice" and result["mock"] is False
    assert m["confusion_matrix"] == {"tp": 1, "fp": 1, "tn": 1, "fn": 1} and m["accuracy"] == 0.5


def test_splice_and_overlap_helpers():
    host = Image.new("RGB", (300, 200), (0, 0, 0))
    donor = Image.new("RGB", (100, 400), (255, 255, 255))
    out, box = validate._splice(host, donor)
    l, t, r, b = box
    assert round((r - l) * 300) == 66 and round((b - t) * 200) == 66  # 1/3 of the shorter side
    assert out.getpixel((int((l + r) / 2 * 300), int((t + b) / 2 * 200))) == (255, 255, 255)
    assert host.getpixel((150, 100)) == (0, 0, 0)  # the original is unchanged
    assert validate._overlap([0, 0, 1, 1], box) == 1.0 and validate._overlap([0, 0, 0.01, 0.01], box) == 0.0


def test_validation_studies_endpoint_lists_saved_studies_only_for_signed_in_users(tmp_path, monkeypatch):
    monkeypatch.setattr(evaluate, "RESULTS_DIR", tmp_path)
    (tmp_path / "validation").mkdir()
    (tmp_path / "validation" / "20260101T000000Z-aaaa1111.json").write_text(json.dumps({"id": "20260101T000000Z-aaaa1111", "study": "xai", "summary": {}}))
    app = FastAPI()
    app.include_router(research.router)
    assert TestClient(app).get("/api/research/validations").status_code == 401
    app.dependency_overrides[research.current_user] = lambda: type("U", (), {"id": "u1"})()
    body = TestClient(app).get("/api/research/validations").json()
    assert [s["study"] for s in body["studies"]] == ["xai"]


def test_cached_passes_reproduce_a_full_run_without_reloading_models(tmp_path):
    calls = []

    def det(name, score):
        def run(image):
            calls.append(name)
            return {"status": "success", "prediction": "LIKELY_AI_GENERATED" if score >= 0.5 else "LIKELY_AUTHENTIC", "ai_score": score}
        return run

    from app.api.ai_image_analysis import get_consensus_prediction

    base = {"detectra": det("detectra", 0.9), "smaug": det("smaug", 0.2), "univfd": det("univfd", 0.7),
            "vote": get_consensus_prediction}
    image = Image.new("RGB", (64, 64), (10, 20, 30))
    first = evaluate.analyse(image, evaluate.cached_detectors(base, tmp_path, {"smaug"}))
    assert calls == ["smaug"] and first["detectra"]["prediction"] == "abstain"
    evaluate.analyse(image, evaluate.cached_detectors(base, tmp_path, {"detectra", "univfd"}))
    calls.clear()
    full = evaluate.analyse(image, evaluate.cached_detectors(base, tmp_path))
    assert calls == []  # every answer from the cache
    assert [full[m]["prediction"] for m in ("detectra", "smaug", "univfd", "majority_vote")] == ["ai", "real", "ai", "ai"]
    assert full["smaug"]["ms"] == first["smaug"]["ms"]  # the time of the real call is kept


def test_an_experiment_with_a_detector_that_never_answered_is_marked_incomplete():
    from app.research import robustness

    def det(score):
        return lambda image: {"status": "success", "prediction": "LIKELY_AI_GENERATED" if score >= 0.5 else "LIKELY_AUTHENTIC", "ai_score": score}

    from app.api.ai_image_analysis import get_consensus_prediction

    detectors = {"detectra": det(0.8), "smaug": lambda image: {"status": "error", "error": "low memory"},
                 "univfd": det(0.3), "vote": get_consensus_prediction}
    rows = [{"path": f"{i}.png", "label": "ai" if i % 2 else "real"} for i in range(6)]
    result = evaluate.run_experiment(rows, detectors, lambda p: Image.new("RGB", (64, 64)), "t",
                                     transforms=robustness.select("jpeg_70"))
    assert result["incomplete"]["not_run"] == ["smaug"]
    assert set(result["metrics"]) == {"detectra", "univfd"} and "fusion" not in result
    assert set(result["robustness"]["results"]["jpeg_70"]["metrics"]) == {"detectra", "univfd"}
    assert set(result["samples"][0]) == {"file", "label", "detectra", "univfd"}


def test_cache_answers_are_tied_to_the_model_version_and_verified_by_exact_inputs(tmp_path):
    calls = []

    def det(image):
        calls.append(1)
        return {"status": "success", "prediction": "LIKELY_AUTHENTIC", "ai_score": 0.2}

    base = {"detectra": det, "smaug": det, "univfd": det, "vote": lambda *a: "LIKELY_AUTHENTIC"}
    image = Image.new("RGB", (64, 64), (1, 2, 3))
    v1 = {"detectra": "m@1", "smaug": "s@1", "univfd": "u@1"}
    evaluate.analyse(image, evaluate.cached_detectors(base, tmp_path, None, v1))
    assert len(calls) == 3
    evaluate.analyse(image, evaluate.cached_detectors(base, tmp_path, None, v1))
    assert len(calls) == 3  # same versions: answers reused
    evaluate.analyse(image, evaluate.cached_detectors(base, tmp_path, None, {**v1, "smaug": "s@2"}))
    assert len(calls) == 4  # a new Smaug version is never served an old answer

    (tmp_path / "img.png").write_bytes(b"")
    rows = [{"path": "x", "label": "ai"}]
    report = evaluate.verify_cache(rows, tmp_path, [], 1, lambda p: image, {**v1, "smaug": "s@2"}, {"detectra": det})
    d = report["detectors"]
    assert report["unique_expected"] == 1 and d["detectra"]["present"] == 1 and d["detectra"]["models"] == {"m@1": 1}
    assert d["smaug"]["models"] == {"s@2": 1} and d["detectra"]["spot_check"]["passed"] and d["detectra"]["complete"]
    # an answer with no recorded version is untrusted and recomputed, not relabelled
    path = next((tmp_path / "univfd").glob("*.json"))
    path.write_text(json.dumps({"status": "success", "prediction": "LIKELY_AUTHENTIC", "ai_score": 0.2}))
    report = evaluate.verify_cache(rows, tmp_path, [], 1, lambda p: image, v1)
    assert report["detectors"]["univfd"]["untrusted"] == 1 and not report["detectors"]["univfd"]["complete"]
    evaluate.analyse(image, evaluate.cached_detectors(base, tmp_path, None, v1))
    # +1 spot re-run, +1 UnivFD recompute, +1 Smaug back to s@1
    assert len(calls) == 7 and json.loads(path.read_text())["_model"] == "u@1"
    other = Image.new("RGB", (64, 64), (9, 9, 9))
    assert evaluate.verify_cache(rows, tmp_path, [], 1, lambda p: other, v1)["detectors"]["univfd"]["missing"] == 1
