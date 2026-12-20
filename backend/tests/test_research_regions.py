"""Research Phase 6: region scans use the scorer on overlapping patches, findings are computed from those scores,
and the API runs on demand only. Stand-in scorers, no detector is loaded."""

import io
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api import research
from app.research import explain, regions


def _image():
    image = Image.new("RGB", (600, 400), (60, 60, 60))
    image.paste((250, 250, 250), (450, 0, 600, 150))  # bright top-right corner
    return image


def _corner_score(image):
    """Stand-in detector: the share of very bright pixels (high in the top-right patches only)."""
    grey = image.convert("L").tobytes()
    return sum(v > 200 for v in grey) / len(grey) * 2.5


def test_patches_overlap_cover_the_image_and_respect_the_minimum_size():
    boxes = regions.patch_boxes(600, 400, "coarse")
    assert len(boxes) == 9 and boxes[0][:2] == (0, 0) and boxes[-1][2:] == (600, 400)
    assert all(x1 - x0 == 300 and y1 - y0 == 224 for x0, y0, x1, y1 in boxes)  # 0.5*400=200 -> raised to 224
    assert boxes[1][0] < boxes[0][2]  # neighbours overlap
    assert len(regions.patch_boxes(600, 400, "fine")) == 16
    assert regions.patch_boxes(200, 150, "fine") == [(0, 0, 200, 150)]  # small image: one patch, no upscaling


def test_scan_finds_the_regional_signal_without_calling_it_manipulation():
    image = _image()
    before = image.tobytes()
    result = regions.scan(image, {"detectra": _corner_score, "smaug": lambda img: 0.2}, "coarse")
    f = result["findings"]
    d = f["detectors"]["detectra"]
    assert result["whole"]["detectra"] < 0.5 and d["max"] >= 0.5 and d["regional_signal"] is True
    assert result["patches"][d["max_patch"]]["box"][2] == pytest.approx(1.0)  # a right-hand patch
    assert result["patches"][d["max_patch"]]["box"][1] == pytest.approx(0.0)  # in the top row
    assert f["detectors"]["smaug"]["regional_signal"] is False
    assert f["patches_detectors_disagree"] == d["patches_above"] and f["patches_all_detectors_above"] == 0
    hm = result["heatmaps"]["values"]["detectra"]
    assert hm[0][-1] > hm[-1][0]  # top-right cell scores higher than bottom-left
    assert result["runs"] == 2 * 10 and result["experimental"] is True
    assert any("not a confirmed" in line for line in result["limitations"])
    assert image.tobytes() == before


def test_scan_validates_inputs():
    with pytest.raises(ValueError):
        regions.scan(_image(), {}, "coarse")
    with pytest.raises(ValueError):
        regions.scan(_image(), {"detectra": _corner_score}, "ultra")


def test_threshold_matches_production():
    from app.services import ai_image_detector, smaug_image_detector, univfd_image_detector

    assert regions.THRESHOLD == ai_image_detector.AI_THRESHOLD == smaug_image_detector.AI_THRESHOLD == univfd_image_detector.AI_THRESHOLD


@pytest.fixture
def http(monkeypatch):
    monkeypatch.setattr(explain, "production_scorer", lambda detector: _corner_score)
    monkeypatch.setattr(research, "available_commit_gb", lambda: 8.0)
    app = FastAPI()
    app.include_router(research.router)
    app.dependency_overrides[research.current_user] = lambda: type("U", (), {"id": "u1"})()
    return TestClient(app)


def _png():
    buffer = io.BytesIO()
    _image().save(buffer, format="PNG")
    return buffer.getvalue()


def test_region_api_runs_on_demand_and_validates(http):
    post = lambda **data: http.post("/api/research/regions", files={"file": ("a.png", _png(), "image/png")}, data=data)  # noqa: E731
    assert post(detectors="detectra,nope").status_code == 400
    assert post(detectors="detectra", density="ultra").status_code == 400
    started = post(detectors="detectra,univfd", density="coarse")
    assert started.status_code == 202
    for _ in range(300):
        body = http.get(f"/api/research/jobs/{started.json()['job']}").json()
        if body["status"] != "running":
            break
        time.sleep(0.02)
    assert body["status"] == "done", body
    assert set(body["result"]["whole"]) == {"detectra", "univfd"}
    assert body["progress"]["done"] == body["progress"]["total"] == 20
