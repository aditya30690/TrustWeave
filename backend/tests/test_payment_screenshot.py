"""Payment screenshot analysis. All images are synthetic; nothing here is a real payment."""
import io
import subprocess
from datetime import date

import pytest
from PIL import Image, ImageDraw, ImageFont

from app.services.ocr import find_tesseract, run_ocr
from app.services.payment_screenshot import analyze_payment_screenshot, extract_fields

from .images import encode, jpeg_with_exif, pattern
def blank_png(size=(300, 300)):
    from io import BytesIO
    from PIL import Image

    image = Image.new("RGB", size, "white")
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()

TODAY = date(2026, 10, 28)
GOOD_LINES = [
    "Payment Successful",
    "Rs. 1,500.00",
    "To: ramesh@oksbi",
    "UPI Ref No: 412345678901",
    "27 Oct 2020, 10:42 AM",
    "Paid via Google Pay",
]
GOOD_TEXT = "\n".join(GOOD_LINES)

needs_ocr = pytest.mark.skipif(find_tesseract() is None, reason="Tesseract is not installed")


def receipt(lines, fmt="PNG", size=(720, 1440), **options) -> bytes:
    """A plain synthetic 'receipt': dark text on a light background."""
    image = Image.new("RGB", size, (250, 250, 250))
    draw = ImageDraw.Draw(image)
    big, small = ImageFont.load_default(size=44), ImageFont.load_default(size=30)
    y = 120
    for index, line in enumerate(lines):
        draw.text((60, y), line, fill=(20, 20, 20), font=big if index < 2 else small)
        y += 90
    buffer = io.BytesIO()
    image.save(buffer, fmt, **options)
    return buffer.getvalue()


def fake_ocr(text, status="ok", low=(), mean=95.0, boxes=()):
    """
    Stands in for Tesseract so the rules can be tested without it.
    Every word gets confidence 95, except words containing a fragment in `low` (confidence 40).
    """
    def run(_image):
        if status == "ok":
            words = [(w, 40.0 if any(f.lower() in w.lower() for f in low) else 95.0) for w in text.split()]
            return {"status": "ok", "reason": None, "text": text, "words": words, "boxes": list(boxes),
                    "word_count": len(words), "mean_confidence": mean}
        return {"status": status, "reason": f"OCR {status} for this test.", "text": "", "words": [], "word_count": 0, "mean_confidence": None}
    return run


PNG = receipt(["placeholder"])


def analyse(text=GOOD_TEXT, data=PNG, mime="image/png", **kw):
    ocr_options = {
        key: kw.pop(key)
        for key in ("status", "low", "mean", "boxes")
        if key in kw
    }
    return analyze_payment_screenshot(
        data,
        mime,
        ocr=fake_ocr(text, **ocr_options),
        today=TODAY,
        **kw,
    )


def codes(result):
    return {item["code"] for item in result["indicators"]}


# ------------------------------------------------------------ field extraction


def test_normal_receipt_text_is_read_into_fields():
    fields = extract_fields(GOOD_TEXT)
    assert fields["amounts"] == ["1500.00"]
    assert fields["reference_number"] == "412345678901"
    assert fields["dates"] == ["2020-10-27"] and fields["times"] == ["10:42 AM"]
    assert "successful" in fields["success_words"]
    assert fields["payment_app_mentions"][0]["name"] == "Google Pay"


def test_upi_ids_are_masked_and_the_full_id_never_returned():
    fields = extract_fields(GOOD_TEXT)
    assert fields["upi_ids_masked"] == ["ra***@oksbi"]
    assert "ramesh" not in str(analyse())


# ----------------------------------------------------------------- rule checks


def test_a_consistent_receipt_has_no_warnings():
    result = analyse()
    assert result["indicators"] == [] and result["risk"]["score"] == 0 and result["risk"]["level"] == "Low"
    assert result["confidence"]["level"] == "moderate"
    assert result["assessment"]["status"] == "no_warnings_found"


def test_success_and_failure_on_one_screen_is_flagged_with_its_evidence():
    result = analyse(GOOD_TEXT + "\nPayment Failed")
    item = next(i for i in result["indicators"] if i["code"] == "contradictory_status")
    assert "failed" in item["detail"] and "successful" in item["detail"] and item["weight"] == 20
    assert result["risk"]["level"] == "Medium"


def test_impossible_time_is_flagged():
    assert "impossible_time" in codes(analyse(GOOD_TEXT.replace("10:42 AM", "25:71 PM")))


def test_a_date_in_the_future_is_flagged_but_a_past_date_is_not():
    assert "future_date" in codes(analyse(GOOD_TEXT.replace("2020", "2031")))
    assert "future_date" not in codes(analyse())


def test_reference_number_with_wrong_length_is_flagged():
    assert "reference_length" in codes(analyse(GOOD_TEXT.replace("412345678901", "4123456789")))
    assert "reference_length" not in codes(analyse())



def test_levels_follow_the_documented_thresholds():
    one = analyse(GOOD_TEXT.replace("2020", "2031"))  # 25 -> Medium
    two = analyse(GOOD_TEXT.replace("2020", "2031") + "\nPayment Failed")  # 25 + 20 -> High
    assert (one["risk"]["score"], one["risk"]["level"]) == (25, "Medium")
    assert (two["risk"]["score"], two["risk"]["level"]) == (45, "High")
    assert "NOT the probability" in two["risk"]["meaning"] and len(two["risk"]["scale"]) == 3


def test_every_result_says_a_screenshot_cannot_prove_payment():
    result = analyse()
    assert "can never prove that a payment happened" in result["verification_notice"]
    # ml_model is the separate UnivFD screening result, reported whether or not the model is installed.
    assert result["ml_model"] is result["univfd"]
    assert isinstance(result["ml_model"]["available"], bool)


# ---------------------------------------------------------------- image evidence


def test_missing_metadata_is_reported_but_never_adds_to_the_score():
    result = analyse()
    assert any(e["code"] == "metadata_none" and "not scored" in e["title"] for e in result["evidence"])
    assert result["risk"]["score"] == 0


def test_editing_software_in_metadata_is_a_moderate_warning_with_its_evidence():
    data = jpeg_with_exif(software="Adobe Photoshop 25.0")
    result = analyze_payment_screenshot(data, "image/jpeg", ocr=fake_ocr(GOOD_TEXT), today=TODAY)
    item = next(i for i in result["indicators"] if i["code"] == "editing_software")
    assert "Photoshop" in item["detail"] and item["weight"] == 10


def test_jpeg_gets_a_quality_estimate_and_png_says_the_test_does_not_apply():
    jpeg = analyze_payment_screenshot(encode(pattern(1), "JPEG", quality=70), "image/jpeg", ocr=fake_ocr(GOOD_TEXT), today=TODAY)
    assert any(e["code"] == "jpeg_quality" for e in jpeg["evidence"])
    png_checks = {c["name"]: c for c in analyse()["checks"]}
    assert png_checks["JPEG re-compression test (information only)"]["status"] == "not_applicable"

# ------------------------------------------- false-positive regression tests

SCORE_FREE_NOTES = "not scored"


def test_genuine_screenshot_where_ocr_missed_the_amount_and_reference_is_inconclusive_not_suspicious():
    result = analyse("Payment Successful\nThank you")
    assert result["risk"]["score"] == 0 and result["indicators"] == []
    assert result["assessment"]["status"] == "inconclusive"
    missing = {u["code"] for u in result["unreadable"]}
    assert {"amount_not_read", "reference_not_read"} <= missing
    assert "not evidence of manipulation" in result["assessment"]["explanation"]
    assert not any("missing" in i["code"] for i in result["indicators"])


def test_each_single_missing_field_is_reported_but_never_scored():
    for removed in ("Rs. 1,500.00", "UPI Ref No: 412345678901", "27 Oct 2020, 10:42 AM"):
        result = analyse(GOOD_TEXT.replace(removed, ""))
        assert result["risk"]["score"] == 0 and result["indicators"] == [], removed
        assert result["assessment"]["status"] in ("inconclusive", "no_warnings_found")


@pytest.mark.parametrize("size", [(1200, 600), (300, 300), (2000, 900), (500, 2400)])
def test_unusual_dimensions_are_not_scored(size):
    result = analyse(data=blank_png(size))
    assert result["indicators"] == [] and result["risk"]["score"] == 0
    assert result["assessment"]["status"] == "no_warnings_found"

    shape = next(
        (e for e in result["evidence"]
         if e["code"] in ("shape_unusual", "shape_typical")),
        None,
    )
    assert shape is not None

    if shape["code"] == "shape_unusual":
        assert SCORE_FREE_NOTES in shape["title"]


def test_absent_metadata_is_not_scored_and_says_so():
    result = analyse()
    note = next(e for e in result["evidence"] if e["code"] == "metadata_none")
    assert "not scored" in note["title"] and "adds nothing" in note["detail"]
    assert result["risk"]["score"] == 0 and result["assessment"]["status"] == "no_warnings_found"


def test_heavy_jpeg_compression_is_not_scored():
    data = encode(pattern(1), "JPEG", quality=20)
    result = analyze_payment_screenshot(data, "image/jpeg", ocr=fake_ocr(GOOD_TEXT), today=TODAY)
    assert result["indicators"] == []
    assert any(e["code"] == "jpeg_quality" and "not scored" in e["title"] for e in result["evidence"])


def test_several_app_names_are_ambiguous_and_never_a_warning():
    result = analyse("Payment Successful\nRs. 500.00\nUPI Ref No: 412345678901\n27 Oct 2020, 10:42 AM\n"
                     "Paid via Google Pay\nBHIM UPI")
    mentions = {m["name"]: m for m in result["extracted_fields"]["payment_app_mentions"]}
    assert set(mentions) == {"Google Pay", "BHIM"}
    assert all(m["certainty"] == "ambiguous" for m in mentions.values())
    assert "mixed_app_names" not in codes(result) and result["risk"]["score"] == 0
    assert any(u["code"] == "app_name_ambiguous" for u in result["unreadable"])
    assert not any(m["certainty"] == "certain" for m in mentions.values())


def test_a_low_confidence_app_name_is_ambiguous():
    result = analyse(GOOD_TEXT.replace("Google Pay", "Paytm"), low=("Paytm",))
    mention = result["extracted_fields"]["payment_app_mentions"][0]
    assert mention["name"] == "Paytm" and mention["certainty"] == "ambiguous"
    assert "low OCR confidence" in mention["reason"]


def test_a_single_clearly_read_app_name_is_likely_but_never_certain():
    text = "PhonePe\nPayment Successful\nRs. 500.00\nUPI Ref No: 412345678901\n27 Oct 2020, 10:42 AM"
    mention = extract_fields(text, [(w, 95.0) for w in text.split()])["payment_app_mentions"][0]
    assert mention["name"] == "PhonePe" and mention["certainty"] == "likely"


def test_an_app_name_alone_does_not_make_a_screenshot_look_like_a_payment():
    result = analyse("Welcome to Google Pay\nPaytm and PhonePe are popular")
    assert result["assessment"]["status"] == "inconclusive"
    assert any(u["code"] == "no_payment_text" for u in result["unreadable"])


def test_the_word_cred_inside_other_words_is_not_an_app_name():
    names = [m["name"] for m in extract_fields("Amount credited to account\nincredible offer")["payment_app_mentions"]]
    assert "CRED" not in names


@pytest.mark.parametrize("text", [
    "Rs. 500.00 sent\nWallet balance updated\nTransaction ID: WAL98765432\nSuccessful\n27 Oct 2020",
    "Fund transfer completed\nINR 25,000.00\nUTR: SBIN520301234567\nBeneficiary account ending 4821\n27 Oct 2020, 14:05",
    "Payment Successful\n\u20b9 750.00\nUPI Ref No: 412345678901\n27 Oct 2020, 10:42 AM",
])
def test_different_app_styles_are_read_without_warnings(text):
    result = analyse(text)
    assert result["extracted_fields"]["amounts"], "amount should be read"
    assert result["indicators"] == [] and result["risk"]["score"] == 0


def test_failure_wording_in_help_text_is_not_a_contradiction():
    result = analyse(GOOD_TEXT + "\nPayment failed? Contact support")
    assert "contradictory_status" not in codes(result) and result["risk"]["score"] == 0
    assert any(u["code"] == "failure_wording_in_help_text" for u in result["unreadable"])


def test_a_real_contradictory_status_line_is_still_flagged():
    result = analyse(GOOD_TEXT + "\nPayment Failed")
    assert "contradictory_status" in codes(result)
    assert result["assessment"]["status"] == "warnings_found"
    assert result["risk"]["level"] == "Medium"


def test_contradiction_read_with_low_confidence_is_reported_but_not_scored():
    result = analyse(GOOD_TEXT + "\nPayment Failed", low=("Failed",))
    assert "contradictory_status" not in codes(result)
    assert any(u["code"] == "uncertain_status" for u in result["unreadable"])


def test_a_manipulated_screenshot_with_several_contradictions_is_high():
    text = GOOD_TEXT.replace("2020", "2031").replace("10:42 AM", "25:71 PM") + "\nPayment Failed"
    result = analyse(text)
    assert {"contradictory_status", "future_date", "impossible_time"} <= codes(result)
    assert result["risk"]["level"] == "High" and result["assessment"]["status"] == "warnings_found"


def test_low_confidence_digits_go_to_unreadable_instead_of_being_scored():
    future = analyse(GOOD_TEXT.replace("2020", "2031"), low=("2031",))
    assert "future_date" not in codes(future) and any(u["code"] == "uncertain_date" for u in future["unreadable"])
    short_ref = analyse(GOOD_TEXT.replace("412345678901", "4123456789"), low=("4123456789",))
    assert "reference_length" not in codes(short_ref)
    assert any(u["code"] == "uncertain_reference" for u in short_ref["unreadable"])
    time = analyse(GOOD_TEXT.replace("10:42 AM", "25:71 PM"), low=("25:71",))
    assert "impossible_time" not in codes(time) and any(u["code"] == "uncertain_time" for u in time["unreadable"])


def test_a_bank_reference_that_is_not_a_upi_reference_is_not_checked_for_12_digits():
    text = "Fund transfer completed\nINR 25,000.00\nReference No: 4123456789012\n27 Oct 2020, 14:05"
    assert "reference_length" not in codes(analyse(text))


def test_very_low_average_ocr_confidence_is_reported_as_unreadable():
    result = analyze_payment_screenshot(PNG, "image/png", ocr=fake_ocr(GOOD_TEXT, mean=40.0), today=TODAY)
    assert any(u["code"] == "ocr_low_confidence" for u in result["unreadable"])
    assert result["risk"]["score"] == 0


def test_the_score_is_labelled_heuristic_everywhere():
    result = analyse()
    assert result["risk"]["kind"] == "heuristic"
    assert result["risk"]["meaning"].startswith("This is a heuristic score")
    assert "NOT the probability" in result["risk"]["meaning"]


def test_a_clean_result_never_claims_the_screenshot_is_genuine():
    assessment = analyse()["assessment"]
    assert assessment["status"] == "no_warnings_found" and assessment["label"] == "No warnings found"
    text = (assessment["label"] + " " + assessment["explanation"]).lower()
    assert "not confirmation" in text
    assert "genuine" not in assessment["label"].lower() and "fake" not in assessment["label"].lower()
    assert "not confirmation that the screenshot is genuine" in text
    assert "is fake" not in text and "authentic" not in text


def test_editing_software_still_counts_even_when_nothing_else_does():
    data = jpeg_with_exif(software="Adobe Photoshop 25.0")
    result = analyze_payment_screenshot(data, "image/jpeg", ocr=fake_ocr("", "no_text"), today=TODAY)
    assert "editing_software" in codes(result) and result["assessment"]["status"] == "warnings_found"


def test_extracted_text_is_not_returned_wholesale():
    marker = "ZXQ9UNIQUEMARKER"
    result = analyse(GOOD_TEXT + "\n" + marker)
    assert marker not in str(result) and "words" not in result["ocr"]

# ------------------------------------------------------ missing / failed OCR


@pytest.mark.parametrize("status", ["unavailable", "failed", "no_text"])
def test_missing_ocr_is_reported_honestly_and_never_invents_fields(status):
    result = analyze_payment_screenshot(PNG, "image/png", ocr=fake_ocr("", status), today=TODAY)
    assert result["extracted_fields"] is None and result["indicators"] == []
    assert result["confidence"]["level"] == "limited"
    assert result["ocr"]["status"] == status
    assert result["assessment"]["status"] == "inconclusive"
    assert result["risk"]["score"] == 0 and any(u["code"] == "ocr_not_read" for u in result["unreadable"])


def test_text_that_is_not_about_payments_skips_the_transaction_rules():
    result = analyse("Holiday photos 2020 hello world")
    checks = {c["name"]: c["status"] for c in result["checks"]}
    assert checks["Transaction consistency"] == "skipped"
    assert result["assessment"]["status"] == "inconclusive"
    assert any(u["code"] == "no_payment_text" for u in result["unreadable"])


def test_tesseract_not_installed(monkeypatch):
    monkeypatch.setattr("app.services.ocr.find_tesseract", lambda: None)
    assert run_ocr(Image.new("RGB", (50, 50)))["status"] == "unavailable"


def test_tesseract_timeout_and_crash_are_handled(monkeypatch):
    monkeypatch.setattr("app.services.ocr.find_tesseract", lambda: "/fake/tesseract")

    def timeout(*_a, **_k):
        raise subprocess.TimeoutExpired("tesseract", 1)

    monkeypatch.setattr("app.services.ocr.subprocess.run", timeout)
    assert run_ocr(Image.new("RGB", (50, 50)))["status"] == "failed"

    monkeypatch.setattr("app.services.ocr.subprocess.run", lambda *_a, **_k: subprocess.CompletedProcess([], 1, b"", b"boom"))
    result = run_ocr(Image.new("RGB", (50, 50)))
    assert result["status"] == "failed" and "boom" not in str(result)


# ------------------------------------------------------------- real OCR (skipped without Tesseract)


@needs_ocr
def test_real_ocr_reads_a_synthetic_receipt_and_finds_nothing_suspicious():
    result = analyze_payment_screenshot(receipt(GOOD_LINES), "image/png", today=TODAY)
    assert result["ocr"]["status"] == "ok"
    assert result["extracted_fields"]["amounts"] == ["1500.00"]
    assert result["extracted_fields"]["reference_number"] == "412345678901"
    assert result["risk"]["level"] == "Low" and result["indicators"] == []


@needs_ocr
def test_real_ocr_finds_a_modified_receipt_that_contradicts_itself():

    data = receipt(GOOD_LINES + ["Payment Failed"])

    print(run_ocr(Image.open(io.BytesIO(data))))

    result = analyze_payment_screenshot(
        data, "image/png", today=TODAY
    )
    print("RESULT:", result)
    assert "contradictory_status" in codes(result)


@needs_ocr
def test_real_ocr_flags_a_future_date_and_still_works_on_a_jpeg():
    lines = [line.replace("2020", "2099") for line in GOOD_LINES]
    result = analyze_payment_screenshot(receipt(lines, "JPEG", quality=85), "image/jpeg", today=TODAY)
    assert "future_date" in codes(result)


@needs_ocr
def test_real_ocr_on_a_blank_image_reports_no_text():
    blank = encode(Image.new("RGB", (600, 1200), (255, 255, 255)), "PNG")
    result = analyze_payment_screenshot(blank, "image/png", today=TODAY)
    assert result["ocr"]["status"] == "no_text" and result["confidence"]["level"] == "limited"


# ------------------------------------------------------------------- the endpoint


def post(client, data, mime="image/png", name="shot.png"):
    return client.post("/api/payment/analyze", files={"file": (name, data, mime)})


def test_endpoint_returns_a_full_result_and_saves_nothing(client, fake_session, logged_in):
    response = post(client, PNG)
    body = response.json()

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"

    for key in (
        "assessment",
        "unreadable",
        "risk",
        "confidence",
        "indicators",
        "evidence",
        "extracted_fields",
        "ocr",
        "checks",
        "limitations",
        "verification_notice",
        "ml_model",
    ):
        assert key in body, key

    assert body["saved_to_history"] is False
    assert "not saved" in body["save_message"]
    assert fake_session.params == [], (
        "nothing may be written to the database, even for a logged-in user"
    )
    assert key in body, key
    assert key in body, key
    assert body["saved_to_history"] is False and "not saved" in body["save_message"]
    assert fake_session.params == [], "nothing may be written to the database, even for a logged-in user"


def test_endpoint_works_without_login(client):
    assert post(client, PNG).status_code == 200


def test_endpoint_rejects_bad_uploads_with_clear_messages(client):
    assert post(client, b"").status_code == 400
    assert post(client, b"just some text", "image/png").status_code == 415
    assert post(client, b"%PDF-1.4 fake", "application/pdf", "x.pdf").status_code == 415
    assert post(client, PNG, "image/jpeg").status_code == 415  # label does not match content
    truncated = post(client, PNG[: len(PNG) // 2])
    assert truncated.status_code == 422 and "corrupt" in truncated.json()["detail"]


def test_endpoint_rejects_gif_and_bmp_as_unsupported(client):
    gif = encode(pattern(1), "GIF")
    bmp = encode(pattern(1), "BMP")
    assert post(client, gif, "image/gif", "a.gif").status_code == 415
    assert post(client, bmp, "image/bmp", "a.bmp").status_code == 415


def test_endpoint_rejects_oversized_uploads(client, monkeypatch):
    monkeypatch.setattr("app.api.image_analysis.MAX_IMAGE_BYTES", 100)
    assert post(client, PNG).status_code == 413


def test_endpoint_still_answers_when_ocr_fails(client, monkeypatch):
    monkeypatch.setattr("app.services.ocr.find_tesseract", lambda: "/fake/tesseract")
    monkeypatch.setattr("app.services.ocr.subprocess.run", lambda *_a, **_k: (_ for _ in ()).throw(subprocess.TimeoutExpired("t", 1)))
    body = post(client, PNG).json()
    assert body["ocr"]["status"] == "failed" and body["confidence"]["level"] == "limited"


def test_unexpected_errors_return_a_safe_message(client, monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("secret internal path /etc/passwd")

    monkeypatch.setattr("app.api.payment_analysis.analyze_payment_screenshot", boom)
    response = post(client, PNG)
    assert response.status_code == 500 and "secret" not in response.text and "/etc" not in response.text

# ---- rupee sign misread by OCR (regression: genuine PhonePe screenshot, amount reported as "Not read") ----

# The text Tesseract 5.3 really produced for that screenshot: the rupee sign came back as "~" ("~250").
PHONEPE_OCR_TEXT = (
    "Payment Successful\n25 October 2026 at 07:47 PM\nNIKHIL SEN\neooce \u00b07041@ybl\nSplit Expense\n~250\n"
    "View Details\nShare Receipt\nPRESENTING\nPhonePe\nInvest\nDone"
)


@pytest.mark.parametrize("shown", ["~250", "=250", "#250", "%250", "~ 250", "~250 Split Expense"])
def test_amount_with_a_misread_rupee_sign_is_extracted(shown):
    assert extract_fields(f"Payment Successful\n{shown}\nDone")["amounts"] == ["250"]


def test_amount_with_a_misread_rupee_sign_keeps_commas_and_decimals():
    assert extract_fields("Payment Successful\n~1,250.50\nDone")["amounts"] == ["1250.50"]


def test_real_rupee_sign_still_wins_over_the_fallback():
    assert extract_fields("\u20b9500\n~250")["amounts"] == ["500"]


@pytest.mark.parametrize("text", [
    "25 October 2026 at 07:47 PM",   # date and time are not amounts
    "Reference 412345678901",
    "Sale - 5 items",                # a dash is not treated as a rupee sign
    "Total ~ about 250 later",       # symbol not at the start of a line
    "~",
])
def test_the_fallback_does_not_invent_amounts(text):
    assert extract_fields(text)["amounts"] == []


def test_phonepe_screenshot_text_reads_amount_date_time_and_status():
    result = analyze_payment_screenshot(PNG, "image/png", ocr=fake_ocr(PHONEPE_OCR_TEXT, mean=80.6), today=date(2026, 10, 31))
    fields = result["extracted_fields"]
    assert fields["amounts"] == ["250"]
    assert fields["dates"] == ["2026-10-25"] and fields["times"] == ["07:47 PM"]
    assert "successful" in fields["success_words"]
    assert "amount_not_read" not in {item["code"] for item in result["unreadable"]}


# ---- no "no warnings found" when the amount cannot be read (regression: edited Rs.50 screenshot) ----

# What the OCR really produced for that screenshot (a Google Pay screen, Rs.50). The rupee sign was read as the digit "2",
# so the amount came out as a bare "250". Reference, date, time and status were all read.
EDITED_50_OCR_TEXT = (
    "10:34 X\n116.3 S\nKB/s\nall a 56%\nTo NIKHIL SEN\n250\n\u00a9 Completed\n20 Sept 2026, 10:34pm\nit HDFC Bank 4826\n"
    "UPI transaction ID\n138462057913\nTo: NIKHIL SEN\n7041@yblI on PhonePe\nFrom: MOHAN KUMAR (HDFC Bank)\n"
    "+*\u00a2k71-4@okhdfcbank on Google Pay\nGoogle transaction ID\nHaving issues?\nShare"
)


def box(text, conf=90.0, height=21):
    return {"text": text, "conf": conf, "left": 10, "top": 10, "width": 40, "height": height, "pass": "original"}


def screen_boxes(headline, headline_height=78, headline_conf=58.0):
    """Word boxes for a screen: ordinary small text plus one big headline number."""
    return [box(w) for w in ("To", "NIKHIL", "SEN", "Completed", "UPI", "transaction", "ID")] + [
        box(headline, headline_conf, headline_height)]


def test_edited_50_screenshot_is_inconclusive_and_never_no_warnings_found():
    result = analyse(EDITED_50_OCR_TEXT, boxes=screen_boxes("250"))
    fields = result["extracted_fields"]
    assert fields["reference_number"] == "138462057913" and fields["dates"] == ["2026-09-20"]  # these WERE read
    assert fields["amounts"] == []  # the amount was not accepted
    assert result["assessment"]["status"] == "inconclusive"
    assert result["risk"]["score"] == 0 and result["indicators"] == []
    assert result["confidence"]["level"] == "limited"


def test_the_explanation_says_the_amount_is_the_problem_and_lists_what_it_could_be():
    result = analyse(EDITED_50_OCR_TEXT, boxes=screen_boxes("250"))
    explanation = result["assessment"]["explanation"]
    assert "amount could not be read reliably" in explanation and "250 or 50" in explanation
    assert "not evidence of manipulation" in explanation
    note = next(u for u in result["unreadable"] if u["code"] == "amount_ambiguous")
    assert "250 or 50" in note["detail"] and "No amount was accepted" in note["detail"]


def test_an_ambiguous_amount_is_never_guessed():
    fields = analyse(EDITED_50_OCR_TEXT, boxes=screen_boxes("250"))["extracted_fields"]
    assert fields["amounts"] == []
    assert fields["amount_uncertain"] == {"as_read": "250", "possible_values": ["250", "50"], "ocr_confidence": 58}


def test_the_same_screen_without_word_boxes_is_inconclusive_with_no_amount_note():
    result = analyse(EDITED_50_OCR_TEXT)  # no boxes: nothing says which number is the headline
    assert result["assessment"]["status"] == "inconclusive"
    assert result["extracted_fields"]["amount_uncertain"] is None
    assert any(u["code"] == "amount_not_read" for u in result["unreadable"])


def test_a_big_number_that_cannot_lose_a_leading_digit_lists_only_itself():
    fields = analyse(EDITED_50_OCR_TEXT.replace("\n250\n", "\n450\n"), boxes=screen_boxes("450"))["extracted_fields"]
    assert fields["amount_uncertain"]["possible_values"] == ["450"]


def test_no_amount_means_no_clear_result_even_when_everything_else_is_read():
    result = analyse(GOOD_TEXT.replace("Rs. 1,500.00", ""))
    assert result["extracted_fields"]["reference_number"] == "412345678901" and result["extracted_fields"]["dates"]
    assert result["assessment"]["status"] == "inconclusive"
    assert "amount" in result["assessment"]["explanation"]
    assert result["risk"]["score"] == 0


def test_a_real_contradiction_is_still_a_warning_when_the_amount_is_unreadable():
    result = analyse(GOOD_TEXT.replace("Rs. 1,500.00", "") + "\nPayment Failed")
    assert result["assessment"]["status"] == "warnings_found" and "contradictory_status" in codes(result)


def test_a_screen_with_a_readable_amount_is_unchanged():
    result = analyse()
    assert result["extracted_fields"]["amounts"] == ["1500.00"] and result["extracted_fields"]["amount_uncertain"] is None
    assert result["assessment"]["status"] == "no_warnings_found"


def test_a_big_number_with_a_misread_sign_is_still_read_as_the_amount_not_marked_uncertain():
    result = analyse(PHONEPE_OCR_TEXT, boxes=screen_boxes("~250", 36, 34.0))
    assert result["extracted_fields"]["amounts"] == ["250"] and result["extracted_fields"]["amount_uncertain"] is None
    assert result["assessment"]["status"] == "no_warnings_found"


@pytest.mark.parametrize("boxes", [
    [box(w) for w in ("To", "NIKHIL", "SEN", "Completed", "4826", "138462057913")],  # numbers are ordinary size
    [box("250", 80, 28), *[box(w) for w in ("a", "b", "c", "d", "e")]],  # barely larger than the text
    [box("250", 80, 90)],  # too few boxes to judge what is "large"
    [box("Completed", 80, 90), *[box(w) for w in ("a", "b", "c", "d", "e")]],  # big, but not a number
])
def test_only_a_clearly_prominent_bare_number_is_treated_as_an_uncertain_amount(boxes):
    assert analyse(EDITED_50_OCR_TEXT, boxes=boxes)["extracted_fields"]["amount_uncertain"] is None


@needs_ocr
def test_real_ocr_on_a_big_number_without_a_currency_sign_is_inconclusive():
    """End to end through the real OCR: a dark screen whose big headline number has no readable currency sign."""
    image = Image.new("RGB", (720, 1440), (18, 18, 20))
    draw = ImageDraw.Draw(image)
    rows = [("To NIKHIL SEN", 40, 120), ("250", 150, 200), ("Completed", 44, 420), ("20 Sept 2026, 10:34 PM", 38, 520),
            ("UPI transaction ID", 36, 640), ("138462057913", 40, 700)]
    for text, size, y in rows:
        draw.text((60, y), text, fill=(240, 240, 240), font=ImageFont.load_default(size=size))
    result = analyze_payment_screenshot(encode(image, "PNG"), "image/png", today=date(2026, 10, 31))
    assert result["extracted_fields"]["amounts"] == []
    assert result["assessment"]["status"] == "inconclusive"
    assert result["extracted_fields"]["reference_number"] == "138462057913"