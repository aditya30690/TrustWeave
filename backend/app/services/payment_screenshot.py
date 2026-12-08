"""
Payment screenshot analysis, version 1: OCR + clearly labelled heuristics.

Three kinds of finding are kept strictly apart:

  1. SUSPICIOUS EVIDENCE ("indicators"): something that was read clearly and that
     contradicts itself or cannot be true (a failure status next to a success
     status, a time like 25:71, a date in the future). Only these add to the score.
  2. MISSING OR UNREADABLE INFORMATION ("unreadable"): the amount, reference,
     date or status could not be read, the OCR was unsure, an app name is
     ambiguous. This is NOT suspicious by itself and never adds to the score.
  3. EVIDENCE DETECTED ("evidence"): plain facts such as the image size, missing
     metadata or JPEG quality. Not scored either: genuine screenshots are
     cropped, recompressed and stripped of metadata all the time.

The overall result is an `assessment`:
  * inconclusive        - too little could be read to check anything
  * no_warnings_found   - enough was read and the rules found nothing wrong
  * warnings_found      - at least one scored indicator
It never says a screenshot is genuine or fake. The score is a heuristic score,
not a probability.

This is not a trained model and it cannot prove a payment happened. Nothing is
stored: text and fields live in memory for one request and are returned only to
the person who uploaded the image.
"""

from __future__ import annotations

import io
import re
from datetime import date, datetime, timedelta, timezone

from PIL import Image, ImageChops

from app.services.image_analyzer import ImageError, _decode, analyze_image_bytes
from app.services.ocr import run_ocr


def _run_univfd(image: Image.Image) -> dict:
    """Run UnivFD independently; its prediction never changes payment risk scoring."""
    try:
        from app.services.univfd_image_detector import get_univfd_detector

        result = get_univfd_detector().analyse(image)
        return {
            "available": True,
            "status": "success",
            "model": result.get("model", "UnivFD"),
            "prediction": result.get("prediction"),
            "ai_score": result.get("ai_score"),
            "authentic_score": result.get("authentic_score"),
            "note": (
                "This screens for AI-generated-image patterns only. It is not a validated "
                "detector of edited payment details or forged transaction receipts."
            ),
        }
    except Exception:
        return {
            "available": False,
            "status": "unavailable",
            "model": "UnivFD",
            "prediction": None,
            "ai_score": None,
            "authentic_score": None,
            "reason": "UnivFD could not complete screening; the other payment checks still ran.",
        }


ALLOWED_FORMATS = ("JPEG", "PNG", "WEBP")  # animated GIFs are not screenshots

# ---- risk scale (also returned to the client so the number is never unexplained)
MEDIUM_FROM = 20
HIGH_FROM = 45
SCORE_MEANING = (
    "This is a heuristic score, not a measurement. It adds up the weights of the warnings the rules triggered "
    "(maximum 100). It is NOT the probability that the screenshot is fake, and a low score does not mean the "
    "screenshot is genuine. Information that could not be read is never counted."
)
RISK_SCALE = [
    {"level": "Low", "range": f"0 to {MEDIUM_FROM - 1}", "meaning": "Few or no warnings from these rules."},
    {"level": "Medium", "range": f"{MEDIUM_FROM} to {HIGH_FROM - 1}", "meaning": "Some warnings. Verify the payment before acting."},
    {"level": "High", "range": f"{HIGH_FROM} to 100", "meaning": "Several warnings together. Do not rely on this screenshot."},
]
VERIFICATION_NOTICE = (
    "A screenshot can never prove that a payment happened. Confirm the payment yourself: check the credit in your own "
    "bank or UPI app, your bank statement, or the payment provider's official transaction history or API. Do not use "
    "any link or phone number shown on the screenshot."
)
MODEL_NOTE = (
    "UnivFD is used only as a separate AI-generated-image screening model. It was not trained or validated specifically "
    "to detect edited payment screenshots, changed transaction amounts, or composited receipt details. Its result is "
    "reported separately and does not change the heuristic risk score or assessment. A detector trained and tested on "
    "edited payment screenshots is still missing."
)

# OCR confidence (0-100) a word needs before a suspicious reading may be scored.
MIN_WORD_CONFIDENCE = 80
STATUS_WORD_CONFIDENCE = 70
APP_NAME_CONFIDENCE = 85
LOW_MEAN_CONFIDENCE = 60
MIN_FIELDS_FOR_A_CLEAR_RESULT = 3  # of: amount, reference, date/time, status wording

# ---- phrases used to find stable codes in the metadata observations from image_analyzer.py
_OBS_EDITOR = "names an image editor"
_OBS_AI = "mentions an AI image tool"
_OBS_GENERATOR = "image-generation tools"

# ---- field patterns -------------------------------------------------------
_NUMBER = r"([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)"
_AMOUNT = re.compile(
    rf"(?:₹|=|\bRs\.?|\bINR)\s*{_NUMBER}\b",
    re.IGNORECASE,
)
# OCR often misreads the rupee sign; a number with two decimals right after "amount" is accepted too.
_AMOUNT_LABELLED = re.compile(r"\b(?:amount|paid|sent|transferred)\b\D{0,14}?([0-9][0-9,]*\.[0-9]{2})\b", re.IGNORECASE)
# Tesseract's English model has no rupee glyph, so it reads the sign as a stray symbol, e.g. "~250", "=250" or "%250".
# This is a last resort: it only applies at the start of a line, and only when nothing else found an amount.
_AMOUNT_MISREAD = re.compile(
    rf"^[ \t]*[~=#%\u00a5\u20ac\u00a3][ \t]*{_NUMBER}(?=\s|$)",
    re.MULTILINE,
)
_REF_LABEL = re.compile(
    r"(UPI\s*(?:Ref(?:erence)?\.?\s*(?:No\.?|Number|ID)?|Transaction\s*ID)|UTR(?:\s*(?:No\.?|Number))?|"
    r"Transaction\s*ID|Txn\s*ID|Ref(?:erence)?\.?\s*(?:No\.?|Number|ID))\s*[:\-#]?\s*([A-Za-z0-9]{6,24})",
    re.IGNORECASE,
)
_UPI_ID = re.compile(r"\b([A-Za-z0-9._-]{2,40})@([A-Za-z][A-Za-z0-9]{1,20})\b(?!\.[A-Za-z])")
_SUCCESS = re.compile(r"\b(successful(?:ly)?|success|completed|paid|payment done)\b", re.IGNORECASE)
_FAILURE = re.compile(r"\b(failed|failure|declined|unsuccessful|cancelled|canceled|reversed|rejected)\b", re.IGNORECASE)
_PENDING = re.compile(r"\b(pending|processing|in progress)\b", re.IGNORECASE)
# Lines like "Payment failed? Contact support" are help text, not the transaction's status.
_HELP_LINE = re.compile(
    r"\?|\bhelp\b|\bcontact\b|\bsupport\b|\bissue\b|\bproblem\b|\breport\b|\bif\b|\brefund\b|\bhow\b|\bpolicy\b|\bterms\b|\bfaq\b",
    re.IGNORECASE,
)
MAX_STATUS_LINE_WORDS = 8

_MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
_MONTH_NAME = r"(Jan[a-z]*|Feb[a-z]*|Mar[a-z]*|Apr[a-z]*|May|Jun[a-z]*|Jul[a-z]*|Aug[a-z]*|Sep[a-z]*|Oct[a-z]*|Nov[a-z]*|Dec[a-z]*)"
_DATE_DMY_NAME = re.compile(rf"\b(\d{{1,2}})(?:st|nd|rd|th)?[ \-/.,]+{_MONTH_NAME}[ \-/.,]+(\d{{2,4}})\b", re.IGNORECASE)
_DATE_NAME_DMY = re.compile(rf"\b{_MONTH_NAME}[ \-.]+(\d{{1,2}})(?:st|nd|rd|th)?,?\s+(\d{{4}})\b", re.IGNORECASE)
_DATE_NUMERIC = re.compile(r"\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b")
_TIME = re.compile(r"\b(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?(?!\d)")

# App names are only ever reported as MENTIONS read from the text, never as proof of which app was used.
_APP_PATTERNS = {
    "Google Pay": re.compile(r"\b(?:google\s*pay|gpay)\b", re.IGNORECASE),
    "PhonePe": re.compile(r"\bphone\s*pe\b", re.IGNORECASE),
    "Paytm": re.compile(r"\bpaytm\b", re.IGNORECASE),
    "BHIM": re.compile(r"\bbhim\b", re.IGNORECASE),
    "Amazon Pay": re.compile(r"\bamazon\s*pay\b", re.IGNORECASE),
    "MobiKwik": re.compile(r"\bmobikwik\b", re.IGNORECASE),
    "Freecharge": re.compile(r"\bfreecharge\b", re.IGNORECASE),
    "CRED": re.compile(r"\bCRED\b"),  # upper case only, so ordinary words are not mistaken for it
}
_APP_TOKENS = {
    "Google Pay": ("google", "gpay"), "PhonePe": ("phonepe", "phone"), "Paytm": ("paytm",), "BHIM": ("bhim",),
    "Amazon Pay": ("amazon",), "MobiKwik": ("mobikwik",), "Freecharge": ("freecharge",), "CRED": ("cred",),
}
_VIA_BEFORE = re.compile(r"(?:\bvia|\busing|\bwith|\bthrough|\bby)\s*$", re.IGNORECASE)
# BHIM/UPI branding appears on screens of many different apps, so it cannot identify one.
_GENERIC_BRANDING = {"BHIM"}


def _run_detectra(image: Image.Image) -> dict:
    """Run Detectra independently; does not affect payment risk scoring."""
    try:
        from app.services.ai_image_detector import get_detector

        result = get_detector().analyse(image)
        return {
            "status": "success",
            "prediction": result.get("prediction"),
            "ai_score": result.get("ai_score"),
            "authentic_score": result.get("authentic_score"),
            "model": result.get("model", "Detectra-OpenFake"),
            "reason": result.get("reason"),
        }
    except Exception:
        return {
            "status": "unavailable",
            "prediction": "UNAVAILABLE",
            "ai_score": None,
            "authentic_score": None,
            "model": "Detectra-OpenFake",
            "reason": "Detectra could not complete screening.",
        }


def _run_smaug(image: Image.Image) -> dict:
    """Run Smaug independently; does not affect payment risk scoring."""
    try:
        from app.services.smaug_image_detector import get_smaug_detector

        result = get_smaug_detector().analyse(image)
        return {
            **result,
            "status": "success",
            "available": True,
            "model": result.get("model", "Smaug"),
        }
    except Exception:
        return {
            "status": "unavailable",
            "available": False,
            "prediction": "UNAVAILABLE",
            "ai_score": None,
            "authentic_score": None,
            "model": "Smaug",
            "reason": "Smaug could not complete screening.",
        }



def _year(raw: str) -> int:
    value = int(raw)
    return 2000 + value if value < 100 else value


def _make_date(day: int, month: int, year: int) -> date | None:
    try:
        return date(year, month, day)
    except ValueError:
        return None


def _find_dates(text: str) -> list[date]:
    found: list[date] = []
    for day, month, year in _DATE_DMY_NAME.findall(text):
        parsed = _make_date(int(day), _MONTHS[month[:3].lower()], _year(year))
        if parsed:
            found.append(parsed)
    for month, day, year in _DATE_NAME_DMY.findall(text):
        parsed = _make_date(int(day), _MONTHS[month[:3].lower()], _year(year))
        if parsed:
            found.append(parsed)
    for first, second, year in _DATE_NUMERIC.findall(text):
        parsed = _make_date(int(first), int(second), _year(year))  # Indian order: day/month/year
        if parsed:
            found.append(parsed)
    return sorted(set(found))


def _find_times(text: str) -> tuple[list[str], list[str]]:
    """Returns (times that look valid, times that cannot exist on a clock)."""
    valid: list[str] = []
    impossible: list[str] = []
    for hour, minute, _second, meridiem in _TIME.findall(text):
        h, m = int(hour), int(minute)
        shown = f"{hour}:{minute}{(' ' + meridiem.upper().replace('.', '')) if meridiem else ''}"
        ok = m <= 59 and (1 <= h <= 12 if meridiem else h <= 23)
        (valid if ok else impossible).append(shown)
    return valid, impossible


def _mask_upi_id(local: str, handle: str) -> str:
    return f"{local[:2]}***@{handle}"


# ---- OCR confidence helpers -------------------------------------------------


def _confidence(words: list, fragment: str) -> float | None:
    """Lowest OCR confidence among the words containing `fragment`, or None if no word does."""
    values = [conf for text, conf in words if fragment.lower() in text.lower()]
    return min(values) if values else None


def _reliable(words: list, fragment: str, minimum: float = MIN_WORD_CONFIDENCE) -> bool:
    confidence = _confidence(words, fragment)
    return confidence is not None and confidence >= minimum


# ---- field extraction ---------------------------------------------------------


def _status_words(text: str) -> tuple[set[str], set[str], set[str]]:
    """
    (success words, failure words, failure words found only in help text), judged line by line.
    A status line is short and is not a question or a help sentence.
    """
    success: set[str] = set()
    failure: set[str] = set()
    help_failure: set[str] = set()
    for line in text.splitlines():
        found_success = {w.lower() for w in _SUCCESS.findall(line)}
        found_failure = {w.lower() for w in _FAILURE.findall(line)}
        if not (found_success or found_failure):
            continue
        if len(line.split()) <= MAX_STATUS_LINE_WORDS and not _HELP_LINE.search(line):
            success |= found_success
            failure |= found_failure
        else:
            help_failure |= found_failure
    return success, failure, help_failure - failure


def _app_mentions(text: str, words: list) -> list[dict]:
    """
    Payment-app names seen in the text. Each is "likely" only when nothing makes it doubtful; otherwise
    "ambiguous". Nothing here is ever reported as certain.
    """
    found = {name: list(pattern.finditer(text)) for name, pattern in _APP_PATTERNS.items()}
    found = {name: matches for name, matches in found.items() if matches}
    mentions = []
    for name, matches in found.items():
        reasons = []
        if len(found) > 1:
            reasons.append("several app names appear")
        if name in _GENERIC_BRANDING:
            reasons.append("this branding appears on screens of many different apps")
        if all(_VIA_BEFORE.search(text[max(0, m.start() - 16): m.start()]) for m in matches):
            reasons.append("it is only named as a way of paying (for example 'via ...')")
        confidences = [_confidence(words, token) for token in _APP_TOKENS[name]]
        confidences = [c for c in confidences if c is not None]
        if not confidences or min(confidences) < APP_NAME_CONFIDENCE:
            reasons.append("the name was read with low OCR confidence")
        mentions.append({
            "name": name,
            "certainty": "ambiguous" if reasons else "likely",
            "reason": "; ".join(reasons) if reasons else "the name was read clearly",
        })
    return mentions


# ---- an amount whose currency sign may have been misread ----------------------
# Tesseract's English model has no rupee glyph. The sign can come back as a digit ("₹50" read as "250"), so a big number
# read WITHOUT a currency sign could have an extra leading digit. We cannot know, so it is never accepted as the amount.
_BARE_NUMBER = re.compile(r"^[0-9][0-9,]*(?:\.[0-9]{1,2})?$")
_SIGN_LOOKALIKE_DIGITS = "27"  # digits the rupee sign has been read as
PROMINENT_HEIGHT_RATIO = 1.8  # the amount is drawn much larger than the ordinary text around it


def _uncertain_amount(boxes: list | None) -> dict | None:
    """
    Looks at the OCR word boxes for a prominent number that has no currency sign. Returns what was read and the values
    it could be, or None. This never decides an amount; the caller keeps the amount as "not read".
    """
    sized = [b for b in boxes or [] if b.get("height", 0) > 0 and b.get("conf", 0) >= 30]
    if len(sized) < 5:
        return None
    heights = sorted(b["height"] for b in sized)
    median = heights[len(heights) // 2]
    big = [b for b in sized if _BARE_NUMBER.match(b["text"]) and b["height"] >= PROMINENT_HEIGHT_RATIO * median]
    if not big:
        return None
    biggest = max(big, key=lambda b: b["height"])
    as_read = biggest["text"]
    possible = [as_read]
    rest = as_read[1:].lstrip(",") if as_read[0] in _SIGN_LOOKALIKE_DIGITS else ""
    if rest and _BARE_NUMBER.match(rest) and rest[0] != "0":
        possible.append(rest)
    return {"as_read": as_read, "possible_values": possible, "ocr_confidence": round(biggest["conf"])}


def extract_fields(text: str, words: list | None = None, boxes: list | None = None) -> dict:
    """
    Reads transaction details from OCR text. OCR makes mistakes, so every value is "as read" and may be wrong.
    UPI IDs are masked; phone numbers and names are deliberately not extracted.
    """
    words = words or []
    amounts = {m.replace(",", "") for m in _AMOUNT.findall(text)}
    if not amounts:
        amounts = {m.replace(",", "") for m in _AMOUNT_LABELLED.findall(text)}
    if not amounts and re.search(
        r"\b(payment|paid|received|sent|transaction|credited|successful)\b",
        text,
        re.IGNORECASE,
    ):
         amounts = {
        m.replace(",", "")
        for m in _AMOUNT_MISREAD.findall(text)
    }
    amount_uncertain = None if amounts else _uncertain_amount(boxes)
    ref_match = _REF_LABEL.search(text)
    upi_ids: list[str] = []
    for local, handle in _UPI_ID.findall(text):
        masked = _mask_upi_id(local, handle)
        if masked not in upi_ids:
            upi_ids.append(masked)
    valid_times, impossible_times = _find_times(text)
    success, failure, help_failure = _status_words(text)

    return {
        "amounts": sorted(amounts, key=float)[:5],
        "amount_uncertain": amount_uncertain,
        "reference_label": ref_match.group(1).strip() if ref_match else None,
        "reference_number": ref_match.group(2) if ref_match else None,
        "dates": [d.isoformat() for d in _find_dates(text)][:5],
        "times": valid_times[:5],
        "impossible_times": impossible_times[:5],
        "upi_ids_masked": upi_ids[:4],
        "success_words": sorted(success),
        "failure_words": sorted(failure),
        "failure_words_in_help_text": sorted(help_failure),
        "pending_words": sorted({w.lower() for w in _PENDING.findall(text)}),
        "payment_app_mentions": _app_mentions(text, words),
    }


# ---- findings --------------------------------------------------------------


def _indicator(code: str, title: str, detail: str, weight: int) -> dict:
    strength = "strong" if weight >= 20 else "moderate" if weight >= 10 else "weak"
    return {"code": code, "title": title, "detail": detail, "weight": weight, "strength": strength}


def _note(code: str, title: str, detail: str) -> dict:
    """An item that is reported but never scored (used for evidence and for unreadable information)."""
    return {"code": code, "title": title, "detail": detail}


def _transaction_findings(fields: dict, words: list, today: date) -> tuple[list[dict], list[dict]]:
    """Returns (scored indicators, unscored notes). Only clearly read contradictions are scored."""
    indicators: list[dict] = []
    notes: list[dict] = []

    success, failure = fields["success_words"], fields["failure_words"]
    if success and failure:
        detail = (f"Success wording ({', '.join(success)}) and failure wording ({', '.join(failure)}) both appear as "
                  "status lines.")
        print("STATUS WORDS:", success, failure, "OCR WORDS:", words)
        if all(_reliable(words, w, STATUS_WORD_CONFIDENCE) for w in [*success, *failure]):
            indicators.append(_indicator(
                "contradictory_status", "The screenshot says both success and failure", detail, 20))
        else:
            notes.append(_note(
                "uncertain_status", "Possible contradiction, but the words were read with low confidence",
                detail + " The OCR was unsure of some of these words, so this was not scored. Check the screenshot by eye."))

    if fields["impossible_times"]:
        detail = f"Read as: {', '.join(fields['impossible_times'])}."
        if all(_reliable(words, t.split()[0]) for t in fields["impossible_times"]):
            indicators.append(_indicator(
                "impossible_time", "A time on the screenshot cannot exist",
                detail + " This can still be an OCR mistake, so compare with the image.", 15))
        else:
            notes.append(_note(
                "uncertain_time", "A time looks impossible, but it was read with low confidence",
                detail + " Not scored: the OCR was unsure of these digits."))

    future = [d for d in fields["dates"] if date.fromisoformat(d) > today + timedelta(days=1)]
    if future:
        detail = f"Read as: {', '.join(future)}. A completed payment cannot be dated in the future."
        if all(_reliable(words, str(date.fromisoformat(d).year)) for d in future):
            indicators.append(_indicator(
                "future_date", "A date on the screenshot is in the future",
                detail + " This can still be an OCR misreading of a digit.", 25))
        else:
            notes.append(_note(
                "uncertain_date", "A date looks like it is in the future, but it was read with low confidence",
                detail + " Not scored: the OCR was unsure of the year."))

    reference = fields["reference_number"]
    label = fields["reference_label"] or ""
    if reference and "upi" in label.lower() and reference.isdigit() and len(reference) != 12:
        detail = (f"The number read after '{label}' has {len(reference)} digits; UPI reference numbers normally have 12.")
        if _reliable(words, reference):
            indicators.append(_indicator(
                "reference_length", "The UPI reference number does not have 12 digits",
                detail + " OCR can drop or add a digit, so compare with the image by eye.", 8))
        else:
            notes.append(_note(
                "uncertain_reference", "The reference number may have been misread",
                detail + " Not scored: the OCR was unsure of these digits."))

    if fields["failure_words_in_help_text"]:
        notes.append(_note(
            "failure_wording_in_help_text", "Failure wording appears only in help-style text",
            f"The words ({', '.join(fields['failure_words_in_help_text'])}) appear in a long or question-style line "
            "such as 'Payment failed? Contact support'. That is normal on genuine screens and is not scored."))
    return indicators, notes


def _unreadable_notes(ocr_result: dict, fields: dict | None, looks_like_payment: bool) -> list[dict]:
    """Information that is missing or unclear. None of this is evidence of manipulation."""
    if ocr_result["status"] != "ok":
        return [_note("ocr_not_read", "The text could not be read", f"{ocr_result['reason']} This is not suspicious by itself.")]
    notes: list[dict] = []
    if (ocr_result["mean_confidence"] or 0) < LOW_MEAN_CONFIDENCE:
        notes.append(_note(
            "ocr_low_confidence", "The text was hard to read",
            f"The OCR's average confidence was {ocr_result['mean_confidence']}%, so values may be wrong."))
    if not looks_like_payment:
        notes.append(_note(
            "no_payment_text", "No payment-related text was recognised",
            "This may not be a payment screenshot, or the text may be too small or unclear to read."))
        return notes

    missing_text = "OCR often misses small text and currency symbols. This is not suspicious by itself and is not scored."
    if not fields["amounts"]:
        guess = fields.get("amount_uncertain")
        if guess:
            notes.append(_note(
                "amount_ambiguous", "The amount could not be read reliably",
                f"A large number ({guess['as_read']}) was read where the amount is usually shown, but its currency sign "
                f"could not be confirmed, so it might be {' or '.join(guess['possible_values'])}. No amount was accepted."))
        else:
            notes.append(_note("amount_not_read", "No amount could be read", missing_text))
    if not fields["reference_number"]:
        notes.append(_note("reference_not_read", "No reference number could be read", missing_text))
    if not (fields["dates"] or fields["times"]):
        notes.append(_note("date_not_read", "No date or time could be read", missing_text))
    if not (fields["success_words"] or fields["failure_words"]):
        notes.append(_note("status_not_read", "No payment status wording could be read", missing_text))

    ambiguous = [m for m in fields["payment_app_mentions"] if m["certainty"] == "ambiguous"]
    if ambiguous:
        notes.append(_note(
            "app_name_ambiguous", "The payment app could not be identified reliably",
            "; ".join(f"{m['name']}: {m['reason']}" for m in ambiguous) +
            ". App names are shown only as mentions in the text, never as proof of which app was used."))
    return notes


def _metadata_findings(base: dict) -> tuple[list[dict], list[dict]]:
    meta = base["metadata"]
    evidence: list[dict] = []
    indicators: list[dict] = []
    observations = " ".join(base["observations"])

    if meta["status"] == "found":
        names = [n for n, on in (("EXIF", meta["exif_present"]), ("ICC colour profile", meta["icc_profile_present"]),
                                  ("XMP", meta["xmp_present"]), ("text fields", bool(meta["png_text_keys"]))) if on]
        evidence.append(_note("metadata_found", "Embedded metadata is present", ", ".join(names) or "present"))
    else:
        evidence.append(_note(
            "metadata_none",
            "No embedded metadata found (not scored)",
            "Screenshots, messaging apps and social networks remove metadata from genuine images, so this adds "
            "nothing to the risk score.",
        ))
    if meta["c2pa_marker_present"]:
        evidence.append(_note("c2pa_marker", "Content Credentials marker detected", "Only the marker was found; its signature was not verified."))
    if _OBS_EDITOR in observations:
        software = meta["exif_fields"].get("Software", "an image editor")
        indicators.append(_indicator(
            "editing_software", "Image-editing software is named in the metadata",
            f"Software field: {software}. Photos and screenshots are often edited for harmless reasons, and this field "
            "can be added or removed.", 10))
    if _OBS_AI in observations or _OBS_GENERATOR in observations:
        indicators.append(_indicator(
            "ai_tool_trace", "Metadata mentions an AI image tool or generator settings",
            "Some AI tools write this, but it can be added to or removed from any image. Contents are not shown.", 15))
    return evidence, indicators


def _dimension_evidence(width: int, height: int) -> list[dict]:
    """Size and shape are reported as facts only. Cropped and resized images are everywhere, so nothing is scored."""
    facts = [_note("dimensions", "Image size", f"{width} x {height} pixels")]
    long_side, short_side = max(width, height), min(width, height)
    if width < height and 1.6 <= long_side / short_side <= 2.5 and short_side >= 400:
        facts.append(_note("shape_typical", "Shape is typical of a phone screenshot", "Portrait, about 9:16 to 9:20."))
    else:
        facts.append(_note(
            "shape_unusual", "Shape or size is not typical of a phone screenshot (not scored)",
            "Cropped, resized, landscape, tablet, desktop or very small images look like this. Many genuine screenshots do."))
    return facts


# ---- JPEG compression facts ----------------------------------------------

ELA_QUALITY = 90
ELA_MAX_PIXELS = 12_000_000

# Mean of the standard JPEG luminance quantization table (quality 50), used to estimate the saved quality.
_STD_LUMINANCE_MEAN = 57.6


def estimate_jpeg_quality(image: Image.Image) -> int | None:
    """Rough estimate of the JPEG quality setting from the first quantization table, or None."""
    tables = getattr(image, "quantization", None)
    if not tables or 0 not in tables:
        return None
    mean = sum(tables[0]) / len(tables[0])
    ratio = mean / _STD_LUMINANCE_MEAN
    quality = 50 / ratio if ratio >= 1 else 100 - 50 * ratio
    return max(1, min(100, round(quality)))


def error_level_check(image: Image.Image, fmt: str) -> dict:
    """
    Error Level Analysis (a classic heuristic, not a trained model): the JPEG is saved again at quality 90 and
    compared with itself. INFORMATION ONLY: on our synthetic test images it did not separate edited from unedited
    files, so it never changes the score. Returns {status, note}. Only meaningful for JPEG.
    """
    if fmt != "JPEG":
        return {"status": "not_applicable", "note": f"The re-compression test only works on JPEG files; this is {fmt}."}
    if image.size[0] * image.size[1] > ELA_MAX_PIXELS:
        return {"status": "skipped", "note": "The image is too large for the re-compression test."}

    rgb = image.convert("RGB")
    buffer = io.BytesIO()
    rgb.save(buffer, "JPEG", quality=ELA_QUALITY)
    buffer.seek(0)
    resaved = Image.open(buffer).convert("RGB")
    difference = ImageChops.difference(rgb, resaved).convert("L")

    cols = max(1, min(32, difference.width // 16))
    rows = max(1, min(32, difference.height // 16))
    blocks = sorted(difference.resize((cols, rows), Image.Resampling.BOX).tobytes())
    return {
        "status": "ran",
        "note": f"Information only, not scored. Typical re-save change {blocks[len(blocks) // 2]}, largest {blocks[-1]} (scale 0 to 255).",
    }


# ---- main entry --------------------------------------------------------------


def _level(score: int) -> str:
    return "High" if score >= HIGH_FROM else "Medium" if score >= MEDIUM_FROM else "Low"


def _assessment(
    indicators: list[dict],
    ocr_ok: bool,
    looks_like_payment: bool,
    fields_read: int,
    amount_read: bool = True,
    amount_uncertain: dict | None = None,
) -> dict:
    """The overall status. It never says a screenshot is genuine or fake."""

    if indicators:
        return {
            "status": "warnings_found",
            "label": "Warnings found",
            "explanation": (
                "The rules found something that contradicts itself or cannot be true. "
                "That is a reason to verify the payment, not proof of fraud."
            ),
        }

    if not ocr_ok:
        reason = "The text could not be read, so only image-level checks ran."
    elif not looks_like_payment:
        reason = "No payment-related text was recognised, so there was nothing to check."
    elif fields_read < MIN_FIELDS_FOR_A_CLEAR_RESULT:
        reason = (
            f"Only {fields_read} of the 4 usual details (amount, reference, date or time, "
            "status wording) could be read, which is too little to check for contradictions."
        )
    elif not amount_read:
        reason = "The amount could not be read reliably"
        if amount_uncertain and amount_uncertain.get("possible_values"):
            reason += f" (it might be {' or '.join(amount_uncertain['possible_values'])})"
        reason += ", so the payment cannot be checked. Compare the amount manually against the image."
    else:
        explanation = (
            "Enough transaction details were read and these rules found nothing inconsistent. "
            "This is not confirmation that the screenshot is genuine or that a payment happened."
        )

        return {
            "status": "no_warnings_found",
            "label": "No warnings found",
            "explanation": explanation,
        }

    return {
        "status": "inconclusive",
        "label": "Inconclusive",
        "explanation": (
            reason + " Missing information is not evidence of manipulation. "
            "Verify the payment directly."
        ),
    }
def analyze_payment_screenshot(data: bytes, declared_mime: str | None = None, *, ocr=run_ocr, today: date | None = None) -> dict:
    """Raises ImageError for files that cannot be analysed. Everything else is reported in the result."""
    base = analyze_image_bytes(data, declared_mime)  # decoding, size limits, metadata
    if base["format"] not in ALLOWED_FORMATS:
        raise ImageError("Payment screenshots must be JPEG, PNG or WebP images.", 415, "unsupported_format")
    image = _decode(data, declared_mime)
    today = today or datetime.now(timezone.utc).date()

    # Independent AI-image screening. Informational only.
    detectra_result = _run_detectra(image)
    smaug_result = _run_smaug(image)
    univfd_result = _run_univfd(image)

    evidence: list[dict] = []
    indicators: list[dict] = []
    checks: list[dict] = []

    meta_evidence, meta_indicators = _metadata_findings(base)
    evidence += meta_evidence
    indicators += meta_indicators
    checks.append({"name": "Metadata inspection", "status": "ran", "note": base["metadata"]["status"].replace("_", " ")})

    evidence += _dimension_evidence(base["width"], base["height"])
    checks.append({"name": "Image size and shape", "status": "ran", "note": f"{base['width']} x {base['height']} px (facts only, not scored)"})
    checks.append({
        "name": "Detectra-OpenFake AI-image screening",
        "status": detectra_result["status"],
        "note": detectra_result.get("reason") or "Screening completed.",
    })

    checks.append({
        "name": "Smaug AI-image screening",
        "status": smaug_result["status"],
        "note": smaug_result.get("reason") or "Screening completed.",
    })
    checks.append({
        "name": "UnivFD AI-image screening",
        "status": univfd_result["status"],
        "note": univfd_result.get("note") or univfd_result.get("reason") or "Screening completed.",
    })

    if base["format"] == "JPEG":
        quality = estimate_jpeg_quality(image)
        if quality is not None:
            evidence.append(_note(
                "jpeg_quality", "JPEG compression (not scored)",
                f"Saved at an estimated quality of about {quality} out of 100 (lower means stronger compression). "
                "Screenshots shared through chat apps are often re-compressed."))
    ela = error_level_check(image, base["format"])
    checks.append({"name": "JPEG re-compression test (information only)", "status": ela["status"], "note": ela["note"]})

    ocr_result = ocr(image)
    words = ocr_result.get("words") or []
    fields = None
    looks_like_payment = False
    unreadable: list[dict] = []
    if ocr_result["status"] == "ok":
        fields = extract_fields(ocr_result["text"], words, ocr_result.get("boxes"))
        checks.append({"name": "Text recognition (OCR)", "status": "ran",
                       "note": f"{ocr_result['word_count']} words read, average confidence {ocr_result['mean_confidence']}%"})
        looks_like_payment = bool(fields["amounts"] or fields["reference_number"] or fields["success_words"]
                                  or fields["failure_words"] or fields["failure_words_in_help_text"])
        if looks_like_payment:
            found, notes = _transaction_findings(fields, words, today)
            indicators += found
            unreadable += notes
            checks.append({"name": "Transaction consistency", "status": "ran", "note": "Rule checks on the text that was read"})
        else:
            checks.append({"name": "Transaction consistency", "status": "skipped",
                           "note": "No payment-related text was recognised, so these checks did not run."})
    else:
        checks.append({"name": "Text recognition (OCR)", "status": ocr_result["status"], "note": ocr_result["reason"]})
        checks.append({"name": "Transaction consistency", "status": "skipped", "note": "Needs OCR text."})
    unreadable += _unreadable_notes(ocr_result, fields, looks_like_payment)

    score = min(100, sum(item["weight"] for item in indicators))
    indicators.sort(key=lambda item: -item["weight"])

    fields_read = 0
    if fields:
        fields_read = sum(bool(x) for x in (
            fields["amounts"], fields["reference_number"], fields["dates"] or fields["times"],
            fields["success_words"] or fields["failure_words"]))
    assessment = _assessment(indicators, ocr_result["status"] == "ok", looks_like_payment, fields_read,
                             bool(fields and fields["amounts"]), fields["amount_uncertain"] if fields else None)

    limitations = [
        "This is not proof either way. A screenshot cannot show that money moved, and these checks cannot show that a screenshot is genuine or fake.",
        "Missing or unreadable information is reported separately and is never counted as evidence of manipulation.",
        MODEL_NOTE,
        "Missing metadata, unusual image shape and compression are not scored: genuine screenshots are cropped, recompressed and stripped of metadata routinely. Metadata that is present can be forged.",
        "OCR can misread digits, symbols and app names. Extracted values are 'as read' and must be compared with the image by eye. App names are mentions, not proof of which app was used.",
        "A careful edit, or a fake created from scratch with the real app's look, can pass all of these checks.",
    ]
    if ela["status"] == "ran":
        limitations.append("The JPEG re-compression test is shown for information only. It could not be validated, so it does not change the score.")
    else:
        limitations.append(ela["note"])
    if base["width"] < 400 or base["height"] < 400:
        limitations.append("The image is small, which limits both OCR and the re-compression test.")

    if assessment["status"] == "inconclusive" or ocr_result["status"] != "ok":
        confidence = {"level": "limited", "explanation": "Little or no transaction text could be read, so most checks could not run. Treat the result as incomplete."}
    else:
        confidence = {"level": "moderate", "explanation": "Text was read and some transaction details were found, so the consistency rules had something to check. It is still never certain."}

    return {
        "sha256": base["sha256"],
        "format": base["format"],
        "width": base["width"],
        "height": base["height"],
        "file_size_bytes": base["file_size_bytes"],
        "assessment": assessment,
        "risk": {"kind": "heuristic", "level": _level(score), "score": score, "meaning": SCORE_MEANING, "scale": RISK_SCALE},
        "confidence": confidence,
        "indicators": indicators,
        "unreadable": unreadable,
        "evidence": evidence,
        "extracted_fields": fields,
        "ocr": {k: ocr_result[k] for k in ("status", "reason", "word_count", "mean_confidence")},
        "checks": checks,
        "limitations": limitations,
        "verification_notice": VERIFICATION_NOTICE,
        "detectra": detectra_result,
        "smaug": smaug_result,
        "univfd": univfd_result,
        "ml_model": univfd_result,
    }