"""Dataset Quality & Bias Monitor: audits an evaluation dataset before its numbers are trusted.

A detector can score well on a dataset for the wrong reason: the same picture in both classes (or both splits), or
a property that differs between the classes and has nothing to do with how the image was made (file format, size,
JPEG quality, camera metadata). This module measures those risks. It loads no model.

It streams the images one at a time (only small per-image facts are kept: format, size, JPEG quality, a 64-bit
perceptual hash, SHA-256), so memory stays flat whatever the dataset size; the peak process memory is recorded in
the report.

What it reports (JSON, schema_version 1, saved to research_results/dataset_audits/<id>.json):
  * counts and balance: classes, splits (if the manifest or sources.csv has a "split" column), and from sources.csv
    the generators and architectures of AI images and the sources of real images; groups too small for per-group
    metrics are flagged;
  * exact duplicates (same SHA-256) and near duplicates (pHash Hamming distance <= 6 of 64 bits; 7-12 bits only
    when SSIM confirms the same picture), each marked when it crosses classes or splits (leakage);
  * per class: file format, extension, colour mode, resolution (short side < 512 px or >= 512 px), estimated JPEG
    quality, and presence of EXIF metadata;
  * shortcut warnings: for each of those properties, how well it predicts the label on its own (every image with a
    value gets that value's majority label; values seen in fewer than 3 images count as a coin flip), compared with
    always guessing the larger class. A property that predicts the label is a confound: a detector may learn it instead of the content.

CLI:  python -m app.research.dataset_audit --manifest ../datasets/commfor_pilot/manifest.csv
      python -m app.research.dataset_audit --dir path/with/real_and_ai_folders [--name "..."] [--no-save]
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import time
import uuid
import warnings
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image, UnidentifiedImageError

from app.research import evaluate
from app.services import photo_forensics

SCHEMA_VERSION = 1
AUDITS_DIR = evaluate.RESULTS_DIR / "dataset_audits"

NEAR_DUPLICATE_MAX_DISTANCE = 6  # of 64 pHash bits: the same picture after resizing / re-encoding
REVIEW_MAX_DISTANCE = photo_forensics.SAME_SCENE_PHASH_MAX_DISTANCE  # 12: confirmed with SSIM before it is reported
SSIM_CONFIRM = photo_forensics.SAME_SCENE_SSIM  # 0.8
MAX_SSIM_CHECKS = 200  # SSIM decodes both images again; bounded so a large dataset stays quick
SMALL_SIDE_PX = 512
SMALL_GROUP = 5  # fewer images than this in a generator / source: per-group metrics are not meaningful
SMALL_SAMPLE = 100
MIN_VALUE_COUNT = 3  # a property value seen in fewer images than this cannot predict anything

# Shortcut thresholds (accuracy of predicting the label from the property alone, and lift over guessing).
STRONG_ACCURACY, STRONG_LIFT = 0.90, 0.20
MODERATE_ACCURACY, MODERATE_LIFT = 0.75, 0.15
# Or by association strength alone: Cohen's conventional bands for Cramer's V with two classes (0.3 medium, 0.5 large).
STRONG_V, MODERATE_V = 0.5, 0.3

# IJG (libjpeg) standard luminance quantisation table at quality 50. Order does not matter: only its sum is used.
_IJG_LUMA = (16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
             14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92,
             49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99)

ATTRIBUTES = {
    "format": "File format (decoded)",
    "extension": "File name extension",
    "resolution": f"Resolution (short side < {SMALL_SIDE_PX} px or >= {SMALL_SIDE_PX} px)",
    "jpeg_quality": "Estimated JPEG quality",
    "exif": "Camera metadata present (EXIF Make, Model or Exif sub-IFD)",
    "mode": "Colour mode",
    "format_resolution": "Format and resolution together",
}


# ---- per image -------------------------------------------------------------------------------------------------
def estimate_jpeg_quality(quantization: dict | None) -> int | None:
    """IJG-equivalent quality (1-100) from the luminance table; None when there is no table. An estimate: encoders
    that do not use scaled IJG tables (some cameras, some phones) get the nearest equivalent."""
    if not quantization:
        return None
    table = quantization.get(0) or next(iter(quantization.values()))
    scale = 100.0 * sum(table) / sum(_IJG_LUMA)
    quality = (200.0 - scale) / 2.0 if scale <= 100 else 5000.0 / scale
    return int(min(100, max(1, round(quality))))


CAMERA_TAGS = (0x010F, 0x0110, 0x8769)  # Make, Model, pointer to the Exif sub-IFD (exposure, date taken ...)


def has_camera_metadata(image: Image.Image) -> bool:
    """Camera-style EXIF, not just any tag block: every TIFF has structural tags (width, compression ...) that
    Pillow also reports through getexif(), so those alone do not count."""
    try:
        tags = image.getexif()
    except Exception:
        return False
    return any(tag in tags for tag in CAMERA_TAGS)


def quality_bucket(quality: int | None) -> str:
    if quality is None:
        return "not JPEG"
    if quality >= 95:
        return "95-100"
    if quality >= 85:
        return "85-94"
    if quality >= 70:
        return "70-84"
    return "<70"


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def inspect_image(path: Path) -> dict:
    """Small facts about one image. Only one decoded image is held at a time, and JPEGs are decoded at reduced size."""
    facts = {"size_bytes": path.stat().st_size, "sha256": _sha256(path)}
    try:
        with warnings.catch_warnings(), Image.open(path) as image:
            warnings.simplefilter("ignore", UserWarning)  # e.g. oversized maker-note tags in camera TIFFs
            width, height = image.size
            facts.update(format=image.format or "unknown", width=width, height=height, mode=image.mode,
                         exif=has_camera_metadata(image),
                         jpeg_quality=estimate_jpeg_quality(getattr(image, "quantization", None))
                         if image.format in ("JPEG", "MPO") else None)
            if image.format in ("JPEG", "MPO"):
                image.draft("RGB", (64, 64))  # decode at 1/2 to 1/8 size: enough for a 32x32 hash
            hashed = photo_forensics.phash(image)
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError) as error:
        facts["error"] = f"{type(error).__name__}: could not be decoded"
        return facts
    facts["phash"] = int("".join("1" if bit else "0" for bit in hashed), 2)
    return facts


# ---- metadata ----------------------------------------------------------------------------------------------------
def _key(path: str) -> str:
    return Path(path.strip()).as_posix().lower()


def read_metadata(manifest: Path, sources: Path | None = None) -> dict[str, dict]:
    """Extra columns (split, generator, architecture, real_source) from the manifest and sources.csv, keyed by
    relative path and by file name."""
    meta: dict[str, dict] = {}
    files = [manifest] + ([sources] if sources and sources.is_file() else [])
    for file in files:
        with file.open(newline="", encoding="utf-8") as handle:
            for row in csv.DictReader(handle):
                path = row.get("path") or ""
                if not path:
                    continue
                extra = {k: (row.get(k) or "").strip() or None
                         for k in ("split", "generator", "architecture", "real_source") if k in row}
                for key in (_key(path), Path(path).name.lower()):
                    meta.setdefault(key, {}).update({k: v for k, v in extra.items() if v})
    return meta


# ---- analysis ----------------------------------------------------------------------------------------------------
def _counts(values) -> dict:
    return dict(sorted(Counter(v if v is not None else "unknown" for v in values).items(),
                       key=lambda kv: (-kv[1], kv[0])))


def _balance(counts: dict) -> dict:
    values = list(counts.values())
    return {"groups": len(values), "smallest": min(values) if values else 0, "largest": max(values) if values else 0,
            "ratio_smallest_to_largest": round(min(values) / max(values), 3) if values else None,
            "small_groups": [k for k, v in counts.items() if v < SMALL_GROUP]}


def _per_class(samples: list[dict], attribute: str) -> dict:
    table: dict[str, Counter] = defaultdict(Counter)
    for s in samples:
        table[s["label"]][s[attribute]] += 1
    return {label: dict(sorted(c.items(), key=lambda kv: (-kv[1], str(kv[0])))) for label, c in sorted(table.items())}


def shortcut_strength(samples: list[dict], attribute: str) -> dict:
    """How well a single property predicts the label: every image with a given value is assigned that value's
    majority label. A value seen in fewer than MIN_VALUE_COUNT images (or a tie) counts as a coin flip, so a rare
    value cannot "predict" itself. Compared with always guessing the larger class; also Cramer's V of the
    property-by-label table."""
    n = len(samples)
    by_value: dict[object, Counter] = defaultdict(Counter)
    for s in samples:
        by_value[s[attribute]][s["label"]] += 1
    labels = sorted({s["label"] for s in samples})
    correct = 0.0
    for counts in by_value.values():
        total = sum(counts.values())
        best = max(counts.values())
        tied = sum(1 for c in counts.values() if c == best) > 1
        if total < MIN_VALUE_COUNT or tied:
            correct += total / max(1, len(labels))
        else:
            correct += best
    accuracy = correct / n if n else 0.0
    majority = max(Counter(s["label"] for s in samples).values()) / n if n else 0.0
    return {"accuracy": round(accuracy, 3), "majority_class_rate": round(majority, 3),
            "lift": round(accuracy - majority, 3), "cramers_v": round(_cramers_v(by_value, labels, n), 3),
            "values": len(by_value)}


def _cramers_v(by_value: dict, labels: list[str], n: int) -> float:
    if n == 0 or len(by_value) < 2 or len(labels) < 2:
        return 0.0
    totals = Counter()
    for counts in by_value.values():
        totals.update(counts)
    chi2 = 0.0
    for counts in by_value.values():
        row = sum(counts.values())
        for label in labels:
            expected = row * totals[label] / n
            chi2 += (counts.get(label, 0) - expected) ** 2 / expected if expected else 0.0
    return math.sqrt(chi2 / (n * (min(len(by_value), len(labels)) - 1)))


def _describe(per_class: dict) -> str:
    return "; ".join(f"{label}: " + ", ".join(f"{v} {c}" for v, c in values.items())
                     for label, values in per_class.items())


def _popcount(values: np.ndarray) -> np.ndarray:
    values = values.copy()
    count = np.zeros(values.shape, dtype=np.int64)
    while values.any():
        count += (values & np.uint64(1)).astype(np.int64)
        values >>= np.uint64(1)
    return count


def find_duplicates(samples: list[dict], open_image) -> dict:
    """Exact (SHA-256) groups and near-duplicate pairs (pHash, SSIM-confirmed in the review band)."""
    exact = defaultdict(list)
    for i, s in enumerate(samples):
        exact[s["sha256"]].append(i)
    exact_groups = [ids for ids in exact.values() if len(ids) > 1]
    same_file = {frozenset((a, b)) for ids in exact_groups for a in ids for b in ids if a < b}

    hashed = [i for i, s in enumerate(samples) if s.get("phash") is not None]
    hashes = np.array([samples[i]["phash"] for i in hashed], dtype=np.uint64)
    near, review, ssim_checks, ssim_skipped = [], [], 0, 0
    for pos, i in enumerate(hashed[:-1]):
        distances = _popcount(hashes[pos + 1:] ^ hashes[pos])
        for offset in np.nonzero(distances <= REVIEW_MAX_DISTANCE)[0]:
            j, distance = hashed[pos + 1 + int(offset)], int(distances[offset])
            if frozenset((i, j)) in same_file:
                continue
            if distance <= NEAR_DUPLICATE_MAX_DISTANCE:
                near.append((i, j, distance, None))
            elif ssim_checks < MAX_SSIM_CHECKS:
                ssim_checks += 1
                value = _ssim(open_image, samples[i], samples[j])
                if value is not None and value >= SSIM_CONFIRM:
                    review.append((i, j, distance, value))
            else:
                ssim_skipped += 1

    def members(ids):
        return [{"path": samples[k]["path"], "label": samples[k]["label"], "split": samples[k]["split"]} for k in ids]

    def flags(ids):
        return {"cross_class": len({samples[k]["label"] for k in ids}) > 1,
                "cross_split": len({samples[k]["split"] for k in ids if samples[k]["split"]}) > 1}

    exact_out = [{"sha256": samples[ids[0]]["sha256"], "members": members(ids), **flags(ids)} for ids in exact_groups]
    pairs_out = [{"a": members([i])[0], "b": members([j])[0], "phash_distance": d,
                  "ssim": round(v, 4) if v is not None else None,
                  "confirmed_by": "pHash" if v is None else "pHash + SSIM", **flags([i, j])}
                 for i, j, d, v in near + review]
    return {
        "exact_groups": exact_out,
        "near_pairs": sorted(pairs_out, key=lambda p: p["phash_distance"]),
        "settings": {"near_max_phash_distance": NEAR_DUPLICATE_MAX_DISTANCE,
                     "review_max_phash_distance": REVIEW_MAX_DISTANCE, "review_min_ssim": SSIM_CONFIRM,
                     "ssim_checks": ssim_checks, "ssim_checks_skipped": ssim_skipped},
    }


def _ssim(open_image, a: dict, b: dict) -> float | None:
    try:
        with warnings.catch_warnings(), open_image(a) as first, open_image(b) as second:
            warnings.simplefilter("ignore", UserWarning)
            return float(photo_forensics.structural_comparison(first, second)["ssim"])
    except Exception:
        return None


def _peak_memory_mb() -> float | None:
    try:
        import psutil

        info = psutil.Process().memory_info()
        return round(getattr(info, "peak_wset", info.rss) / 2**20, 1)
    except Exception:
        return None


# ---- report ------------------------------------------------------------------------------------------------------
def audit(rows: list[dict], root: Path, metadata: dict[str, dict] | None = None, name: str = "Dataset audit",
          dataset_name: str | None = None) -> dict:
    """Audits labelled rows ({"path", "label"}) whose files live under ``root``. Returns the JSON-ready report."""
    started = time.perf_counter()
    metadata = metadata or {}
    samples, unreadable = [], []
    for row in rows:
        path = Path(row["path"])
        rel = path.relative_to(root).as_posix() if path.is_relative_to(root) else path.name
        meta = metadata.get(_key(rel)) or metadata.get(path.name.lower()) or {}
        if not path.is_file():
            unreadable.append({"path": rel, "label": row["label"], "reason": "file not found"})
            continue
        facts = inspect_image(path)
        if "error" in facts:
            unreadable.append({"path": rel, "label": row["label"], "reason": facts["error"]})
            continue
        short = min(facts["width"], facts["height"])
        resolution = f"<{SMALL_SIDE_PX} px" if short < SMALL_SIDE_PX else f">={SMALL_SIDE_PX} px"
        samples.append({
            "path": rel, "label": row["label"], "split": meta.get("split"),
            "generator": meta.get("generator"), "architecture": meta.get("architecture"),
            "real_source": meta.get("real_source"), "sha256": facts["sha256"], "phash": facts["phash"],
            "format": facts["format"], "extension": path.suffix.lower() or "(none)", "mode": facts["mode"],
            "width": facts["width"], "height": facts["height"], "short_side": short, "resolution": resolution,
            "jpeg_quality_value": facts["jpeg_quality"], "jpeg_quality": quality_bucket(facts["jpeg_quality"]),
            "exif": "yes" if facts["exif"] else "no", "size_bytes": facts["size_bytes"],
            "format_resolution": f"{facts['format']} {resolution}",
        })

    root_path = Path(root)
    duplicates = find_duplicates(samples, lambda s: Image.open(root_path / s["path"]))
    classes = _counts(s["label"] for s in samples)
    splits = _counts(s["split"] for s in samples) if any(s["split"] for s in samples) else {}
    ai = [s for s in samples if s["label"] == "ai"]
    real = [s for s in samples if s["label"] == "real"]
    has_sources = any(s["generator"] or s["architecture"] or s["real_source"] for s in samples)
    groups = {
        "generators": _counts(s["generator"] for s in ai) if has_sources else {},
        "architectures": _counts(s["architecture"] for s in ai) if has_sources else {},
        "real_sources": _counts(s["real_source"] for s in real) if has_sources else {},
    }

    attributes, class_summary = {}, {}
    for key, title in ATTRIBUTES.items():
        per_class = _per_class(samples, key)
        attributes[key] = {"title": title, "per_class": per_class, **shortcut_strength(samples, key)}
    for label in classes:
        sides = sorted(s["short_side"] for s in samples if s["label"] == label)
        qualities = sorted(s["jpeg_quality_value"] for s in samples if s["label"] == label and s["jpeg_quality_value"])
        class_summary[label] = {
            "short_side_median_px": sides[len(sides) // 2] if sides else None,
            "short_side_range_px": [sides[0], sides[-1]] if sides else None,
            "jpeg_quality_median": qualities[len(qualities) // 2] if qualities else None,
            "jpeg_images": len(qualities),
        }

    report = {
        "schema_version": SCHEMA_VERSION,
        "id": f"{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:8]}",
        "kind": "dataset_audit",
        "name": name,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "dataset": {"name": dataset_name or root_path.name, "fingerprint": evaluate.dataset_fingerprint(rows, root_path),
                    "rows": len(rows), "audited": len(samples), "unreadable": unreadable,
                    "has_source_metadata": has_sources, "has_splits": bool(splits)},
        "counts": {"classes": classes, "class_balance": _balance(classes), "splits": splits,
                   **groups, **{f"{k}_balance": _balance(v) for k, v in groups.items() if v}},
        "duplicates": duplicates,
        "attributes": attributes,
        "class_summary": class_summary,
        "warnings": [],
        "method": {"models_loaded": False, "streamed_one_image_at_a_time": True,
                   "shortcut_measure": "accuracy of assigning each property value its majority label (values seen "
                                       f"in fewer than {MIN_VALUE_COUNT} images count as a coin flip), against "
                                       "always guessing the larger class",
                   "thresholds": {"strong": {"accuracy": STRONG_ACCURACY, "lift": STRONG_LIFT, "or_cramers_v": STRONG_V},
                                  "moderate": {"accuracy": MODERATE_ACCURACY, "lift": MODERATE_LIFT,
                                               "or_cramers_v": MODERATE_V}},
                   "jpeg_quality": "estimated from the luminance quantisation table (IJG scale)"},
    }
    report["warnings"] = build_warnings(report, samples)
    report["runtime"] = {"seconds": round(time.perf_counter() - started, 2), "peak_process_memory_mb": _peak_memory_mb()}
    return report


def build_warnings(report: dict, samples: list[dict]) -> list[dict]:
    warnings = []

    def add(severity, code, message):
        warnings.append({"severity": severity, "code": code, "message": message})

    dup = report["duplicates"]
    for kind, items in (("exact", dup["exact_groups"]), ("near", dup["near_pairs"])):
        cross_class = [g for g in items if g["cross_class"]]
        cross_split = [g for g in items if g["cross_split"]]
        noun = "exact-duplicate group" if kind == "exact" else "near-duplicate pair"
        if cross_class:
            add("high", f"{kind}_duplicate_cross_class",
                f"{len(cross_class)} {noun}(s) appear in both classes: the same picture is labelled both AI and real.")
        if cross_split:
            add("high", f"{kind}_duplicate_cross_split",
                f"{len(cross_split)} {noun}(s) cross splits (train/test leakage): results on those images are not "
                "independent.")
        if items and len(items) > len(cross_class):
            add("medium", f"{kind}_duplicates",
                f"{len(items)} {noun}(s) found; duplicates count twice in every metric.")

    for key, info in report["attributes"].items():
        strong = (info["accuracy"] >= STRONG_ACCURACY and info["lift"] >= STRONG_LIFT) or info["cramers_v"] >= STRONG_V
        moderate = (info["accuracy"] >= MODERATE_ACCURACY and info["lift"] >= MODERATE_LIFT) or \
            info["cramers_v"] >= MODERATE_V
        if strong or moderate:
            add("high" if strong else "medium", f"shortcut_{key}",
                f"{info['title']} alone predicts the label for {info['accuracy']:.0%} of images (always guessing "
                f"the larger class: {info['majority_class_rate']:.0%}; Cramér's V {info['cramers_v']:.2f}). "
                f"A detector could learn this property instead of generation artefacts. "
                f"{_describe(info['per_class'])}.")

    balance = report["counts"]["class_balance"]
    if balance["ratio_smallest_to_largest"] is not None and balance["ratio_smallest_to_largest"] < 0.8:
        add("medium", "class_imbalance", f"Classes are imbalanced ({report['counts']['classes']}); report balanced "
                                         "accuracy or per-class rates.")
    for key in ("generators", "architectures", "real_sources"):
        small = report["counts"].get(f"{key}_balance", {}).get("small_groups") or []
        if small:
            add("info", f"small_{key}", f"{len(small)} of {len(report['counts'][key])} {key.replace('_', ' ')} have fewer "
                                        f"than {SMALL_GROUP} images: per-group results would not be meaningful.")
    if not report["dataset"]["has_splits"]:
        add("info", "no_splits", "No split column: cross-split leakage cannot be checked (evaluation-only dataset).")
    if report["dataset"]["unreadable"]:
        add("medium", "unreadable", f"{len(report['dataset']['unreadable'])} file(s) could not be read and were left out.")
    if len(samples) < SMALL_SAMPLE:
        add("info", "small_sample", f"Only {len(samples)} images: proportions above are rough and confidence "
                                    "intervals wide.")
    order = {"high": 0, "medium": 1, "info": 2}
    return sorted(warnings, key=lambda w: order[w["severity"]])


def save(report: dict, directory: Path | None = None) -> Path:
    directory = directory or AUDITS_DIR
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{report['id']}.json"
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return path


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--manifest", type=Path, help="CSV with path,label (optional split); paths relative to it")
    source.add_argument("--dir", type=Path, help="folder with real/ and ai/ subfolders")
    parser.add_argument("--sources", type=Path, help="sources.csv (default: next to the manifest, if present)")
    parser.add_argument("--name", default=None)
    parser.add_argument("--no-save", action="store_true")
    args = parser.parse_args(argv)

    if args.manifest:
        root = args.manifest.resolve().parent
        rows = evaluate.read_manifest(args.manifest.resolve())
        metadata = read_metadata(args.manifest.resolve(), args.sources or root / "sources.csv")
    else:
        root = args.dir.resolve()
        rows = evaluate.read_dataset_dir(root)
        metadata = {}
    report = audit(rows, root, metadata, name=args.name or f"Dataset audit: {root.name}", dataset_name=root.name)
    print(f"{report['dataset']['audited']} of {report['dataset']['rows']} images audited in "
          f"{report['runtime']['seconds']} s (peak process memory {report['runtime']['peak_process_memory_mb']} MB)")
    for w in report["warnings"]:
        print(f"[{w['severity']}] {w['message']}")
    if not args.no_save:
        print("saved", save(report))


if __name__ == "__main__":
    main()
