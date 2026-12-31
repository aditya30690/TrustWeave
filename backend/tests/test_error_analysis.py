"""R.E error analysis: error cases, within-class breakdowns, Fisher tests, fingerprint check, CLI and endpoints."""

import csv
import json

import pytest

from app.research import error_analysis as ea
from app.research import evaluate
from tests.test_dataset_audit import _picture


@pytest.mark.parametrize("table, expected", [  # reference values from scipy.stats.fisher_exact (two-sided)
    ((1, 18, 5, 5), 0.010522), ((4, 22, 3, 1), 0.030651), ((0, 3, 1, 2), 1.0), ((3, 7, 0, 10), 0.210526),
])
def test_fisher_exact_matches_scipy(table, expected):
    assert ea.fisher_exact(*table) == pytest.approx(expected, abs=1e-6)


def _dataset(tmp_path):
    """8 AI PNGs and 8 real images (4 PNG, 4 JPEG), with sources.csv provenance."""
    rows, sources = [], []
    for i in range(8):
        _picture(i).save(tmp_path / f"ai_{i}.png")
        rows.append((f"ai_{i}.png", "ai"))
        sources.append((f"ai_{i}.png", "ai", "GAN" if i < 4 else "Commercial", f"gen{i % 2}", ""))
    for i in range(8):
        name = f"real_{i}.png" if i < 4 else f"real_{i}.jpg"
        _picture(100 + i).save(tmp_path / name, **({} if name.endswith(".png") else {"quality": 90}))
        rows.append((name, "real"))
        sources.append((name, "real", "", "", "LAION"))
    manifest = tmp_path / "manifest.csv"
    with manifest.open("w", newline="", encoding="utf-8") as h:
        csv.writer(h).writerows([("path", "label"), *rows])
    with (tmp_path / "sources.csv").open("w", newline="", encoding="utf-8") as h:
        csv.writer(h).writerows([("path", "label", "architecture", "generator", "real_source"), *sources])
    return manifest


def _result(manifest, wrong=(), scores=None, abstain=()):
    rows = evaluate.read_manifest(manifest)
    samples = []
    for row in rows:
        name = row["path"].name
        truth = row["label"]
        if name in abstain:
            samples.append({"file": name, "label": truth, "detectra": {"prediction": "abstain", "score": None}})
            continue
        prediction = ("real" if truth == "ai" else "ai") if name in wrong else truth
        samples.append({"file": name, "label": truth,
                        "detectra": {"prediction": prediction, "score": (scores or {}).get(name, 0.8 if prediction == "ai" else 0.2)}})
    return {"id": "20260101T000000Z-cccc3333", "name": "pilot", "samples": samples,
            "dataset": {"source": str(manifest), "fingerprint_sha256": evaluate.dataset_fingerprint(rows, manifest.parent)}}


def _analyse(manifest, result):
    from app.research import dataset_audit

    rows = evaluate.read_manifest(manifest)
    return ea.analyse(result, rows, manifest.parent, dataset_audit.read_metadata(manifest, manifest.parent / "sources.csv"))


def test_errors_are_listed_most_confident_first_with_provenance_and_file_facts(tmp_path):
    manifest = _dataset(tmp_path)
    result = _result(manifest, wrong={"real_0.png", "real_1.png", "ai_0.png"},
                     scores={"real_0.png": 0.97, "real_1.png": 0.6, "ai_0.png": 0.05})
    m = _analyse(manifest, result)["methods"]["detectra"]
    assert (m["errors"], m["false_positives"], m["false_negatives"], m["confident_errors"]) == (3, 2, 1, 2)
    assert [c["file"] for c in m["cases"]] == ["real_0.png", "ai_0.png", "real_1.png"]
    first = m["cases"][0]
    assert (first["kind"], first["confident"], first["format"], first["real_source"]) == ("false_positive", True, "PNG", "LAION")
    assert m["cases"][1]["architecture"] == "GAN"
    assert "architecture" not in first and "real_source" not in m["cases"][1]  # provenance of the other class


def test_within_class_breakdown_exposes_a_format_dependence(tmp_path):
    manifest = _dataset(tmp_path)
    # All four real PNGs are false positives, no real JPEG is: the detector's errors follow the format.
    m = _analyse(manifest, _result(manifest, wrong={f"real_{i}.png" for i in range(4)}))["methods"]["detectra"]
    real_format = {r["value"]: (r["images"], r["errors"]) for r in m["breakdown"]["format"]["classes"]["real"]}
    assert real_format == {"PNG": (4, 4), "JPEG": (4, 0)}
    test = next(t for t in m["within_class_tests"] if t["property"] == "format" and t["class"] == "real")
    assert test["p_value"] == pytest.approx(ea.fisher_exact(4, 0, 0, 4), abs=1e-4)  # 0.0286
    assert test["p_value_holm"] >= test["p_value"]
    assert "architecture" not in [t["property"] for t in m["within_class_tests"] if t["class"] == "real"]  # AI-only property
    assert m["error_rate_by_class"] == {"ai": {"images": 8, "errors": 0, "error_rate": 0.0},
                                        "real": {"images": 8, "errors": 4, "error_rate": 0.5}}


def test_abstentions_are_not_errors_and_changed_datasets_are_flagged(tmp_path):
    manifest = _dataset(tmp_path)
    result = _result(manifest, abstain={"ai_1.png"})
    report = _analyse(manifest, result)
    m = report["methods"]["detectra"]
    assert (m["decided"], m["abstained"], m["errors"]) == (15, 1, 0)
    assert report["dataset"]["fingerprint_matches"] is True and not report["notes"][0].startswith("WARNING")
    (tmp_path / "ai_2.png").write_bytes((tmp_path / "ai_2.png").read_bytes() + b"x")  # file changed after the run
    changed = _analyse(manifest, result)
    assert changed["dataset"]["fingerprint_matches"] is False and changed["notes"][0].startswith("WARNING")
    result["samples"].append({"file": "gone.png", "label": "ai", "detectra": {"prediction": "ai", "score": 0.9}})
    assert _analyse(manifest, result)["dataset"]["unmatched_samples"] == ["gone.png"]


def test_cli_saves_and_endpoints_are_read_only_for_signed_in_users(tmp_path, monkeypatch, capsys):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from app.api import research

    data = tmp_path / "data"
    data.mkdir()
    manifest = _dataset(data)
    result_path = tmp_path / "result.json"
    result_path.write_text(json.dumps(_result(manifest, wrong={"real_0.png"})), encoding="utf-8")
    monkeypatch.setattr(ea, "ANALYSES_DIR", tmp_path / "analyses")
    ea.main(["--result", str(result_path)])
    assert "1 errors of 16" in capsys.readouterr().out
    saved = list((tmp_path / "analyses").glob("*.json"))
    report = json.loads(saved[0].read_text(encoding="utf-8"))
    assert report["kind"] == "error_analysis" and str(tmp_path) not in json.dumps(report)

    app = FastAPI()
    app.include_router(research.router)
    client = TestClient(app)
    assert client.get("/api/research/error-analyses").status_code == 401
    app.dependency_overrides[research.current_user] = lambda: type("U", (), {"id": "u1"})()
    listed = client.get("/api/research/error-analyses").json()["analyses"]
    assert listed[0]["id"] == report["id"] and listed[0]["errors"] == {"detectra": 1}
    assert client.get(f"/api/research/error-analyses/{report['id']}").json()["methods"]["detectra"]["errors"] == 1
    assert client.get("/api/research/error-analyses/not-an-id").status_code == 404
