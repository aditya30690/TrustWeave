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
    assert all(item["status"] == "planned" for item in body["planned"])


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
