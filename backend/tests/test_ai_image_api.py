"""Tests for the Detectra-OpenFake ONNX AI image API."""

import io

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app.api import ai_image_analysis as route
from app.services import ai_image_detector as service


def image_bytes(fmt="JPEG", size=(300, 260), mode="RGB", color=(120, 90, 60)):
    buffer = io.BytesIO()
    Image.new(mode, size, color).save(buffer, fmt)
    return buffer.getvalue()


class StandInDetector:
    """Fixed-score detector matching the current single-view ONNX contract."""

    def __init__(self, score=0.97):
        self.score = score
        self.calls = 0

    def analyse(self, image):
        self.calls += 1
        prediction = (
            service.LIKELY_AI
            if self.score >= service.AI_THRESHOLD
            else service.LIKELY_AUTHENTIC
        )
        return {
            "prediction": prediction,
            "reason": "detectra_openfake",
            "ai_score": float(self.score),
            "authentic_score": float(1.0 - self.score),
            "detail_view_disagrees": False,
            "views": [{
                "key": "full",
                "description": "Full image",
                "ai_score": float(self.score),
                "used_for_decision": True,
            }],
            "model": service.MODEL_NAME,
            "model_id": service.MODEL_ID,
            "device": "cpu",
            "device_name": "CPU",
        }


@pytest.fixture()
def client(monkeypatch):
    stand_in = StandInDetector()
    monkeypatch.setattr(route, "get_detector", lambda: stand_in)

    # Keep endpoint tests independent of optional secondary models/provenance.
    if hasattr(route, "run_smaug"):
        monkeypatch.setattr(route, "run_smaug", lambda image: {
            "available": False, "status": "unavailable"
        })

    if hasattr(route, "run_univfd"):
        monkeypatch.setattr(route, "run_univfd", lambda image: {
        "available": False,
        "status": "unavailable",
        "prediction": "UNAVAILABLE",
    })
    if hasattr(route, "verify_c2pa"):
        monkeypatch.setattr(route, "verify_c2pa", lambda *args, **kwargs: {
            "status": "not_present"
        })

    app = FastAPI()
    app.include_router(route.router)
    test_client = TestClient(app)
    test_client.stand_in = stand_in
    return test_client


def post(client, name, data, content_type="image/jpeg"):
    return client.post(
        "/api/ai-image/analyze",
        files={"file": (name, data, content_type)},
    )


@pytest.mark.parametrize(
    "name,fmt,mime",
    [
        ("a.jpg", "JPEG", "image/jpeg"),
        ("a.jpeg", "JPEG", "image/jpeg"),
        ("a.png", "PNG", "image/png"),
        ("a.webp", "WEBP", "image/webp"),
        ("a.gif", "GIF", "image/gif"),
        ("a.bmp", "BMP", "image/bmp"),
        ("a.tiff", "TIFF", "image/tiff"),
    ],
)
def test_supported_formats_are_analysed(client, name, fmt, mime):
    response = post(client, name, image_bytes(fmt), mime)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["filename"] == name
    assert body["prediction"] == service.INCONCLUSIVE
    assert body["detectra"]["prediction"] == service.LIKELY_AI
    assert 0.0 <= body["ai_score"] <= 1.0
    assert body["ai_score"] + body["authentic_score"] == pytest.approx(1.0)
    assert body["model"] == service.MODEL_NAME
    assert body["device"] == "cpu"
    assert body["image"]["format"] == fmt


def test_score_below_threshold_is_likely_authentic(client):
    client.stand_in.score = 0.03
    response = post(client, "a.jpg", image_bytes())
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["prediction"] == service.INCONCLUSIVE
    assert body["detectra"]["prediction"] == service.LIKELY_AUTHENTIC
    assert body["ai_score"] == pytest.approx(0.03)
    assert body["authentic_score"] == pytest.approx(0.97)


def test_score_at_threshold_is_likely_ai(client):
    client.stand_in.score = service.AI_THRESHOLD
    response = post(client, "a.jpg", image_bytes())
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["prediction"] == service.INCONCLUSIVE
    assert body["detectra"]["prediction"] == service.LIKELY_AI


def test_png_with_transparency_is_accepted(client):
    response = post(
        client, "t.png",
        image_bytes("PNG", mode="RGBA", color=(10, 20, 30, 0)),
        "image/png",
    )
    assert response.status_code == 200, response.text


def test_filename_path_is_removed(client):
    response = post(client, "..\\..\\secret\\pic.jpg", image_bytes())
    assert response.status_code == 200, response.text
    assert response.json()["filename"] == "pic.jpg"


def test_unsupported_extension_is_refused(client):
    response = post(client, "a.txt", b"not an image", "text/plain")
    assert response.status_code in (400, 415)
    assert client.stand_in.calls == 0


def test_text_renamed_to_jpg_is_refused(client):
    response = post(client, "a.jpg", b"this is not an image at all")
    assert response.status_code in (400, 415, 422)
    assert client.stand_in.calls == 0


def test_empty_file_is_refused(client):
    response = post(client, "a.jpg", b"")
    assert response.status_code in (400, 422)
    assert client.stand_in.calls == 0


def test_truncated_image_is_refused(client):
    data = image_bytes("PNG", size=(400, 400))
    response = post(client, "a.png", data[:len(data) // 2], "image/png")
    assert response.status_code in (400, 422)
    assert client.stand_in.calls == 0


def test_oversized_file_is_refused(client, monkeypatch):
    monkeypatch.setattr(route, "MAX_IMAGE_BYTES", 1000)
    response = post(client, "a.png", b"\x00" * 2000, "image/png")
    assert response.status_code == 413
    assert client.stand_in.calls == 0


def test_too_many_pixels_is_refused(client, monkeypatch):
    monkeypatch.setattr(route, "MAX_PIXELS", 10_000)
    response = post(client, "a.jpg", image_bytes(size=(300, 300)))
    assert response.status_code in (400, 413, 422)
    assert client.stand_in.calls == 0


def test_tiny_image_is_refused(client):
    response = post(client, "a.jpg", image_bytes(size=(32, 32)))
    assert response.status_code in (400, 422)
    assert "64 pixels" in response.json()["detail"]


def test_missing_file_field_is_validation_error(client):
    response = client.post("/api/ai-image/analyze")
    assert response.status_code == 422


def test_model_unavailable_gives_503_without_details(client, monkeypatch):
    def broken():
        raise service.DetectorUnavailable("C:\\secret\\missing-model")
    monkeypatch.setattr(route, "get_detector", broken)
    response = post(client, "a.jpg", image_bytes())
    assert response.status_code == 503
    assert "secret" not in response.text


def test_unexpected_error_gives_generic_500(client, monkeypatch):
    class Exploding:
        def analyse(self, image):
            raise RuntimeError("internal detail that must not leak")
    monkeypatch.setattr(route, "get_detector", lambda: Exploding())
    response = post(client, "a.jpg", image_bytes())
    assert response.status_code == 500
    assert "internal detail" not in response.text


def test_health_reports_current_supported_formats(client, monkeypatch):
    monkeypatch.setattr(service, "model_files_present", lambda: True)
    body = client.get("/api/ai-image/health").json()
    assert body["status"] == "available"
    assert body["max_upload_mb"] == 20
    assert body["supported_formats"] == sorted(route.SUPPORTED_FORMATS)


def test_health_says_when_model_files_are_missing(client, monkeypatch):
    monkeypatch.setattr(service, "model_files_present", lambda: False)
    monkeypatch.setattr(service, "_detector", None)
    body = client.get("/api/ai-image/health").json()
    assert body["status"] == "model_not_installed"


def test_onnx_detector_preprocessing_and_inference(tmp_path, monkeypatch):
    """Exercise the real detector wrapper with a mocked ONNX Runtime session."""
    model_cache = tmp_path / "models--s-gehring--detectra-openfake"
    snapshot = model_cache / "snapshots" / "test-snapshot"
    snapshot.mkdir(parents=True)
    (snapshot / "model.onnx").write_bytes(b"mock onnx model")

    class Input:
        name = "pixel_values"

    class FakeSession:
        def __init__(self, model_path, providers):
            assert str(model_path).endswith("model.onnx")
            assert providers == ["CPUExecutionProvider"]
        def get_inputs(self):
            return [Input()]
        def run(self, output_names, inputs):
            tensor = inputs["pixel_values"]
            assert tensor.shape == (1, 3, 384, 384)
            assert tensor.dtype == np.float32
            return [np.array([[0.25]], dtype=np.float32)]

    monkeypatch.setattr(service, "MODEL_CACHE", model_cache)
    monkeypatch.setattr(service.ort, "InferenceSession", FakeSession)
    monkeypatch.setattr(service, "_detector", None)

    detector = service.get_detector()
    assert service.get_detector() is detector

    result = detector.analyse(Image.new("RGB", (500, 400), (90, 120, 200)))
    expected = 1.0 / (1.0 + np.exp(-(0.552 * 0.25 + 0.1933)))

    assert result["prediction"] in (service.LIKELY_AI, service.LIKELY_AUTHENTIC)
    assert result["ai_score"] == pytest.approx(float(expected), rel=1e-5)
    assert result["authentic_score"] == pytest.approx(1.0 - float(expected), rel=1e-5)
    assert result["model"] == service.MODEL_NAME
    assert result["device"] == "cpu"
    assert len(result["views"]) == 1


def test_missing_onnx_model_files_raise_detector_unavailable(tmp_path, monkeypatch):
    monkeypatch.setattr(service, "MODEL_CACHE", tmp_path / "empty-cache")
    monkeypatch.setattr(service, "_detector", None)
    with pytest.raises(service.DetectorUnavailable):
        service.get_detector()


def test_response_carries_the_sha256_and_a_model_free_file_inspection(client):
    import hashlib

    exif = Image.Exif()
    exif[0x010F] = "CameraMaker"
    buffer = io.BytesIO()
    Image.new("RGB", (320, 240), (10, 20, 30)).save(buffer, "JPEG", exif=exif)
    data = buffer.getvalue()
    body = post(client, "camera.jpg", data).json()
    assert body["sha256"] == hashlib.sha256(data).hexdigest()
    inspection = body["file_inspection"]
    assert inspection["status"] == "ok"
    assert (inspection["format"], inspection["width"], inspection["height"]) == ("JPEG", 320, 240)
    assert inspection["metadata"]["exif_present"] is True
    assert inspection["metadata"]["exif_fields"]["Make"] == "CameraMaker"
    assert isinstance(inspection["observations"], list)
    assert "sha256" not in inspection and "limitations" not in inspection  # no duplicated fields


def test_a_failed_file_inspection_does_not_fail_the_analysis(client, monkeypatch):
    from app.services.image_analyzer import ImageError

    def refuse(data, declared):
        raise ImageError("This format's metadata cannot be read.")

    monkeypatch.setattr(route, "analyze_image_bytes", refuse)
    response = post(client, "a.jpg", image_bytes())
    assert response.status_code == 200
    assert response.json()["file_inspection"] == {"status": "unavailable", "message": "This format's metadata cannot be read."}
