"""Research Phase 5 (XAI): occlusion and gradient maps are computed from the scorer/model they are given, unsupported
combinations are refused with a reason, and the on-demand API is owner-only. Stand-in scorers and a tiny torch model
only: no detector is loaded."""

import io
import threading
import time

import pytest
import torch
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api import research
from app.research import explain


def _image(w=60, h=40):
    image = Image.new("RGB", (w, h), (90, 90, 90))
    for x in range(40, 60):  # a bright patch in the top-right corner
        for y in range(0, 14):
            image.putpixel((x, y), (250, 250, 250))
    return image


def _bright_corner_score(image):
    """Stand-in detector: AI probability rises with the brightness of the top-right region."""
    region = image.crop((40, 0, 60, 14)).convert("L")
    return min(1.0, sum(region.tobytes()) / (255 * region.width * region.height))


def test_occlusion_finds_the_region_the_scorer_depends_on():
    image = _image()
    before = image.tobytes()
    heat = explain.occlusion_map(image, _bright_corner_score, grid=3)
    values = heat["values"]
    assert heat["rows"] == heat["cols"] == 3 and heat["passes"] == 10
    best = max(((r, c) for r in range(3) for c in range(3)), key=lambda rc: values[rc[0]][rc[1]])
    assert best == (0, 2)  # top-right cell
    assert values[2][0] == 0.0  # hiding an unrelated cell changes nothing
    assert heat["baseline"] == pytest.approx(_bright_corner_score(image))
    assert image.tobytes() == before  # the input is never modified


def test_cells_cover_the_image_exactly():
    boxes = explain.cell_boxes(101, 37, 4)
    assert boxes[0][:2] == (0, 0) and boxes[-1][2:] == (101, 37)
    assert sum((b[2] - b[0]) * (b[3] - b[1]) for b in boxes) == 101 * 37


def test_gradient_map_reflects_the_model_weights():
    class Tiny(torch.nn.Module):
        def forward(self, x):  # logit depends only on the red channel of the left half
            return x[:, 0, :, : x.shape[3] // 2].mean().reshape(1, 1)

    transform = lambda img: torch.ones(3, 16, 16)  # noqa: E731
    heat = explain.gradient_map(Image.new("RGB", (300, 200)), Tiny(), transform, threading.Lock(), pool=4)
    assert heat["rows"] == heat["cols"] == 4
    assert all(v > 0 for v in heat["values"][0][:2]) and all(v == 0 for v in heat["values"][0][2:])
    assert heat["box"] == pytest.approx([38 / 300, -12 / 200, 262 / 300, 212 / 200])  # 224 px crop, height zero-padded


def test_unsupported_models_are_refused_with_a_reason():
    for detector in ("detectra", "smaug"):
        with pytest.raises(explain.Unsupported, match="not"):
            explain.check_supported(detector, "gradient")
    explain.check_supported("univfd", "gradient")
    with pytest.raises(explain.Unsupported):
        explain.occlusion_map(_image(), _bright_corner_score, grid=12)


def test_explain_reports_score_prediction_and_limitations():
    result = explain.explain(_image(), "detectra", "occlusion", grid=3, scorer=_bright_corner_score)
    assert result["prediction"] == ("ai" if result["ai_score"] >= 0.5 else "real")
    assert any("not proof" in line for line in result["limitations"])


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setattr(explain, "production_scorer", lambda detector: _bright_corner_score)
    monkeypatch.setattr(research, "available_commit_gb", lambda: 8.0)  # tests must not depend on host memory
    app = FastAPI()
    app.include_router(research.router)
    user = type("U", (), {"id": "u1"})()
    app.dependency_overrides[research.current_user] = lambda: user
    return TestClient(app), app, user


def _png():
    buffer = io.BytesIO()
    _image(100, 80).save(buffer, format="PNG")
    return buffer.getvalue()


def test_api_runs_an_explanation_on_demand_for_its_owner_only(api):
    http, app, _ = api
    caps = http.get("/api/research/experiments").json()["explainability"]
    assert caps["detectors"]["detectra"]["methods"] == {"occlusion": True, "gradient": False}

    started = http.post("/api/research/explain", files={"file": ("a.png", _png(), "image/png")},
                        data={"detector": "smaug", "method": "occlusion", "grid": "3"})
    assert started.status_code == 202
    job = started.json()["job"]
    for _ in range(100):
        body = http.get(f"/api/research/explain/{job}").json()
        if body["status"] != "running":
            break
        time.sleep(0.02)
    assert body["status"] == "done" and body["result"]["heatmap"]["rows"] == 3

    app.dependency_overrides[research.current_user] = lambda: type("U", (), {"id": "someone-else"})()
    assert http.get(f"/api/research/explain/{job}").status_code == 404


def test_api_validates_requests(api):
    http, _, _ = api
    post = lambda **data: http.post("/api/research/explain", files={"file": ("a.png", _png(), "image/png")}, data=data)  # noqa: E731
    assert post(detector="detectra", method="gradient").status_code == 400
    assert post(detector="univfd", method="occlusion", grid="9").status_code == 400
    bad = http.post("/api/research/explain", files={"file": ("a.png", b"not an image", "image/png")}, data={"detector": "univfd"})
    assert bad.status_code == 400


def test_explain_api_requires_sign_in():
    app = FastAPI()
    app.include_router(research.router)
    assert TestClient(app).post("/api/research/explain", data={"detector": "univfd"}).status_code == 401


def test_centre_crop_box_matches_torchvision_padding():
    import torchvision.transforms.functional as F

    for w, h in ((300, 201), (150, 400), (224, 224), (225, 500)):
        box = explain.centre_crop_box(w, h)
        marker = torch.zeros(1, h, w)
        marker[0, 0, 0] = 1  # top-left pixel of the image
        crop = F.center_crop(marker, [224, 224])[0]
        found = (crop == 1).nonzero().tolist()
        if found:  # where the image's first pixel lands inside the crop
            y, x = found[0]
            assert box[0] * w == pytest.approx(-x) and box[1] * h == pytest.approx(-y)
        assert (box[2] - box[0]) * w == pytest.approx(224) and (box[3] - box[1]) * h == pytest.approx(224)


def test_orientation_is_applied_like_production(api):
    """A phone photo stored sideways with an EXIF rotation is analysed upright, as production verification does."""
    http, _, _ = api
    buffer = io.BytesIO()
    exif = Image.Exif()
    exif[0x0112] = 6  # rotate 90 degrees clockwise when displayed
    Image.new("RGB", (120, 80), (90, 90, 90)).save(buffer, format="JPEG", exif=exif)
    job = http.post("/api/research/explain", files={"file": ("p.jpg", buffer.getvalue(), "image/jpeg")},
                    data={"detector": "detectra", "method": "occlusion", "grid": "3"}).json()["job"]
    body = _wait(http, job)
    assert body["result"]["image_size"] == [80, 120]


def _wait(http, job):
    for _ in range(200):
        body = http.get(f"/api/research/jobs/{job}").json()
        if body["status"] != "running":
            return body
        time.sleep(0.02)
    raise AssertionError("job did not finish")


def test_jobs_refuse_low_memory_and_concurrent_runs_and_stop_at_the_time_limit(monkeypatch):
    from app.research import jobs

    with pytest.raises(jobs.LowMemory):
        jobs.submit("o", "x", lambda check: {}, memory=lambda: 0.5)
    gate = threading.Event()
    first = jobs.submit("o", "x", lambda check: gate.wait(5) and {"ok": True})
    with pytest.raises(jobs.JobBusy):
        jobs.submit("o", "x", lambda check: {})
    gate.set()
    for _ in range(200):
        if jobs.get("o", first)["status"] != "running":
            break
        time.sleep(0.01)
    assert jobs.get("o", first)["result"] == {"ok": True}
    assert jobs.get("someone-else", first) is None

    monkeypatch.setattr(jobs, "MAX_SECONDS", 0)
    def slow(check):
        for i in range(100):
            check(i, 100)
            time.sleep(0.001)
        return {}
    job = jobs.submit("o", "x", slow)
    for _ in range(200):
        if jobs.get("o", job)["status"] != "running":
            break
        time.sleep(0.01)
    assert jobs.get("o", job)["status"] == "error" and "limit" in jobs.get("o", job)["error"]
