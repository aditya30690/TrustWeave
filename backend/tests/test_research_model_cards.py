"""W.3 model cards: facts are sourced, versions come from files (no model loaded), and a measurement is marked
current only when its result file recorded the installed model version."""

import json

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import research
from app.research import evaluate, model_cards

INSTALLED = {
    "detectra": {"model_id": "d", "revision": "rev-now", "weights_sha256": None},
    "smaug": {"model_id": "s", "revision": "rev-s", "weights_sha256": None},
    "univfd": {"model_id": "u", "revision": None, "weights_sha256": "sha-now"},
    "voiceguard": {"model_id": "v", "revision": None, "weights_sha256": "sha-v"},
}


def _result(id_, models, metrics, **extra):
    return {"id": id_, "name": id_, "created_at": "2026-12-20T00:00:00+00:00", "dataset": {"description": "pilot"},
            "models": models, "metrics": metrics, **extra}


def test_every_card_has_sources_and_separates_author_claims_from_trustweave_notes():
    assert set(model_cards.CARDS) == {"detectra", "smaug", "univfd", "voiceguard"}
    for card in model_cards.CARDS.values():
        assert card["sources"] and card["reported"] and card["training_data"] and card["licence"]
        assert {w["source"] for w in card["weaknesses"]} <= {"authors", "TrustWeave"}


def test_version_status_current_other_and_not_recorded():
    ok = {"decided": 10, "samples": 10, "accuracy": 0.8}
    results = [
        _result("a", {"detectra": {"revision": "rev-now"}}, {"detectra": ok}),
        _result("b", {"detectra": {"revision": "rev-old"}}, {"detectra": ok}),
        _result("c", {}, {"detectra": ok}),
    ]
    status = [m["version_status"] for m in model_cards.measurements("detectra", INSTALLED["detectra"], results)]
    assert status == ["current", "other_version", "not_recorded"]


def test_univfd_is_matched_by_weights_hash():
    ok = {"decided": 4, "samples": 4}
    got = model_cards.measurements("univfd", INSTALLED["univfd"],
                                   [_result("a", {"univfd": {"revision": None, "weights_sha256": "sha-now"}}, {"univfd": ok})])
    assert got[0]["version_status"] == "current"


def test_not_run_all_abstained_and_mock_results_are_not_measurements():
    results = [
        _result("not-run", {"smaug": {"revision": "rev-s"}}, {"detectra": {"decided": 5}}),
        _result("abstained", {"smaug": {"revision": "rev-s"}}, {"smaug": {"decided": 0, "samples": 60}}),
        _result("mock", {"smaug": {"revision": "rev-s"}}, {"smaug": {"decided": 5}}, mock=True),
    ]
    assert model_cards.measurements("smaug", INSTALLED["smaug"], results) == []


def test_measured_values_are_copied_from_the_result_and_its_statistics():
    stats = {"methods": {"detectra": {"threshold_metrics": {"accuracy": {"value": 0.75, "ci": {"low": 0.5, "high": 1.0}}},
                                      "score_metrics": {"roc_auc": {"value": 0.9, "ci": None}, "ece": {"value": 0.1, "ci": None}}}}}
    metrics = {"detectra": {"decided": 4, "samples": 4, "accuracy": 0.75, "coverage": 1.0, "inference_ms": {"mean": 12.5}}}
    [m] = model_cards.measurements("detectra", INSTALLED["detectra"],
                                   [_result("a", {"detectra": {"revision": "rev-now"}}, metrics, statistics=stats)])
    assert m["metrics"]["accuracy"] == 0.75 and m["accuracy_ci"] == {"low": 0.5, "high": 1.0}
    assert m["roc_auc"]["value"] == 0.9 and m["ece"]["value"] == 0.1 and m["mean_ms"] == 12.5


def test_installed_versions_read_files_only(monkeypatch, tmp_path):
    weights = tmp_path / "AASIST.pth"
    weights.write_bytes(b"weights")
    monkeypatch.setattr(model_cards, "voiceguard_weights_path", lambda: weights)
    versions = model_cards.installed_versions()
    assert versions["voiceguard"]["weights_sha256"] == model_cards._sha256(weights)
    assert set(versions) == set(model_cards.CARDS)


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(evaluate, "RESULTS_DIR", tmp_path)
    monkeypatch.setattr(model_cards, "installed_versions", lambda: INSTALLED)
    app = FastAPI()
    app.include_router(research.router)
    app.dependency_overrides[research.current_user] = lambda: object()
    return TestClient(app), tmp_path


def test_api_serves_cards_with_measurements_and_leaves_files_unchanged(client):
    http, folder = client
    samples = [{"file": f"{i}.png", "label": l, "detectra": {"prediction": p, "score": s, "ms": 1.0}}
               for i, (l, p, s) in enumerate([("ai", "ai", 0.9), ("real", "real", 0.2), ("ai", "real", 0.4), ("real", "ai", 0.6)])]
    result = _result("20261219T120000Z-abcdef14", {"detectra": {"revision": "rev-now"}},
                     {"detectra": {"decided": 4, "samples": 4, "accuracy": 0.5}}, samples=samples)
    path = folder / f"{result['id']}.json"
    path.write_text(json.dumps(result), encoding="utf-8")
    before = path.read_bytes()
    body = http.get("/api/research/model-cards").json()
    cards = {c["key"]: c for c in body["cards"]}
    [m] = cards["detectra"]["measured"]
    assert m["version_status"] == "current" and m["roc_auc"]["value"] == 0.75
    assert cards["smaug"]["measured"] == [] and cards["detectra"]["installed"]["revision"] == "rev-now"
    assert path.read_bytes() == before


def test_api_requires_sign_in():
    app = FastAPI()
    app.include_router(research.router)
    assert TestClient(app).get("/api/research/model-cards").status_code == 401
