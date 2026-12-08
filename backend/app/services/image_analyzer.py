"""
Image inspection and comparison (no web code in here).

What this module does
  * Decodes an image safely: only JPEG, PNG, WebP and GIF are accepted, the
    format is decided by the file's CONTENT (not its name), the declared type
    must agree with the content, and the pixel count is limited.
  * Reports the metadata that is actually embedded: EXIF, the NAMES of text
    fields, ICC profile, XMP and a Content Credentials (C2PA) marker.
  * Reports exact equality (SHA-256 of the bytes) and, separately, a rough
    visual similarity from two small perceptual fingerprints.

What this module does NOT do
  * It does not decide whether an image is real, edited or AI-generated. No
    detection model is connected, so nothing here is such a verdict.
  * Missing metadata is reported as missing, never as evidence of
    manipulation: screenshots, messaging apps and social networks remove
    metadata from perfectly genuine images.
  * Metadata can be edited or forged, so what is read from it is a hint only.
  * Text-field VALUES (which can hold a prompt or personal text) are never
    returned or saved; only their names are.
"""

from __future__ import annotations

import hashlib
import io
import math
import re
import struct
import warnings

from PIL import Image, ImageOps, UnidentifiedImageError

ALLOWED_FORMATS = ("JPEG", "PNG", "WEBP", "GIF")
FORMAT_MIME = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
    "GIF": "image/gif",
}
_MIME_ALIASES = {"image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg"}

MAX_IMAGE_BYTES = 25 * 1024 * 1024
MAX_IMAGE_PIXELS = 40_000_000  # decoding cost grows with pixels, so cap them

MAX_TEXT_KEYS = 20
MAX_VALUE_CHARS = 200

# Visual-similarity thresholds. They were only checked on a small set of
# synthetic images, not on a labelled photo benchmark, so they are rough
# guides and are described that way to the user.
VERY_SIMILAR_DHASH = 0.92
VERY_SIMILAR_CORRELATION = 0.97
SIMILAR_DHASH = 0.80
SIMILAR_CORRELATION = 0.80


class ImageError(Exception):
    """The upload cannot be analysed. `message` is safe to show to the user."""

    def __init__(self, message: str, status_code: int = 422, code: str = "invalid_image") -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.code = code


# --------------------------------------------------------------------------
# Decoding
# --------------------------------------------------------------------------


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _has_allowed_signature(data: bytes) -> bool:
    """True when the first bytes look like one of the four accepted formats."""
    return (
        data.startswith(b"\xff\xd8\xff")  # JPEG
        or data.startswith(b"\x89PNG\r\n\x1a\n")  # PNG
        or data.startswith((b"GIF87a", b"GIF89a"))  # GIF
        or (data[:4] == b"RIFF" and data[8:12] == b"WEBP")  # WebP
    )


def _decode(data: bytes, declared_mime: str | None) -> Image.Image:
    """Decodes `data` completely or raises ImageError."""
    if not data:
        raise ImageError("The uploaded file is empty.", 400, "empty_file")
    if len(data) > MAX_IMAGE_BYTES:
        raise ImageError(f"The image is larger than {MAX_IMAGE_BYTES // (1024 * 1024)} MB.", 413, "file_too_large")

    try:
        with warnings.catch_warnings():
            # A decompression-bomb warning must stop the request, not just log.
            warnings.simplefilter("error", Image.DecompressionBombWarning)

            # `formats=` makes Pillow refuse every other format (TIFF, BMP,
            # PSD, ...) from the file's content, whatever its name or label.
            probe = Image.open(io.BytesIO(data), formats=list(ALLOWED_FORMATS))
            width, height = probe.size
            if width < 1 or height < 1 or width * height > MAX_IMAGE_PIXELS:
                raise ImageError(
                    f"The image has too many pixels (limit {MAX_IMAGE_PIXELS // 1_000_000} megapixels).",
                    422,
                    "too_many_pixels",
                )
            probe.verify()  # structural check; the probe cannot be used afterwards

            image = Image.open(io.BytesIO(data), formats=list(ALLOWED_FORMATS))
            image.load()  # full decode: catches truncated and corrupt data
    except ImageError:
        raise
    except UnidentifiedImageError:
        if _has_allowed_signature(data):
            # It starts like a JPEG/PNG/GIF/WebP but Pillow cannot read it:
            # damaged, not a different kind of file.
            raise ImageError(
                "The image could not be decoded. It may be corrupt or truncated.", 422, "invalid_image"
            ) from None
        raise ImageError(
            "This is not a supported image. Use a JPEG, PNG, WebP or GIF (judged by the file's content, not its name).",
            415,
            "unsupported_format",
        ) from None
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise ImageError("The image has too many pixels (megapixel limit exceeded).", 422, "too_many_pixels") from None
    except (OSError, SyntaxError, ValueError, EOFError, struct.error, MemoryError):
        raise ImageError("The image could not be decoded. It may be corrupt or truncated.", 422, "invalid_image") from None

    detected = FORMAT_MIME.get(image.format or "", "")
    declared = _MIME_ALIASES.get((declared_mime or "").lower(), (declared_mime or "").lower())
    if declared and declared != detected:
        raise ImageError(
            f"The file is labelled {declared} but its content is {image.format}. "
            "Use a file whose type matches its content.",
            415,
            "type_mismatch",
        )
    return image


# --------------------------------------------------------------------------
# Metadata
# --------------------------------------------------------------------------

_BASE_TAGS = {
    0x010E: "ImageDescription",
    0x010F: "Make",
    0x0110: "Model",
    0x0112: "Orientation",
    0x0131: "Software",
    0x0132: "DateTime",
    0x013B: "Artist",
    0x8298: "Copyright",
}
_EXIF_IFD_TAGS = {
    0x829A: "ExposureTime",
    0x829D: "FNumber",
    0x8827: "ISO",
    0x9003: "DateTimeOriginal",
    0x9004: "DateTimeDigitized",
    0x9209: "Flash",
    0x920A: "FocalLength",
    0xA002: "PixelXDimension",
    0xA003: "PixelYDimension",
    0xA434: "LensModel",
}
_EXIF_IFD_POINTER = 0x8769
_GPS_IFD_POINTER = 0x8825

_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")

_AI_TOOL_PATTERN = re.compile(
    r"stable[ -]?diffusion|midjourney|dall[-·. ]?e|firefly|comfyui|automatic1111|"
    r"invokeai|novelai|openai|leonardo\.ai|\bsdxl\b",
    re.IGNORECASE,
)
_EDITOR_PATTERN = re.compile(
    r"photoshop|lightroom|\bgimp\b|affinity|pixelmator|paint\.net|canva|snapseed|capture one",
    re.IGNORECASE,
)
_GENERATOR_KEYS = frozenset({"parameters", "prompt", "workflow", "negative_prompt", "sd-metadata", "invokeai_metadata"})


def _clean_text(value: object) -> str:
    if isinstance(value, bytes):
        value = value.decode("utf-8", errors="replace")
    text = _CONTROL_CHARS.sub("", str(value)).strip()
    return text if len(text) <= MAX_VALUE_CHARS else text[: MAX_VALUE_CHARS - 1] + "…"


def _clean_exif_value(value: object) -> str | int | float:
    if isinstance(value, bool):
        return str(value)
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return round(value, 4) if math.isfinite(value) else str(value)
    if isinstance(value, (tuple, list)):
        return _clean_text(", ".join(str(_clean_exif_value(v)) for v in list(value)[:6]))
    if isinstance(value, (str, bytes)):
        return _clean_text(value)
    try:  # PIL's IFDRational and similar number-like types
        number = float(value)  # type: ignore[arg-type]
        return round(number, 4) if math.isfinite(number) else _clean_text(value)
    except (TypeError, ValueError, ZeroDivisionError):
        return _clean_text(value)


def _read_exif(image: Image.Image) -> tuple[dict, bool, int]:
    """Returns (selected fields, GPS present, total tag count)."""
    try:
        exif = image.getexif()
    except Exception:  # a damaged EXIF block must not fail the whole analysis
        return {}, False, 0

    fields: dict[str, object] = {}
    total = 0
    gps_present = False

    try:
        total += len(exif)
        for tag, name in _BASE_TAGS.items():
            if tag in exif and exif[tag] not in (None, b"", ""):
                fields[name] = _clean_exif_value(exif[tag])
        if _GPS_IFD_POINTER in exif:
            gps_present = bool(exif.get_ifd(_GPS_IFD_POINTER))
    except Exception:
        pass

    try:
        sub = exif.get_ifd(_EXIF_IFD_POINTER)
        total += len(sub)
        for tag, name in _EXIF_IFD_TAGS.items():
            if tag in sub and sub[tag] not in (None, b"", ""):
                fields[name] = _clean_exif_value(sub[tag])
    except Exception:
        pass

    return fields, gps_present, total


def _text_fields(image: Image.Image) -> dict[str, str]:
    """PNG text chunks plus JPEG/GIF comments (values are used only internally)."""
    found: dict[str, str] = {}
    text = getattr(image, "text", None)
    if isinstance(text, dict):
        for key, value in list(text.items())[:MAX_TEXT_KEYS]:
            found[_clean_text(key)[:80]] = _clean_text(value)
    comment = image.info.get("comment")
    if comment and len(found) < MAX_TEXT_KEYS:
        found.setdefault("comment", _clean_text(comment))
    return found


NO_METADATA_NOTE = (
    "No embedded metadata was found. This does not show that the image was manipulated: screenshots, messaging "
    "apps and social networks remove metadata from genuine images, and some images never had any."
)
METADATA_NOTE = (
    "Embedded metadata can be edited, copied from another file or removed, so it is a hint about the file's "
    "history, not proof of it."
)


def _metadata_and_observations(image: Image.Image, data: bytes) -> tuple[dict, list[str]]:
    exif_fields, gps_present, exif_total = _read_exif(image)
    texts = _text_fields(image)

    icc_present = bool(image.info.get("icc_profile"))
    xmp_present = bool(
        image.info.get("xmp") or image.info.get("XML:com.adobe.xmp") or "XML:com.adobe.xmp" in texts
    )
    # Content Credentials sit in a JUMBF box labelled "c2pa". This only spots
    # the marker; it does NOT validate any signature.
    c2pa_marker = b"c2pa" in data and b"jumb" in data
    exif_present = exif_total > 0
    found = exif_present or bool(texts) or icc_present or xmp_present or c2pa_marker

    metadata = {
        "status": "found" if found else "none_found",
        "note": METADATA_NOTE if found else NO_METADATA_NOTE,
        "exif_present": exif_present,
        "exif_tag_count": exif_total,
        "exif_fields": exif_fields,
        "gps_present": gps_present,  # coordinates are intentionally never returned
        "png_text_keys": sorted(texts)[:MAX_TEXT_KEYS],
        "icc_profile_present": icc_present,
        "xmp_present": xmp_present,
        "c2pa_marker_present": c2pa_marker,
    }

    observations: list[str] = []
    software = str(exif_fields.get("Software", ""))
    if software and _EDITOR_PATTERN.search(software):
        observations.append(
            f"The Software field names an image editor ({software}). Editing is common and legitimate, and this "
            "field can be changed or removed."
        )

    ai_in_software = bool(software and _AI_TOOL_PATTERN.search(software))
    ai_in_text = any(_AI_TOOL_PATTERN.search(k) or _AI_TOOL_PATTERN.search(v) for k, v in texts.items())
    if ai_in_software or ai_in_text:
        observations.append(
            "Embedded metadata mentions an AI image tool. Some AI tools write this, but it can be added to any image "
            "or removed from an AI image, so it is a hint only and does not prove how this image was made."
        )

    generator_keys = sorted(k for k in texts if k.lower() in _GENERATOR_KEYS)
    if generator_keys:
        observations.append(
            f"Text fields named {', '.join(generator_keys)} are written by some image-generation tools. Their "
            "contents are not shown or saved. They can be forged or stripped, so this is a hint only."
        )

    if c2pa_marker:
        observations.append(
            "Content Credentials (C2PA) data appears to be embedded. Only the marker was detected; its signature "
            "was NOT verified here, so it does not yet say who made the image."
        )

    if gps_present:
        observations.append(
            "Location data (GPS) is embedded. The coordinates are not shown. Remove location data before sharing "
            "the image if that matters to you."
        )
    return metadata, observations


def _image_facts(image: Image.Image, data: bytes) -> dict:
    """Facts about one decoded image. Used by both analysis and comparison."""
    width, height = image.size
    frames = int(getattr(image, "n_frames", 1) or 1)
    has_alpha = image.mode in ("RGBA", "LA", "PA") or (image.mode == "P" and "transparency" in image.info)
    return {
        "sha256": sha256_hex(data),
        "file_size_bytes": len(data),
        "format": image.format,
        "mime_type": FORMAT_MIME.get(image.format or "", "application/octet-stream"),
        "width": width,
        "height": height,
        "megapixels": round(width * height / 1_000_000, 2),
        "aspect_ratio": round(width / height, 4),
        "mode": image.mode,
        "frames": frames,
        "animated": frames > 1,
        "has_alpha": has_alpha,
    }


ANALYSIS_LIMITATIONS = [
    "This is a metadata and file inspection. It does not say whether the image is authentic, edited or AI-generated.",
    "Missing metadata is not evidence of manipulation, and present metadata can be forged.",
    "AI-generated image detection is performed separately by connected detectors. See the ai_detection and ai_detection_comparison fields in the API response.",
]


def analyze_image_bytes(data: bytes, declared_mime: str | None = None) -> dict:
    """Everything the single-image endpoint reports. Raises ImageError."""
    image = _decode(data, declared_mime)
    metadata, observations = _metadata_and_observations(image, data)

    return {
        **_image_facts(image, data),
        "metadata": metadata,
        "observations": observations,
        "limitations": ANALYSIS_LIMITATIONS,
    }


# --------------------------------------------------------------------------
# Visual similarity
# --------------------------------------------------------------------------


def _gray(image: Image.Image) -> Image.Image:
    """First frame, EXIF rotation applied, transparency flattened on white."""
    base = ImageOps.exif_transpose(image) or image
    if base.mode in ("RGBA", "LA", "PA") or (base.mode == "P" and "transparency" in base.info):
        rgba = base.convert("RGBA")
        background = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        base = Image.alpha_composite(background, rgba)
    return base.convert("L")


def _features(image: Image.Image) -> dict:
    gray = _gray(image)
    small = gray.resize((17, 16), Image.Resampling.LANCZOS).tobytes()
    bits = [small[y * 17 + x] > small[y * 17 + x + 1] for y in range(16) for x in range(16)]
    thumb = list(gray.resize((32, 32), Image.Resampling.LANCZOS).tobytes())
    return {"dhash": bits, "thumb": thumb, "aspect": gray.size[0] / gray.size[1]}


def _correlation(a: list[int], b: list[int]) -> float:
    mean_a, mean_b = sum(a) / len(a), sum(b) / len(b)
    da = [x - mean_a for x in a]
    db = [x - mean_b for x in b]
    norm_a = math.sqrt(sum(x * x for x in da))
    norm_b = math.sqrt(sum(x * x for x in db))
    if norm_a < 1e-6 or norm_b < 1e-6:
        # A flat picture has no structure to correlate. Two equally flat
        # pictures of about the same tone count as alike; anything else not.
        return 1.0 if norm_a < 1e-6 and norm_b < 1e-6 and abs(mean_a - mean_b) < 8 else 0.0
    return sum(x * y for x, y in zip(da, db)) / (norm_a * norm_b)


def visual_similarity(image_a: Image.Image, image_b: Image.Image) -> dict:
    fa, fb = _features(image_a), _features(image_b)
    distance = sum(x != y for x, y in zip(fa["dhash"], fb["dhash"]))
    dhash_sim = 1 - distance / 256
    correlation = _correlation(fa["thumb"], fb["thumb"])
    aspect_diff = abs(fa["aspect"] - fb["aspect"]) / max(fa["aspect"], fb["aspect"])

    if dhash_sim >= VERY_SIMILAR_DHASH and correlation >= VERY_SIMILAR_CORRELATION:
        level = "visually_very_similar"
    elif dhash_sim >= SIMILAR_DHASH and correlation >= SIMILAR_CORRELATION:
        level = "visually_similar"
    else:
        level = "different"

    return {
        "method": "dHash (256-bit) plus 32x32 grayscale correlation",
        "dhash_similarity": round(dhash_sim, 4),
        "thumbnail_correlation": round(correlation, 4),
        "aspect_ratio_difference": round(aspect_diff, 4),
        "level": level,
    }


COMPARISON_LIMITATIONS = [
    "Exact equality is judged by SHA-256 of the file bytes. Identical bytes means the files are the same file.",
    "Visual similarity is a rough estimate from two tiny fingerprints. It does not prove two images share an "
    "origin, and a low score does not prove they differ in meaning.",
    "The similarity thresholds have not been tuned on a labelled photo benchmark.",
    "Heavy crops, rotations, mirrored copies and very low-detail images (such as mostly flat screenshots) can "
    "give misleading similarity.",
]

_EXPLANATIONS = {
    "identical_bytes": "The two files are byte-for-byte identical (same SHA-256).",
    "visually_very_similar": (
        "The files are NOT identical (their SHA-256 hashes differ), but the images look very much alike. This can "
        "happen when an image is re-saved, recompressed or resized."
    ),
    "visually_similar": (
        "The files are NOT identical (their SHA-256 hashes differ) and the images look somewhat alike. Treat this "
        "as a weak hint only."
    ),
    "different": "The files are NOT identical (their SHA-256 hashes differ) and the images do not look alike.",
}


_FLAG_LABELS = {
    "status": "Metadata status",
    "exif_present": "EXIF present",
    "exif_tag_count": "EXIF tag count",
    "gps_present": "GPS data present",
    "icc_profile_present": "ICC colour profile",
    "xmp_present": "XMP packet",
    "c2pa_marker_present": "Content Credentials marker",
}


def _metadata_differences(meta_a: dict, meta_b: dict) -> list[dict]:
    """
    Fields whose reported value differs between the two images. Only values
    that are already safe to return are compared (flags, counts, selected
    EXIF fields, text-field NAMES); GPS is a yes/no flag, never coordinates.
    """
    differences: list[dict] = []
    for key, label in _FLAG_LABELS.items():
        if meta_a[key] != meta_b[key]:
            differences.append({"field": label, "a": meta_a[key], "b": meta_b[key]})
    for name in sorted(set(meta_a["exif_fields"]) | set(meta_b["exif_fields"])):
        value_a = meta_a["exif_fields"].get(name)
        value_b = meta_b["exif_fields"].get(name)
        if value_a != value_b:
            differences.append({"field": f"EXIF {name}", "a": value_a, "b": value_b})
    names_a, names_b = set(meta_a["png_text_keys"]), set(meta_b["png_text_keys"])
    for name in sorted(names_a ^ names_b):
        differences.append(
            {"field": f"Text field '{name}'", "a": name in names_a, "b": name in names_b}
        )
    return differences


def compare_image_bytes(
    data_a: bytes,
    name_a: str,
    declared_a: str | None,
    data_b: bytes,
    name_b: str,
    declared_b: str | None,
) -> dict:
    """Exact equality first; visual similarity only when the bytes differ."""
    image_a = _decode(data_a, declared_a)
    image_b = _decode(data_b, declared_b)

    exact = sha256_hex(data_a) == sha256_hex(data_b)
    visual = None if exact else visual_similarity(image_a, image_b)
    verdict = "identical_bytes" if exact else visual["level"]

    def describe(image: Image.Image, data: bytes, name: str) -> dict:
        metadata, observations = _metadata_and_observations(image, data)
        return {
            "filename": name,
            **_image_facts(image, data),
            "metadata": metadata,
            "observations": observations,
        }

    report_a = describe(image_a, data_a, name_a)
    report_b = describe(image_b, data_b, name_b)

    # Imported here so this module keeps loading without NumPy-heavy helpers when only metadata is needed.
    from app.services.photo_forensics import structural_comparison

    return {
        "exact_match": exact,
        "verdict": verdict,
        "explanation": _EXPLANATIONS[verdict],
        "visual": visual,
        "structure": structural_comparison(image_a, image_b),
        "images": [report_a, report_b],
        "metadata_differences": _metadata_differences(report_a["metadata"], report_b["metadata"]),
        "limitations": COMPARISON_LIMITATIONS,
    }


# --------------------------------------------------------------------------
# What may be saved to history: a small summary, never EXIF values or content
# --------------------------------------------------------------------------


def summarize_for_history(result: dict) -> dict:
    meta = result["metadata"]
    return {
        "format": result["format"],
        "width": result["width"],
        "height": result["height"],
        "frames": result["frames"],
        "metadata_status": meta["status"],
        "exif_present": meta["exif_present"],
        "gps_present": meta["gps_present"],
        "icc_profile_present": meta["icc_profile_present"],
        "xmp_present": meta["xmp_present"],
        "c2pa_marker_present": meta["c2pa_marker_present"],
        "text_field_names": meta["png_text_keys"],
        "ai_detection": "unavailable",
        "c2pa_status": result.get("c2pa_verification", {}).get("status"),
        "c2pa_validation_state": result.get("c2pa_verification", {}).get("validation_state"),
    }


def summarize_comparison_for_history(result: dict) -> dict:
    first, second = result["images"]
    visual = result["visual"] or {}
    return {
        "verdict": result["verdict"],
        "exact_match": result["exact_match"],
        "dhash_similarity": visual.get("dhash_similarity"),
        "thumbnail_correlation": visual.get("thumbnail_correlation"),
        "size_a": [first["width"], first["height"]],
        "size_b": [second["width"], second["height"]],
        "format_a": first["format"],
        "format_b": second["format"],
        # Added for the Smart Photo Comparison upgrade (a summary only; no image content).
        "ssim": (result.get("structure") or {}).get("ssim"),
        "phash_distance": (result.get("structure") or {}).get("phash_distance"),
        "ai_verdict_a": (first.get("ai_assessment") or {}).get("verdict"),
        "ai_verdict_b": (second.get("ai_assessment") or {}).get("verdict"),
    }