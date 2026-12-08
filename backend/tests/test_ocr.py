"""OCR passes (original / inverted / enlarged) and how their results are combined. All images are synthetic."""
import subprocess

import pytest
from PIL import Image, ImageDraw, ImageFont

from app.services import ocr
from app.services.ocr import find_tesseract, run_ocr
from app.services.payment_screenshot import extract_fields

needs_ocr = pytest.mark.skipif(find_tesseract() is None, reason="Tesseract is not installed")

LINES = ["Payment Successful", "Rs. 1,500.00", "UPI Ref No: 412345678901", "27 Oct 2020, 10:42 AM"]
WHITE, DARK = (255, 255, 255), (20, 20, 20)


def screenshot(background, text_colour, banner=None, size=(720, 1440)):
    """Plain synthetic receipt. `banner` is an optional coloured band behind all the text lines (like many payment apps)."""
    image = Image.new("RGB", size, background)
    draw = ImageDraw.Draw(image)
    if banner:
        draw.rectangle((0, 0, size[0], 540), fill=banner)
    big, small = ImageFont.load_default(size=48), ImageFont.load_default(size=34)
    y = 120
    for index, line in enumerate(LINES):
        draw.text((60, y), line, fill=text_colour, font=big if index < 2 else small)
        y += 100
    return image


def word(text, conf, left, top, width=100, height=30, line=(0, "1", "1", "1"), source="original"):
    return {"text": text, "conf": conf, "left": left, "top": top, "width": width, "height": height,
            "pass": source, "line": line}


def tsv(*rows):
    """Tesseract-style TSV bytes. rows: (text, conf, left, top, width, height, block, par, line)"""
    head = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext"
    body = [f"5\t1\t{b}\t{p}\t{ln}\t1\t{left}\t{top}\t{w}\t{h}\t{conf}\t{text}" for text, conf, left, top, w, h, b, p, ln in rows]
    return ("\n".join([head, *body])).encode()


def completed(stdout, code=0):
    return subprocess.CompletedProcess([], code, stdout, b"")


# ------------------------------------------------------------------ choosing the passes (no Tesseract needed)


def test_a_light_screenshot_gets_the_original_and_the_enlarged_pass_only():
    names = [p[0] for p in ocr._plan(screenshot((250, 250, 250), DARK))]
    assert names == ["original", "upscaled"]


@pytest.mark.parametrize("background", [(18, 18, 20), (0, 130, 60)])
def test_dark_mode_and_coloured_screens_also_get_an_inverted_pass(background):
    names = [p[0] for p in ocr._plan(screenshot(background, WHITE))]
    assert names == ["original", "inverted", "upscaled"]


def test_the_inverted_pass_really_is_inverted():
    plan = dict((name, image) for name, image, _ in ocr._plan(Image.new("RGB", (800, 800), (10, 10, 10))))
    assert plan["inverted"].getpixel((5, 5)) == (245, 245, 245)


def test_enlargement_is_limited_by_a_pixel_budget():
    narrow = ocr._plan(Image.new("RGB", (400, 800), WHITE))[-1]
    assert narrow[0] == "upscaled" and narrow[2] == 3.0  # narrow images are enlarged 3x
    huge = ocr._upscale_factor(3000, 4000, ocr._base_scale(3000, 4000))
    assert huge is None or 3000 * 4000 * huge ** 2 <= ocr.MAX_UPSCALED_PIXELS * 1.01
    assert ocr._upscale_factor(1080, 2400, ocr._base_scale(1080, 2400)) < 2.0


# ------------------------------------------------------------------ combining results (no Tesseract needed)


def test_a_more_confident_reread_replaces_the_word_instead_of_duplicating_it():
    merged = ocr._merge([word("~250", 34, 100, 100, 120, 40)], [word("=250", 60, 102, 101, 118, 38, source="upscaled")])
    assert [(w["text"], w["conf"]) for w in merged] == [("=250", 60)]


def test_a_less_confident_or_barely_better_reread_is_ignored():
    known = [word("Successful", 90, 100, 100, 200, 40)]
    assert ocr._merge(known, [word("Succesful", 70, 100, 100, 200, 40)]) == known
    assert ocr._merge(known, [word("Successfuk", 93, 100, 100, 200, 40)]) == known  # not better by the margin


def test_a_word_found_only_in_an_extra_pass_is_added_when_confident_and_dropped_when_not():
    known = [word("Paid", 95, 100, 100)]
    added = ocr._merge(known, [word("HDFC", 88, 400, 300, source="inverted")])
    assert [w["text"] for w in added] == ["Paid", "HDFC"]
    noise = ocr._merge(known, [word("li", 30, 400, 300, source="inverted")])
    assert [w["text"] for w in noise] == ["Paid"]


def test_one_better_word_replaces_two_fragments_covering_the_same_spot():
    fragments = [word("15:", 40, 100, 100, 50, 30), word("45", 45, 152, 100, 50, 30)]
    merged = ocr._merge(fragments, [word("15:45", 92, 100, 100, 102, 30, source="upscaled")])
    assert [w["text"] for w in merged] == ["15:45"]


def test_repeating_the_same_pass_twice_adds_nothing():
    known = [word("Amount", 95, 50, 50), word("1500", 93, 200, 50)]
    again = [dict(w) for w in known]
    assert [w["text"] for w in ocr._merge(known, again)] == ["Amount", "1500"]


def test_lines_keep_the_first_pass_order_and_new_lines_go_where_they_belong_on_the_page():
    first = [word("Top", 95, 10, 10, line=(0, "1", "1", "1")), word("Bottom", 95, 10, 500, line=(0, "2", "1", "1"))]
    extra = [word("Middle", 90, 10, 200, line=(1, "1", "1", "1"), source="inverted")]
    assert [[w["text"] for w in line] for line in ocr._lines(first + extra)] == [["Top"], ["Middle"], ["Bottom"]]


# ------------------------------------------------------------------ run_ocr with a fake Tesseract


def fake_run(*results):
    calls = []

    def run(command, **kwargs):
        calls.append(kwargs)
        result = results[min(len(calls), len(results)) - 1]
        if isinstance(result, Exception):
            raise result
        return result

    run.calls = calls
    return run


@pytest.fixture
def fake_tesseract(monkeypatch):
    monkeypatch.setattr("app.services.ocr.find_tesseract", lambda: "/fake/tesseract")


def test_result_keeps_the_old_shape_and_adds_boxes_in_original_image_coordinates(monkeypatch, fake_tesseract):
    dark = Image.new("RGB", (800, 1600), (10, 10, 10))  # base scale 1.25 .. enlarged pass 2x
    first = completed(tsv(("Paid", 95, 100, 200, 80, 40, 1, 1, 1)))
    header = completed(tsv())  # top-section pass of a tall screenshot; reads nothing new here
    second = completed(tsv(("Rs.", 92, 600, 400, 160, 80, 1, 1, 1)))  # inverted pass, same scale as the first
    third = completed(tsv(("Done", 90, 200, 1000, 200, 100, 1, 1, 1)))  # enlarged 2x: boxes must be halved
    monkeypatch.setattr("app.services.ocr.subprocess.run", fake_run(first, header, second, third))
    result = run_ocr(dark)

    for key in ("status", "reason", "text", "words", "word_count", "mean_confidence"):
        assert key in result
    assert result["status"] == "ok" and result["passes"] == ["original", "top_section", "inverted", "upscaled"]
    assert all(isinstance(pair, tuple) and len(pair) == 2 for pair in result["words"])
    boxes = {b["text"]: b for b in result["boxes"]}
    assert boxes["Paid"]["left"] == 80 and boxes["Paid"]["width"] == 64  # first pass was enlarged 1.25x
    assert boxes["Done"]["left"] == 100 and boxes["Done"]["top"] == 500  # 2x pass: halved
    assert result["word_count"] == 3 and result["text"].count("\n") == 2


def test_a_failing_extra_pass_does_not_lose_the_first_pass(monkeypatch, fake_tesseract):
    dark = Image.new("RGB", (800, 1600), (10, 10, 10))
    good = completed(tsv(("Paid", 95, 100, 200, 80, 40, 1, 1, 1)))
    # top-section pass times out, inverted and upscaled passes fail
    run = fake_run(good, subprocess.TimeoutExpired("tesseract", 1), completed(b"", 1), completed(b"", 1))
    monkeypatch.setattr("app.services.ocr.subprocess.run", run)
    result = run_ocr(dark)
    assert result["status"] == "ok" and result["text"] == "Paid" and result["passes"] == ["original"]
    assert len(run.calls) == 4


def test_a_failing_first_pass_is_still_reported_as_failed(monkeypatch, fake_tesseract):
    monkeypatch.setattr("app.services.ocr.subprocess.run", fake_run(completed(b"boom", 1)))
    result = run_ocr(Image.new("RGB", (800, 800), WHITE))
    assert result["status"] == "failed" and "boom" not in str(result) and result["boxes"] == []


def test_extra_passes_are_skipped_when_the_time_budget_is_used(monkeypatch, fake_tesseract):
    monkeypatch.setattr("app.services.ocr.OCR_TOTAL_SECONDS", 0)
    run = fake_run(completed(tsv(("Paid", 95, 100, 200, 80, 40, 1, 1, 1))))
    monkeypatch.setattr("app.services.ocr.subprocess.run", run)
    result = run_ocr(Image.new("RGB", (800, 1600), (10, 10, 10)))
    assert result["passes"] == ["original"] and len(run.calls) == 1


def test_the_extra_passes_can_find_a_word_the_first_pass_missed_and_it_lands_on_the_right_line(monkeypatch, fake_tesseract):
    dark = Image.new("RGB", (1000, 1000), (10, 10, 10))  # base scale 1, enlarged 2x
    first = completed(tsv(("Amount", 95, 50, 100, 120, 30, 1, 1, 1), ("Done", 95, 50, 600, 90, 30, 2, 1, 1)))
    inverted = completed(tsv(("Rs.", 90, 50, 300, 90, 30, 1, 1, 1), ("1,500.00", 92, 160, 300, 200, 30, 1, 1, 1)))
    monkeypatch.setattr("app.services.ocr.subprocess.run", fake_run(first, inverted, completed(b"", 1)))
    assert run_ocr(dark)["text"].splitlines() == ["Amount", "Rs. 1,500.00", "Done"]


# ------------------------------------------------------------------ real Tesseract on normal, dark-mode and coloured screens


REAL_IMAGES = {
    "normal": lambda: screenshot((250, 250, 250), DARK),
    "dark_mode": lambda: screenshot((18, 18, 20), WHITE),
    "coloured_banner": lambda: screenshot((255, 255, 255), WHITE, banner=(0, 130, 60)),
}


@needs_ocr
@pytest.mark.parametrize("kind", REAL_IMAGES)
def test_real_ocr_reads_the_receipt_fields(kind):
    result = run_ocr(REAL_IMAGES[kind]())
    assert result["status"] == "ok"
    fields = extract_fields(result["text"], result["words"])
    assert fields["amounts"] == ["1500.00"], result["text"]
    assert fields["reference_number"] == "412345678901"
    assert fields["dates"] == ["2020-10-27"] and "successful" in fields["success_words"]


@needs_ocr
@pytest.mark.parametrize("kind", REAL_IMAGES)
def test_real_ocr_keeps_boxes_inside_the_image_and_never_lists_a_word_twice(kind):
    image = REAL_IMAGES[kind]()
    result = run_ocr(image)
    boxes = result["boxes"]
    assert boxes and len(boxes) == result["word_count"] == len(result["words"])
    for box in boxes:
        assert box["width"] > 0 and box["height"] > 0 and 0 <= box["conf"] <= 100
        assert -2 <= box["left"] and box["left"] + box["width"] <= image.width + 2
        assert -2 <= box["top"] and box["top"] + box["height"] <= image.height + 2
    for i, first in enumerate(boxes):
        for second in boxes[i + 1:]:
            same_spot = ocr._overlap({**first}, {**second})
            assert not same_spot, (first, second)


@needs_ocr
def test_real_ocr_runs_the_inverted_pass_only_where_it_can_matter():
    assert "inverted" not in run_ocr(REAL_IMAGES["normal"]())["passes"]
    assert "inverted" in run_ocr(REAL_IMAGES["dark_mode"]())["passes"]
    assert "inverted" in run_ocr(REAL_IMAGES["coloured_banner"]())["passes"]