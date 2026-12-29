"""Research Lab: metrics are computed correctly, experiments never need real models in tests, the API is read-only."""

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import research
from app.research import evaluate
from app.research.metrics import binary_metrics
from app.services.ai_image_detector import LIKELY_AI, LIKELY_AUTHENTIC


def test_metrics_match_a_hand_computed_example():
    truths = ["ai", "ai", "ai", "real", "real", "real"]
    preds = ["ai", "ai", "real", "real", "ai", "abstain"]
    m = binary_metrics(truths, preds, [10, 20, 30, 40, 50, None])
    assert m["confusion_matrix"] == {"tp": 2, "fp": 1, "tn": 1, "fn": 1}
    assert m["decided"] == 5 and m["abstained"] == 1
    assert m["accuracy"] == pytest.approx(3 / 5)
    assert m["precision"] == pytest.approx(2 / 3)
    assert m["recall"] == pytest.approx(2 / 3)
    assert m["f1"] == pytest.approx(2 / 3)
    assert m["inference_ms"]["mean"] == pytest.approx(30)


def test_no_decisions_gives_empty_metrics_not_invented_numbers():
    m = binary_metrics(["ai", "real"], ["abstain", "abstain"])
    assert m["accuracy"] is None and m["precision"] is None and m["recall"] is None and m["f1"] is None


def test_unknown_label_is_rejected():
    with pytest.raises(ValueError):
        binary_metrics(["fake"], ["ai"])


def test_experiment_compares_each_detector_with_the_vote(tmp_path):
    answers = {"a.png": (LIKELY_AI, LIKELY_AI, LIKELY_AUTHENTIC), "b.png": (LIKELY_AUTHENTIC, LIKELY_AI, LIKELY_AUTHENTIC)}

    def detector(index):
        return lambda image: {"status": "success", "prediction": answers[image][index]}

    def vote(*results):
        preds = [r["prediction"] for r in results]
        return LIKELY_AI if preds.count(LIKELY_AI) >= 2 else LIKELY_AUTHENTIC

    detectors = {"detectra": detector(0), "smaug": detector(1), "univfd": detector(2), "vote": vote}
    rows = [{"path": "a.png", "label": "ai"}, {"path": "b.png", "label": "real"}]
    result = evaluate.run_experiment(rows, detectors, load_image=lambda p: p, name="unit")
    assert result["metrics"]["detectra"]["accuracy"] == 1.0
    assert result["metrics"]["smaug"]["confusion_matrix"] == {"tp": 1, "fp": 1, "tn": 0, "fn": 0}
    assert result["metrics"]["majority_vote"]["accuracy"] == 1.0
    saved = evaluate.save(result, tmp_path)
    assert json.loads(saved.read_text())["id"] == result["id"]


def test_manifest_rows_are_validated(tmp_path):
    manifest = tmp_path / "m.csv"
    manifest.write_text("path,label\nx.png,ai\ny.png,real\n", encoding="utf-8")
    assert [r["label"] for r in evaluate.read_manifest(manifest)] == ["ai", "real"]
    manifest.write_text("path,label\nx.png,maybe\n", encoding="utf-8")
    with pytest.raises(ValueError):
        evaluate.read_manifest(manifest)


def test_specificity_and_error_rates_match_the_hand_computed_example():
    m = binary_metrics(["ai", "ai", "ai", "real", "real", "real"], ["ai", "ai", "real", "real", "ai", "abstain"])
    # tp 2, fp 1, tn 1, fn 1
    assert m["specificity"] == pytest.approx(1 / 2)
    assert m["false_positive_rate"] == pytest.approx(1 / 2)
    assert m["false_negative_rate"] == pytest.approx(1 / 3)
    empty = binary_metrics(["ai"], ["abstain"])
    assert empty["specificity"] is None and empty["false_positive_rate"] is None


def _make_dataset(root, real=3, ai=2):
    for folder, count in (("authentic", real), ("fake", ai)):
        (root / folder).mkdir(parents=True)
        for i in range(count):
            (root / folder / f"{i}.png").write_bytes(b"x" * (i + 1))
    (root / "fake" / "notes.txt").write_text("ignored", encoding="utf-8")


def test_labelled_folders_are_read_and_a_limit_stays_balanced(tmp_path):
    _make_dataset(tmp_path)
    rows = evaluate.read_dataset_dir(tmp_path)
    assert [r["label"] for r in rows].count("real") == 3 and [r["label"] for r in rows].count("ai") == 2
    assert [r["label"] for r in evaluate.read_dataset_dir(tmp_path, limit=4)] == ["real", "ai", "real", "ai"]
    with pytest.raises(ValueError):
        evaluate.read_dataset_dir(tmp_path / "authentic")


def test_dataset_fingerprint_changes_when_the_dataset_changes(tmp_path):
    _make_dataset(tmp_path)
    first = evaluate.dataset_fingerprint(evaluate.read_dataset_dir(tmp_path), tmp_path)
    assert first == evaluate.dataset_fingerprint(evaluate.read_dataset_dir(tmp_path), tmp_path)
    (tmp_path / "fake" / "0.png").write_bytes(b"changed")
    assert first != evaluate.dataset_fingerprint(evaluate.read_dataset_dir(tmp_path), tmp_path)


def test_mock_experiment_is_labelled_and_records_reproducibility_details():
    # MOCK DATA: stand-in detectors, no model is loaded; the result must say so.
    detectors = {m: (lambda image: {"status": "success", "prediction": LIKELY_AI}) for m in ("detectra", "smaug", "univfd")}
    detectors["vote"] = lambda *r: LIKELY_AI
    result = evaluate.run_experiment(
        [{"path": "a.png", "label": "ai"}, {"path": "b.png", "label": "real"}], detectors, load_image=lambda p: p,
        name="mock", dataset={"source": "unit", "fingerprint_sha256": "abc"}, models={"detectra": {"threshold": 0.5}},
        env={"python": "3"}, mock=True,
    )
    assert result["mock"] is True
    assert result["dataset"] == {"source": "unit", "fingerprint_sha256": "abc", "samples": 2, "ai": 1, "real": 1}
    assert result["models"]["detectra"]["threshold"] == 0.5 and result["environment"] == {"python": "3"}
    assert result["metrics"]["detectra"]["false_positive_rate"] == 1.0


def test_model_details_come_from_the_production_constants_without_loading_models():
    from app.services import ai_image_detector, smaug_image_detector, univfd_image_detector

    details = evaluate.production_model_details()
    assert details["detectra"]["model_id"] == ai_image_detector.MODEL_ID
    assert details["smaug"]["threshold"] == smaug_image_detector.AI_THRESHOLD == 0.5
    assert details["univfd"]["threshold"] == univfd_image_detector.AI_THRESHOLD == 0.5
    assert details["univfd"]["model_id"] == univfd_image_detector.BACKBONE
    assert ai_image_detector.get_detector.__module__  # still lazy: nothing above loads a model
    assert set(evaluate.environment()) == {"python", "platform", "packages"}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(evaluate, "RESULTS_DIR", tmp_path)
    app = FastAPI()
    app.include_router(research.router)
    app.dependency_overrides[research.current_user] = lambda: object()
    return TestClient(app), tmp_path


def test_api_shows_an_empty_state_until_real_results_exist(client):
    http, _ = client
    body = http.get("/api/research/experiments").json()
    assert body["experiments"] == []
    statuses = {item["key"]: item["status"] for item in body["planned"]}
    assert statuses == {"adaptive_fusion": "experimental", "robustness": "experimental", "explainability": "experimental", "regions": "experimental", "avsync": "experimental"}


def test_api_serves_saved_results_and_rejects_bad_ids(client):
    http, folder = client
    result = {"id": "20261219T120000Z-abcdef12", "name": "x", "metrics": {}, "dataset": {}}
    (folder / f"{result['id']}.json").write_text(json.dumps(result), encoding="utf-8")
    assert http.get("/api/research/experiments").json()["experiments"][0]["id"] == result["id"]
    assert http.get(f"/api/research/experiments/{result['id']}").status_code == 200
    assert http.get("/api/research/experiments/..%2F..%2Fsecret").status_code == 404
    assert http.get("/api/research/experiments/nope").status_code == 404


def test_api_requires_sign_in(tmp_path, monkeypatch):
    app = FastAPI()
    app.include_router(research.router)
    assert TestClient(app).get("/api/research/experiments").status_code == 401


def test_api_adds_statistics_to_older_results_without_changing_the_file(client):
    http, folder = client
    samples = [{"file": f"{i}.png", "label": l, "detectra": {"prediction": p, "score": s, "ms": 1.0}}
               for i, (l, p, s) in enumerate([("ai", "ai", 0.9), ("real", "real", 0.2), ("ai", "real", 0.4), ("real", "ai", 0.6)])]
    result = {"id": "20261219T120000Z-abcdef13", "name": "old", "metrics": {"detectra": {}}, "dataset": {}, "samples": samples}
    path = folder / f"{result['id']}.json"
    path.write_text(json.dumps(result), encoding="utf-8")
    before = path.read_bytes()
    body = http.get(f"/api/research/experiments/{result['id']}").json()
    assert body["statistics"]["methods"]["detectra"]["score_metrics"]["roc_auc"]["value"] == 0.75
    assert body["statistics_origin"].startswith("computed on request")
    assert path.read_bytes() == before
    again = http.get(f"/api/research/experiments/{result['id']}").json()
    assert again["statistics"] == body["statistics"]  # deterministic (and served from the cache)


def test_api_keeps_statistics_stored_with_new_results(client):
    http, folder = client
    stored = {"seed": 1, "methods": {}, "mcnemar": {}}
    result = {"id": "20261219T120000Z-abcdef14", "name": "new", "metrics": {}, "dataset": {}, "samples": [], "statistics": stored}
    (folder / f"{result['id']}.json").write_text(json.dumps(result), encoding="utf-8")
    body = http.get(f"/api/research/experiments/{result['id']}").json()
    assert body["statistics"] == stored and body["statistics_origin"] == "stored with the experiment"
