"""Phase 8 controlled validation studies (command line only; results in backend/research_results/validation/).

    python -m app.research.validate avsync --speakers 3
    python -m app.research.validate regions --dataset-dir E:/TrustWave/datasets/commfor_pilot --pairs 15
    python -m app.research.validate xai --dataset-dir E:/TrustWave/datasets/commfor_pilot --images 10

avsync  - GRID audio-visual corpus (Cooke et al. 2006, https://zenodo.org/records/3625687, CC BY 4.0): four genuine
          clips of one speaker joined into one video (sync kept), then controlled versions with the audio delayed or
          advanced by 0.5 s / 1.0 s and with another speaker's audio. Measures what the Phase 7 screening reports.
regions - controlled splices: a centred AI-image square (1/9 of the area) pasted into an authentic image. Measures
          whether the highest-scoring patch of the Phase 6 scan covers the splice, against the chance rate; authentic
          images without a splice measure how often a regional signal appears with nothing pasted.
xai     - deletion test for Phase 5 occlusion maps: blurring the 3 most important cells should lower the detector's
          score more than blurring 3 random cells, if the map is faithful.

Every study writes its settings, sources, per-item outcomes and summary counts; nothing is estimated or invented.
"""

from __future__ import annotations

import argparse
import io
import json
import random
import subprocess
import time
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from app.research.evaluate import RESULTS_DIR, environment

OUT = RESULTS_DIR / "validation"
DATA = Path(__file__).resolve().parents[3] / "datasets"
SEED = 20261221
GRID_URL = "https://zenodo.org/api/records/3625687/files/{s}.zip/content"


def _save(study: str, name: str, payload: dict) -> Path:
    now = datetime.now(timezone.utc)
    result = {"id": f"{now:%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:8]}", "study": study, "name": name,
              "created_at": now.isoformat(), "environment": environment(), **payload}
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / f"{result['id']}.json"
    path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return path


# ---------- audio-video consistency (GRID) ----------

def _ffmpeg(*args) -> None:
    from app.research.avsync import FFMPEG

    subprocess.run([FFMPEG, "-y", "-hide_banner", "-loglevel", "error", *map(str, args)], check=True, timeout=120)


def grid_videos(root: Path, speakers: list[str], clips: int = 4) -> dict[str, Path]:
    """One genuine ~12 s video per speaker (clips joined, re-encoded once). Reads only the chosen files."""
    from app.research.voice_eval import RangeFile

    out = {}
    for speaker in speakers:
        folder = root / speaker
        joined = folder / f"{speaker}_joined.mp4"
        if not joined.exists():
            archive = zipfile.ZipFile(io.BufferedReader(RangeFile(GRID_URL.format(s=speaker)), buffer_size=1 << 20))
            names = sorted(n for n in archive.namelist() if n.endswith(".mpg") and "__MACOSX" not in n)[:clips]
            folder.mkdir(parents=True, exist_ok=True)
            for n in names:
                (folder / Path(n).name).write_bytes(archive.read(n))
            listing = folder / "list.txt"
            listing.write_text("".join(f"file '{Path(n).name}'\n" for n in names), encoding="utf-8")
            _ffmpeg("-f", "concat", "-safe", "0", "-i", listing, "-c:v", "mpeg4", "-q:v", "3",
                    "-c:a", "aac", "-ar", "44100", joined)
        out[speaker] = joined
    return out


def _variant(src: Path, dst: Path, shift: float = 0.0, audio_from: Path | None = None) -> Path:
    """shift > 0: audio delayed (comes later than the mouth); shift < 0: audio advanced."""
    if dst.exists():
        return dst
    dst.parent.mkdir(parents=True, exist_ok=True)
    audio = audio_from or src
    if shift > 0:
        _ffmpeg("-i", src, "-itsoffset", shift, "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
                "-c:a", "aac", "-shortest", dst)
    elif shift < 0:
        _ffmpeg("-i", src, "-ss", -shift, "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
                "-c:a", "aac", dst)
    else:
        _ffmpeg("-i", src, "-i", audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-shortest", dst)
    return dst


def study_avsync(speakers: list[str]) -> Path:
    from app.research import avsync
    from app.services.video_frame_extractor import inspect_video

    root = DATA / "grid_pilot"
    videos = grid_videos(root, speakers)
    conditions = [("aligned", 0.0, False), ("audio +0.5 s", 0.5, False), ("audio -0.5 s", -0.5, False),
                  ("audio +1.0 s", 1.0, False), ("audio -1.0 s", -1.0, False), ("other speaker's audio", 0.0, True)]
    rows = []
    for i, speaker in enumerate(speakers):
        other = videos[speakers[(i + 1) % len(speakers)]]
        for label, shift, swap in conditions:
            name = f"{speaker}_{label.replace(' ', '_').replace('+', 'p').replace('-', 'm').replace(chr(39), '')}.mp4"
            path = _variant(videos[speaker], root / "variants" / name, shift, other if swap else None)
            result = avsync.analyse(path, inspect_video(path), lambda d, t: None)
            m = result["measurements"]
            rows.append({"speaker": speaker, "condition": label, "true_shift_s": shift, "swapped_audio": swap,
                         "reading": result["reading"]["code"], "best_shift_s": m["best_shift_seconds"],
                         "r_zero": m["r_at_zero_shift"], "r_best": m["r_at_best_shift"],
                         "face_share": m["face_share"], "speech_share": m["speech_share"],
                         "flagged_ranges": len(result["suspicious"]), "seconds": result["seconds"]})
    flagged = {"POSSIBLE_OFFSET", "POSSIBLE_LOCAL_MISMATCH"}
    aligned = [r for r in rows if r["condition"] == "aligned"]
    shifted = [r for r in rows if r["true_shift_s"] and not r["swapped_audio"]]
    swapped = [r for r in rows if r["swapped_audio"]]
    summary = {
        "aligned_videos": len(aligned),
        "aligned_flagged": sum(r["reading"] in flagged for r in aligned),
        "aligned_no_mismatch": sum(r["reading"] == "NO_MISMATCH_FOUND" for r in aligned),
        "shifted_videos": len(shifted),
        "shifted_flagged": sum(r["reading"] in flagged for r in shifted),
        "shifted_offset_with_correct_direction": sum(
            r["reading"] == "POSSIBLE_OFFSET" and r["best_shift_s"] is not None
            and (r["best_shift_s"] > 0) == (r["true_shift_s"] > 0) for r in shifted),
        "shift_abs_error_s": [round(abs(r["best_shift_s"] - r["true_shift_s"]), 2) for r in shifted
                              if r["reading"] == "POSSIBLE_OFFSET"],
        "swapped_videos": len(swapped),
        "swapped_flagged_or_inconclusive": sum(r["reading"] in flagged | {"WEAK_COUPLING"} for r in swapped),
    }
    return _save("avsync", f"Lip-sync controlled offsets: GRID, {len(speakers)} speakers", {
        "dataset": {"source": "GRID audio-visual speech corpus (Cooke et al. 2006)", "licence": "CC BY 4.0",
                    "url": "https://zenodo.org/records/3625687", "speakers": speakers,
                    "videos": "4 genuine clips per speaker joined (~12 s), first files in sorted order"},
        "settings": {"conditions": [c[0] for c in conditions], "method_thresholds": "Phase 7 heuristics, unchanged"},
        "rows": rows, "summary": summary,
        "limitations": ["Very small sample (a few speakers, one studio setting); GRID is frontal, well lit and clean.",
                        "Shifts are synthetic edits of genuine videos; real lip-sync deepfakes were not tested."],
    })


# ---------- regions: controlled splices ----------

def _pairs(root: Path, count: int, seed: int):
    real = sorted((root / "real").glob("*"))
    fake = sorted((root / "ai").glob("*"))
    rng = random.Random(seed)
    rng.shuffle(real)
    rng.shuffle(fake)
    return list(zip(real, fake))[:count]


def _splice(host, donor):
    """A centred square of the donor (1/9 of the host area) pasted at a seeded position; returns image and box."""
    w, h = host.size
    side = int(min(w, h) / 3)
    piece = donor.resize((max(side, int(donor.width * side / donor.height)), side)) if donor.height < donor.width \
        else donor.resize((side, max(side, int(donor.height * side / donor.width))))
    left, top = (piece.width - side) // 2, (piece.height - side) // 2
    piece = piece.crop((left, top, left + side, top + side))
    rng = random.Random(f"{w}x{h}")
    x, y = rng.randrange(0, w - side + 1), rng.randrange(0, h - side + 1)
    out = host.copy()
    out.paste(piece, (x, y))
    return out, (x / w, y / h, (x + side) / w, (y + side) / h)


def _overlap(a, b) -> float:
    w = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    h = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    return w * h / ((b[2] - b[0]) * (b[3] - b[1]))


def study_regions(root: Path, count: int, detector: str = "univfd", density: str = "coarse") -> Path:
    from app.api.ai_image_analysis import load_rgb_image
    from app.research import explain, regions

    scorer = explain.production_scorer(detector)
    rows = []
    for host_path, donor_path in _pairs(root, count, SEED):
        host, _ = load_rgb_image(host_path.read_bytes())
        donor, _ = load_rgb_image(donor_path.read_bytes())
        spliced, box = _splice(host, donor)
        for kind, image in (("spliced", spliced), ("authentic", host)):
            scan = regions.scan(image, {detector: scorer}, density)
            patches = scan["patches"]
            top = max(patches, key=lambda p: p["scores"][detector])
            covering = [p for p in patches if _overlap(p["box"], box) >= 0.5]
            rows.append({"host": host_path.name, "donor": donor_path.name, "kind": kind,
                         "splice_box": [round(v, 4) for v in box] if kind == "spliced" else None,
                         "whole": round(scan["whole"][detector], 4),
                         "top_patch_score": round(top["scores"][detector], 4),
                         "top_patch_covers_splice": kind == "spliced" and _overlap(top["box"], box) >= 0.5,
                         "chance_rate": round(len(covering) / len(patches), 3) if kind == "spliced" else None,
                         "regional_signal": scan["findings"]["any_regional_signal"]})
    spliced = [r for r in rows if r["kind"] == "spliced"]
    authentic = [r for r in rows if r["kind"] == "authentic"]
    summary = {
        "spliced_images": len(spliced),
        "top_patch_covers_splice": sum(r["top_patch_covers_splice"] for r in spliced),
        "chance_expected": round(sum(r["chance_rate"] for r in spliced), 2),
        "regional_signal_spliced": sum(r["regional_signal"] for r in spliced),
        "regional_signal_authentic": sum(r["regional_signal"] for r in authentic),
        "authentic_images": len(authentic),
    }
    return _save("regions", f"Regional screening on controlled splices ({detector}, {density})", {
        "dataset": {"source": "Community Forensics CompEval pilot (CC BY-NC-SA 4.0)", "root": str(root),
                    "pairs": count, "selection_seed": SEED},
        "settings": {"detector": detector, "density": density, "splice": "square, 1/3 of the shorter side",
                     "hit": "top patch covers >= 50% of the splice", "threshold": regions.THRESHOLD},
        "rows": rows, "summary": summary,
        "limitations": ["Pasted squares are a simple, visible manipulation; real local edits are usually blended.",
                        "A pasted AI region may differ in resolution or compression, which a detector can react to."],
    })


# ---------- explainability: deletion test ----------

def study_xai(root: Path, count: int, detector: str = "univfd", grid: int = 5, k: int = 3) -> Path:
    from PIL import ImageFilter

    from app.api.ai_image_analysis import load_rgb_image
    from app.research import explain

    scorer = explain.production_scorer(detector)
    rng = random.Random(SEED)
    files = sorted((root / "ai").glob("*"))
    rng.shuffle(files)
    rows = []
    for path in files[:count]:
        image, _ = load_rgb_image(path.read_bytes())
        result = explain.explain(image, detector, "occlusion", grid, scorer=scorer)
        heat = result["heatmap"]
        cells = [(heat["values"][r][c], r, c) for r in range(heat["rows"]) for c in range(heat["cols"])]
        top = [(r, c) for _, r, c in sorted(cells, reverse=True)[:k]]
        rand = rng.sample([(r, c) for _, r, c in cells], k)
        blurred = image.filter(ImageFilter.GaussianBlur(radius=max(4, min(image.size) // 24)))
        l, t, rr, b = heat["box"]

        def masked(chosen):
            out = image.copy()
            for r, c in chosen:
                x0 = int((l + (rr - l) * c / heat["cols"]) * image.width)
                x1 = int((l + (rr - l) * (c + 1) / heat["cols"]) * image.width)
                y0 = int((t + (b - t) * r / heat["rows"]) * image.height)
                y1 = int((t + (b - t) * (r + 1) / heat["rows"]) * image.height)
                box = (max(0, x0), max(0, y0), min(image.width, x1), min(image.height, y1))
                if box[2] > box[0] and box[3] > box[1]:
                    out.paste(blurred.crop(box), box)
            return out

        base = result["ai_score"]
        top_score, rand_score = float(scorer(masked(top))), float(scorer(masked(rand)))
        rows.append({"file": path.name, "baseline": round(base, 4), "top_cells_score": round(top_score, 4),
                     "random_cells_score": round(rand_score, 4), "drop_top": round(base - top_score, 4),
                     "drop_random": round(base - rand_score, 4)})
    summary = {
        "images": len(rows),
        "top_drop_larger": sum(r["drop_top"] > r["drop_random"] for r in rows),
        "mean_drop_top": round(sum(r["drop_top"] for r in rows) / max(1, len(rows)), 4),
        "mean_drop_random": round(sum(r["drop_random"] for r in rows) / max(1, len(rows)), 4),
    }
    return _save("xai", f"Occlusion map deletion test ({detector}, {grid}x{grid}, top {k} cells)", {
        "dataset": {"source": "Community Forensics CompEval pilot, AI-generated images (CC BY-NC-SA 4.0)",
                    "root": str(root), "images": len(rows), "selection_seed": SEED},
        "settings": {"detector": detector, "grid": grid, "cells_removed": k, "removal": "Gaussian blur"},
        "rows": rows, "summary": summary,
        "limitations": ["A deletion test checks faithfulness to the model, not whether the regions are truly manipulated.",
                        "Small sample; blur can itself change detector scores."],
    })


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("study", choices=["avsync", "regions", "xai"])
    parser.add_argument("--speakers", type=int, default=3)
    parser.add_argument("--dataset-dir", type=Path, default=DATA / "commfor_pilot")
    parser.add_argument("--pairs", type=int, default=15)
    parser.add_argument("--images", type=int, default=10)
    parser.add_argument("--detector", default="detectra", choices=["detectra", "smaug", "univfd"])
    args = parser.parse_args()
    started = time.time()
    if args.study == "avsync":
        path = study_avsync([f"s{i}" for i in range(1, args.speakers + 1)])
    elif args.study == "regions":
        path = study_regions(args.dataset_dir, args.pairs, args.detector)
    else:
        path = study_xai(args.dataset_dir, args.images, args.detector)
    data = json.loads(path.read_text(encoding="utf-8"))
    print(json.dumps(data["summary"], indent=1))
    print(f"saved {path} ({time.time() - started:.0f} s)")


if __name__ == "__main__":
    main()
