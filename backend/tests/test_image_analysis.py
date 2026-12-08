import io

import pytest
from PIL import Image, ImageDraw
from sqlalchemy.exc import ProgrammingError, SQLAlchemyError

from app.services.image_analyzer import (
    ImageError,
    analyze_image_bytes,
    compare_image_bytes,
)

from .conftest import FakeSession
from .images import encode, jpeg_with_exif, pattern

BASE = pattern(1)
PNG = encode(BASE, "PNG")


def files(name="a.png", data=PNG, mime="image/png"):
    return {"file": (name, data, mime)}


# ---------------------------------------------------------------- valid images


@pytest.mark.parametrize(
    "fmt, mime, options",
    [("JPEG", "image/jpeg", {}), ("PNG", "image/png", {}), ("WEBP", "image/webp", {}), ("GIF", "image/gif", {})],
)
def test_supported_formats_are_analysed(fmt, mime, options):
    data = encode(BASE if fmt != "GIF" else BASE.convert("P"), fmt, **options)
    result = analyze_image_bytes(data, mime)
    assert result["format"] == fmt
    assert (result["width"], result["height"]) == BASE.size
    assert len(result["sha256"]) == 64
    assert result["file_size_bytes"] == len(data)


def test_animated_gif_reports_frames():
    frames = [pattern(i).convert("P") for i in range(3)]
    buffer = io.BytesIO()
    frames[0].save(buffer, "GIF", save_all=True, append_images=frames[1:])
    result = analyze_image_bytes(buffer.getvalue(), "image/gif")
    assert result["frames"] == 3 and result["animated"] is True


# --------------------------------------------------------------------- metadata


def test_exif_fields_are_extracted():
    result = analyze_image_bytes(jpeg_with_exif(), "image/jpeg")
    meta = result["metadata"]
    assert meta["status"] == "found"
    assert meta["exif_fields"]["Make"] == "TestCam"
    assert meta["exif_fields"]["Model"] == "Model 1"
    assert any("image editor" in line for line in result["observations"])


def test_missing_metadata_is_reported_without_accusation():
    meta = analyze_image_bytes(PNG, "image/png")["metadata"]
    assert meta["status"] == "none_found"
    assert meta["exif_tag_count"] == 0
    assert "does not show that the image was manipulated" in meta["note"]


def test_png_text_field_named_parameters_is_a_hint_only():
    from PIL.PngImagePlugin import PngInfo

    info = PngInfo()
    info.add_text("parameters", "a secret prompt that must never be echoed")
    data = encode(BASE, "PNG", pnginfo=info)
    result = analyze_image_bytes(data, "image/png")
    assert result["metadata"]["png_text_keys"] == ["parameters"]
    assert any("hint only" in line for line in result["observations"])
    assert "secret prompt" not in repr(result)


# ------------------------------------------------------------ invalid / unsafe


def test_empty_file_rejected():
    with pytest.raises(ImageError) as error:
        analyze_image_bytes(b"", None)
    assert error.value.status_code == 400


def test_text_file_pretending_to_be_png_rejected():
    with pytest.raises(ImageError) as error:
        analyze_image_bytes(b"this is not an image", "image/png")
    assert error.value.status_code == 415


def test_declared_type_must_match_contents():
    with pytest.raises(ImageError) as error:
        analyze_image_bytes(PNG, "image/jpeg")
    assert error.value.status_code == 415


def test_truncated_image_rejected():
    data = encode(BASE, "JPEG")
    with pytest.raises(ImageError) as error:
        analyze_image_bytes(data[: len(data) // 2], "image/jpeg")
    assert error.value.status_code == 422


def test_corrupted_png_rejected():
    data = bytearray(PNG)
    data[40:60] = b"\x00" * 20
    with pytest.raises(ImageError) as error:
        analyze_image_bytes(bytes(data), "image/png")
    assert error.value.status_code == 422


def test_image_with_too_many_pixels_rejected_before_decoding():
    huge = Image.new("L", (8000, 8000))  # 64 megapixels, tiny when compressed
    data = encode(huge, "PNG")
    with pytest.raises(ImageError) as error:
        analyze_image_bytes(data, "image/png")
    assert error.value.status_code == 422 and "megapixel" in error.value.message


# ------------------------------------------------------------------- comparison


def compare(a, b):
    return compare_image_bytes(a, "a", None, b, "b", None)


def test_identical_images_match_exactly():
    result = compare(PNG, PNG)
    assert result["exact_match"] is True and result["verdict"] == "identical_bytes"
    assert result["visual"] is None


def test_recompressed_image_is_visually_similar_but_not_identical():
    result = compare(PNG, encode(BASE, "JPEG", quality=60))
    assert result["exact_match"] is False
    assert result["verdict"] in ("visually_very_similar", "visually_similar")
    assert result["images"][0]["sha256"] != result["images"][1]["sha256"]


def test_resized_image_is_visually_similar():
    result = compare(PNG, encode(BASE.resize((128, 96)), "PNG"))
    assert result["exact_match"] is False
    assert result["verdict"] in ("visually_very_similar", "visually_similar")


def test_modified_image_is_not_reported_identical():
    edited = BASE.copy()
    ImageDraw.Draw(edited).rectangle([10, 10, 50, 40], fill=(0, 0, 0))
    result = compare(PNG, encode(edited, "PNG"))
    assert result["exact_match"] is False and result["verdict"] != "identical_bytes"


def test_unrelated_and_inverted_images_are_different():
    assert compare(PNG, encode(pattern(2), "PNG"))["verdict"] == "different"
    inverted = BASE.point(lambda v: 255 - v)
    assert compare(PNG, encode(inverted, "PNG"))["verdict"] == "different"


def test_comparison_states_its_limits():
    text = " ".join(compare(PNG, encode(pattern(2), "PNG"))["limitations"])
    assert "does not prove" in text and "not been tuned" in text


# -------------------------------------------------------------------------- API


def test_analyze_endpoint_anonymous(client, fake_session):
    response = client.post("/api/image/analyze", files=files())
    body = response.json()
    assert response.status_code == 200
    assert body["sha256"] and body["format"] == "PNG"
    assert body["saved_to_history"] is False and body["save_status"] == "not_logged_in"
    assert fake_session.params == []  # nothing written for an anonymous user

def test_ai_detection_returns_a_valid_result(client):
    response = client.post("/api/image/analyze", files=files())

    assert response.status_code == 200

    data = response.json()
    detection = data["ai_detection"]

    assert detection["available"] is True
    assert detection["status"] == "success"
    assert detection["score"] is not None
    assert detection["label"] is not None
    assert detection["model"] == "Detectra-OpenFake"


def test_invalid_file_returns_clear_errors(client):
    bad = client.post("/api/image/analyze", files=files("x.png", b"not an image"))
    assert bad.status_code == 415 and "not a supported image" in bad.json()["detail"]
    empty = client.post("/api/image/analyze", files=files("x.png", b""))
    assert empty.status_code == 400
    broken = client.post("/api/image/analyze", files=files("x.jpg", encode(BASE, "JPEG")[:500], "image/jpeg"))
    assert broken.status_code == 422


def test_oversized_upload_returns_413(client):
    big = b"\xff\xd8\xff" + b"0" * (25 * 1024 * 1024 + 10)
    response = client.post("/api/image/analyze", files=files("big.jpg", big, "image/jpeg"))
    assert response.status_code == 413


def test_missing_file_field_is_rejected(client):
    assert client.post("/api/image/analyze").status_code == 422


def test_compare_endpoint_identical_and_different(client):
    same = client.post("/api/image/compare", files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", PNG, "image/png")})
    assert same.status_code == 200 and same.json()["exact_match"] is True
    other = encode(pattern(2), "PNG")
    diff = client.post("/api/image/compare", files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", other, "image/png")})
    assert diff.status_code == 200 and diff.json()["verdict"] == "different"


def test_compare_endpoint_rejects_a_bad_second_file(client):
    response = client.post("/api/image/compare", files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", b"junk", "image/png")})
    assert response.status_code == 415


def test_logged_in_report_is_saved_for_the_session_user_only(client, fake_session, logged_in):
    response = client.post(
        "/api/image/analyze",
        files=files("mine.png"),
        data={"user_id": "22222222-2222-2222-2222-222222222222"},  # a spoof attempt
    )
    body = response.json()
    assert body["saved_to_history"] is True and body["save_status"] == "saved"
    saved = fake_session.params[0]
    assert saved["user_id"] == logged_in  # from the session, never from the request
    assert saved["filename"] == "mine.png" and saved["report_type"] == "metadata"
    assert fake_session.committed
    # only a small summary is stored: no EXIF values, no file contents
    assert "exif_fields" not in saved["details"] and "Make" not in saved["details"]


def test_logged_in_comparison_report_is_saved(client, fake_session, logged_in):
    other = encode(pattern(2), "PNG")
    body = client.post(
        "/api/image/compare",
        files={"file_a": ("a.png", PNG, "image/png"), "file_b": ("b.png", other, "image/png")},
    ).json()
    assert body["saved_to_history"] is True
    saved = fake_session.params[0]
    assert saved["report_type"] == "visual_comparison" and saved["other_filename"] == "b.png"


def test_save_failure_is_reported_honestly_and_analysis_is_still_returned(client, logged_in):
    from app.core.database import get_session
    from app.main import app

    failing = FakeSession(error=ProgrammingError("INSERT", {}, Exception('relation "image_analysis_reports" does not exist')))
    app.dependency_overrides[get_session] = lambda: failing
    body = client.post("/api/image/analyze", files=files()).json()
    assert body["sha256"]  # the analysis itself is still returned
    assert body["saved_to_history"] is False and body["save_status"] == "storage_not_ready"
    assert "migration 004" in body["save_message"]

    failing = FakeSession(error=SQLAlchemyError("boom"))
    app.dependency_overrides[get_session] = lambda: failing
    body = client.post("/api/image/analyze", files=files()).json()
    assert body["saved_to_history"] is False and body["save_status"] == "save_failed"


def test_unexpected_server_error_returns_a_clear_500(client, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("secret internal detail")

    monkeypatch.setattr("app.api.image_analysis.analyze_image_bytes", boom)
    response = client.post("/api/image/analyze", files=files())
    assert response.status_code == 500
    assert "secret internal detail" not in response.text


# ------------------------------------------------------- history / authorization


def test_history_requires_login(client):
    response = client.get("/api/verification/history")
    assert response.status_code == 401
    assert response.headers["cache-control"] == "no-store"


def test_image_routes_and_existing_routes_are_registered():
    from app.main import app

    paths = app.openapi()["paths"]
    for path in (
        "/api/image/analyze", "/api/image/compare", "/api/verification/analyze",
        "/api/verification/compare", "/api/verification/history",
        "/api/auth/login", "/api/auth/register", "/api/email/analyze", "/health",
    ):
        assert path in paths, path
