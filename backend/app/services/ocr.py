"""

Optional text recognition (OCR) with the Tesseract program.



Why Tesseract: it is a widely used open-source OCR engine and needs no Python

package; this module just runs the `tesseract` program with a fixed argument

list (never through a shell) and a time limit. If Tesseract is not installed

the status is "unavailable" and the rest of the analysis still works.



Up to three passes are run and combined: the original image, an inverted copy

(for dark-mode and light-on-colour screens) and an enlarged copy (for small text).

Each pass keeps Tesseract's word boxes and confidences. Where passes read the same

spot, the more confident reading wins, so a word is never listed twice.



OCR output is only ever used in memory for one request. It is not stored.

"""



from __future__ import annotations



import io

import logging

import math

import os

import shutil

import subprocess

import time



from PIL import Image, ImageOps



logger = logging.getLogger(__name__)



OCR_TIMEOUT_SECONDS = 25  # one Tesseract run

OCR_TOTAL_SECONDS = 50  # all passes together; later passes are skipped when time is short

MAX_OCR_SIDE = 2400  # longer sides are shrunk: OCR cost grows with pixels

MIN_OCR_WIDTH = 1000  # narrow screenshots are enlarged, which helps small text

MAX_OCR_TEXT_CHARS = 20_000



# ---- extra passes and how their results are combined

MAX_UPSCALED_PIXELS = 8_000_000  # the enlarged pass is limited by pixel count, not by the longer side

DARK_LUMA = 110  # a pixel darker than this counts as "dark"

DARK_SHARE_FOR_INVERTED_PASS = 0.10  # inverted pass runs when at least this share of pixels is dark

SAME_SPOT_OVERLAP = 0.5  # two boxes overlap this much of the smaller one = the same word

REPLACE_MARGIN = 5.0  # a re-read replaces the earlier one only when this many confidence points better

MIN_NEW_WORD_CONFIDENCE = 60.0  # a word seen in only one extra pass must be at least this confident
TOP_CROP_RATIO = 0.28  # inspect the top section of tall screenshots for receipt headers
MIN_TALL_IMAGE_RATIO = 1.35  # only apply the top-section pass to portrait screenshots



_WINDOWS_DEFAULTS = (

    r"C:\Program Files\Tesseract-OCR\tesseract.exe",

    r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",

)



UNAVAILABLE_REASON = (

    "Text recognition (OCR) is not available because Tesseract is not installed on the server, so no text was read "

    "from the screenshot."

)





def find_tesseract() -> str | None:

    """TESSERACT_CMD (a path, optional) wins; otherwise PATH, then the usual Windows folder."""

    configured = os.environ.get("TESSERACT_CMD", "").strip()

    if configured:

        return configured if os.path.isfile(configured) else None

    found = shutil.which("tesseract")

    if found:

        return found

    for path in _WINDOWS_DEFAULTS:

        if os.path.isfile(path):

            return path

    return None





def _flatten(image: Image.Image) -> Image.Image:

    """Flatten transparency on white and return an RGB image."""

    base = image

    if base.mode in ("RGBA", "LA", "PA") or (base.mode == "P" and "transparency" in base.info):

        rgba = base.convert("RGBA")

        background = Image.new("RGBA", rgba.size, (255, 255, 255, 255))

        base = Image.alpha_composite(background, rgba)

    return base.convert("RGB")





def _base_scale(width: int, height: int) -> float:

    """The enlargement or shrinking used for the first pass (unchanged from the single-pass version)."""

    if max(width, height) > MAX_OCR_SIDE:

        return MAX_OCR_SIDE / max(width, height)

    if width < MIN_OCR_WIDTH:

        return min(2.0, MIN_OCR_WIDTH / width)

    return 1.0





def _encode(rgb: Image.Image, scale: float) -> bytes:

    if scale != 1.0:

        width, height = rgb.size

        rgb = rgb.resize((max(1, round(width * scale)), max(1, round(height * scale))), Image.Resampling.LANCZOS)

    buffer = io.BytesIO()

    rgb.save(buffer, "PNG")

    return buffer.getvalue()





def _prepare(image: Image.Image) -> bytes:

    """Flatten transparency on white, resize to a sensible OCR size, return PNG bytes."""

    rgb = _flatten(image)

    return _encode(rgb, _base_scale(*rgb.size))





def _is_dark_or_coloured(rgb: Image.Image) -> bool:

    """True when enough of the image is dark, which is where light text on a dark or coloured background lives."""

    histogram = rgb.convert("L").histogram()

    return sum(histogram[:DARK_LUMA]) / max(1, sum(histogram)) >= DARK_SHARE_FOR_INVERTED_PASS





def _upscale_factor(width: int, height: int, base: float) -> float | None:

    """2x (3x for narrow images), limited by a pixel budget. None when it would not enlarge enough to matter."""

    target = 3.0 if width <= 500 else 2.0

    factor = min(target, math.sqrt(MAX_UPSCALED_PIXELS / (width * height)))

    return factor if factor >= base * 1.25 else None





def _plan(rgb: Image.Image) -> list[tuple[str, Image.Image, float]]:

    """The passes to run: (name, image, scale). The first one is always the original image."""

    width, height = rgb.size

    base = _base_scale(width, height)

    plan = [("original", rgb, base)]

    if _is_dark_or_coloured(rgb):

        plan.append(("inverted", ImageOps.invert(rgb), base))

    factor = _upscale_factor(width, height, base)

    if factor:

        plan.append(("upscaled", rgb, factor))

    return plan





def _unavailable(status: str, reason: str) -> dict:

        return {"status": status, "reason": reason, "text": "", "words": [], "boxes": [], "passes": [],

                "word_count": 0, "mean_confidence": None}





def _tesseract(exe: str, png: bytes, timeout: float, psm: int = 11) -> subprocess.CompletedProcess:

    # PSM 11 suits sparse receipts; PSM 6 suits the cropped header text block.

    return subprocess.run(

        [exe, "stdin", "stdout", "-l", "eng", "--psm", str(psm), "tsv"],

        input=png,

        capture_output=True,

        timeout=timeout,

        check=False,

    )





def _parse(
    stdout: bytes, pass_index: int, pass_name: str, scale: float, top_offset: float = 0.0
) -> list[dict]:

    """Tesseract TSV -> words with their boxes, in the coordinates of the ORIGINAL image."""

    words: list[dict] = []

    for row in stdout.decode("utf-8", errors="replace").splitlines()[1:]:

        parts = row.split("\t")

        if len(parts) < 12:

            continue

        word = parts[11].strip()

        try:

            confidence = float(parts[10])

            left, top, width, height = (float(parts[i]) / scale for i in (6, 7, 8, 9))
            top += top_offset

        except ValueError:

            continue

        if not word or confidence < 0:

            continue

        words.append({

            "text": word, "conf": confidence, "left": left, "top": top, "width": width, "height": height,

            "pass": pass_name, "line": (pass_index, parts[2], parts[3], parts[4]),

        })

    return words





def _overlap(a: dict, b: dict) -> bool:

    """True when the two boxes cover the same spot (overlap is at least half of the smaller box)."""

    width = min(a["left"] + a["width"], b["left"] + b["width"]) - max(a["left"], b["left"])

    height = min(a["top"] + a["height"], b["top"] + b["height"]) - max(a["top"], b["top"])

    if width <= 0 or height <= 0:

        return False

    smaller = min(a["width"] * a["height"], b["width"] * b["height"])

    return smaller > 0 and (width * height) / smaller >= SAME_SPOT_OVERLAP





def _merge(known: list[dict], extra: list[dict]) -> list[dict]:

    """

    Adds the words of an extra pass to the words already known, without duplicating any.

      * Same spot as known word(s): the new reading replaces them only if it is clearly more confident.

      * A spot nothing was read at: kept only if confident enough (an inverted or enlarged pass produces noise).

    """

    merged = list(known)

    for candidate in extra:

        hits = [i for i, word in enumerate(merged) if _overlap(word, candidate)]

        if hits:

            average = sum(merged[i]["conf"] for i in hits) / len(hits)

            if candidate["conf"] >= average + REPLACE_MARGIN:

                candidate = {**candidate, "line": merged[hits[0]]["line"]}  # stays in the same line of text

                merged[hits[0]] = candidate

                for i in reversed(hits[1:]):

                    del merged[i]

        elif candidate["conf"] >= MIN_NEW_WORD_CONFIDENCE:

            merged.append(candidate)

    return merged





def _lines(words: list[dict]) -> list[list[dict]]:

    """

    Lines of text. Lines from the first pass keep Tesseract's own order (as before); a line that only an

    extra pass found is placed according to its height on the page.

    """

    groups: dict[tuple, list[dict]] = {}

    for word in words:

        groups.setdefault(word["line"], []).append(word)

    top = lambda line: min(w["top"] for w in line)  # noqa: E731

    lines = [g for key, g in groups.items() if key[0] == 0]

    for line in sorted((g for key, g in groups.items() if key[0] != 0), key=top):

        at = next((i for i, other in enumerate(lines) if top(other) > top(line)), len(lines))

        lines.insert(at, line)

    return lines





def run_ocr(image: Image.Image) -> dict:

    """

    Returns {status, reason, text, words, boxes, passes, word_count, mean_confidence}, where

    words is a list of (word, confidence 0-100) pairs (as before) and boxes lists the same words with their

    position in the original image: {text, conf, left, top, width, height, pass}.

    "passes" names the passes that contributed ("original", "top_section", "inverted", "upscaled").

    """

    exe = find_tesseract()

    if exe is None:

        return _unavailable("unavailable", UNAVAILABLE_REASON)



    started = time.monotonic()

    try:

        rgb = _flatten(image)
        plan = _plan(rgb)

        name, variant, scale = plan[0]

        completed = _tesseract(exe, _encode(variant, scale), OCR_TIMEOUT_SECONDS)

    except subprocess.TimeoutExpired:

        return _unavailable("failed", "Text recognition took too long and was stopped, so no text was read.")

    except Exception:  # missing file, bad image, OS error: report, do not crash the request

        logger.exception("OCR could not be started")

        return _unavailable("failed", "Text recognition could not run, so no text was read.")



    if completed.returncode != 0:

        logger.warning("Tesseract exited with code %s", completed.returncode)

        return _unavailable("failed", "Text recognition failed, so no text was read.")



    words = _parse(completed.stdout, 0, name, scale)

    passes = [name]



    # Re-read the header of tall screenshots as a text block. This targets small
    # transaction status/date text near the top of full PhonePe history screenshots.
    width, height = rgb.size
    if height / max(1, width) >= MIN_TALL_IMAGE_RATIO:
        remaining = OCR_TOTAL_SECONDS - (time.monotonic() - started)
        if remaining >= 3:
            crop_height = max(1, round(height * TOP_CROP_RATIO))
            top_crop = rgb.crop((0, 0, width, crop_height))
            crop_scale = _base_scale(*top_crop.size)
            try:
                header_result = _tesseract(
                    exe,
                    _encode(top_crop, crop_scale),
                    min(OCR_TIMEOUT_SECONDS, remaining),
                    psm=6,
                )
                if header_result.returncode == 0:
                    header_words = _parse(
                        header_result.stdout, 1, "top_section", crop_scale, top_offset=0.0
                    )
                    words = _merge(words, header_words)
                    passes.append("top_section")
                else:
                    logger.warning(
                        "Tesseract top-section pass exited with code %s", header_result.returncode
                    )
            except Exception as error:
                logger.warning("OCR top-section pass failed: %s", type(error).__name__)
                    # Extra passes only add to the first result. If one fails or runs out of time it is skipped, not fatal.
    for index, (name, variant, scale) in enumerate(plan[1:], start=2):
        remaining = OCR_TOTAL_SECONDS - (time.monotonic() - started)

        if remaining < 3:
            logger.warning("OCR pass %s skipped: time budget used", name)
            break

        try:
            extra = _tesseract(exe, _encode(variant, scale), min(OCR_TIMEOUT_SECONDS, remaining))
        except Exception as error:
            logger.warning("OCR pass %s failed: %s", name, type(error).__name__)
            continue

        if extra.returncode != 0:
            logger.warning("OCR pass %s exited with code %s", name, extra.returncode)
            continue

        words = _merge(words, _parse(extra.stdout, index, name, scale))
        passes.append(name)

    if not words:

        return {

            "status": "no_text",

            "reason": "No readable text was found in the image.",

            "text": "",

            "words": [],

            "boxes": [],

            "passes": passes,

            "word_count": 0,

            "mean_confidence": None,

        }



    lines = _lines(words)

    ordered = [word for line in lines for word in line]

    text = "\n".join(" ".join(w["text"] for w in line) for line in lines)[:MAX_OCR_TEXT_CHARS]

    confidences = [w["conf"] for w in ordered]

    return {

        "status": "ok",

        "reason": None,

        "text": text,

        "words": [(w["text"], w["conf"]) for w in ordered],

        "boxes": [

            {"text": w["text"], "conf": w["conf"], "left": round(w["left"]), "top": round(w["top"]),

             "width": round(w["width"]), "height": round(w["height"]), "pass": w["pass"]}

            for w in ordered

        ],

        "passes": passes,

        "word_count": len(confidences),

        "mean_confidence": round(sum(confidences) / len(confidences), 1),

    }