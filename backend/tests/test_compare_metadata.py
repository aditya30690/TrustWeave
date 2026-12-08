"""/api/image/compare returns full metadata for both images and saves ONE report."""
import io

from PIL import Image, PngImagePlugin

from app.services.image_analyzer import compare_image_bytes

from .images import encode, jpeg_with_exif, pattern

PNG_A = encode(pattern(1), "PNG")
PNG_B = encode(pattern(2), "PNG")


def post_compare(client, a, b, mime_a="image/png", mime_b="image/png"):
    return client.post(
        "/api/image/compare",
        files={"file_a": ("a", a, mime_a), "file_b": ("b", b, mime_b)},
    )


def test_each_image_has_full_facts_and_metadata(client):
    body = post_compare(client, PNG_A, PNG_B).json()
    for image in body["images"]:
        for key in (
            "filename", "sha256", "file_size_bytes", "format", "mime_type", "width", "height",
            "megapixels", "aspect_ratio", "metadata", "observations", "ai_detection",
        ):
            assert key in image, key
        assert image["metadata"]["status"] == "none_found"
        detection = image["ai_detection"]

    assert detection["status"] in {"success", "unavailable"}
    if detection["available"]:
        assert detection["score"] is not None
        assert 0.0 <= detection["score"] <= 1.0
        assert detection["label"]
    else:
        assert detection["score"] is None
    assert body["images"][0]["aspect_ratio"] == round(256 / 192, 4)
    assert body["metadata_differences"] == []


def test_existing_response_fields_are_unchanged(client):
    body = post_compare(client, PNG_A, PNG_A).json()
    assert body["exact_match"] is True and body["verdict"] == "identical_bytes"
    assert body["visual"] is None
    assert body["limitations"] and body["explanation"]


def test_metadata_differences_between_a_photo_and_a_stripped_copy(client):
    with_exif = jpeg_with_exif(make="TestCam", model="Model 1", software="Adobe Photoshop 25.0")
    stripped = encode(Image.open(io.BytesIO(with_exif)).convert("RGB"), "JPEG")
    body = post_compare(client, with_exif, stripped, "image/jpeg", "image/jpeg").json()

    assert body["exact_match"] is False
    assert body["images"][0]["metadata"]["exif_present"] is True
    assert body["images"][1]["metadata"]["exif_present"] is False
    fields = {d["field"]: d for d in body["metadata_differences"]}
    assert fields["EXIF present"]["a"] is True and fields["EXIF present"]["b"] is False
    assert fields["EXIF Make"]["a"] == "TestCam" and fields["EXIF Make"]["b"] is None
    assert "EXIF Software" in fields


def test_text_field_values_and_gps_coordinates_are_never_returned(client):
    secret_prompt = "a secret prompt about my house"
    info = PngImagePlugin.PngInfo()
    info.add_text("parameters", secret_prompt)
    png_with_text = encode(pattern(3), "PNG", pnginfo=info)

    image = pattern(4)
    exif = image.getexif()
    exif.get_ifd(0x8825)[2] = (12.0, 34.0, 56.0)  # GPSLatitude
    exif.get_ifd(0x8825)[1] = "N"
    jpeg_with_gps = encode(image, "JPEG", exif=exif)

    response = client.post(
        "/api/image/compare",
        files={
            "file_a": ("a.png", png_with_text, "image/png"),
            "file_b": ("b.jpg", jpeg_with_gps, "image/jpeg"),
        },
    )
    raw = response.text
    body = response.json()
    assert secret_prompt not in raw
    assert "12.0" not in raw and "56.0" not in raw
    assert body["images"][0]["metadata"]["png_text_keys"] == ["parameters"]
    assert body["images"][1]["metadata"]["gps_present"] is True
    assert {"GPS data present", "Text field 'parameters'"} <= {d["field"] for d in body["metadata_differences"]}


def test_logged_in_comparison_saves_exactly_one_report(client, fake_session, logged_in):
    body = post_compare(client, PNG_A, PNG_B).json()
    assert body["saved_to_history"] is True
    assert len(fake_session.params) == 1, "one history record per comparison"
    saved = fake_session.params[0]
    assert saved["report_type"] == "visual_comparison"
    assert saved["user_id"] == logged_in
    assert "details" in saved and "metadata" not in saved["details"]  # a small summary only


def test_anonymous_comparison_saves_nothing(client, fake_session):
    body = post_compare(client, PNG_A, PNG_B).json()
    assert body["saved_to_history"] is False and body["save_status"] == "not_logged_in"
    assert fake_session.params == []


def test_service_function_keeps_working_without_the_api():
    result = compare_image_bytes(PNG_A, "a.png", "image/png", PNG_B, "b.png", "image/png")
    assert result["images"][0]["metadata"]["status"] == "none_found"
    assert isinstance(result["metadata_differences"], list)