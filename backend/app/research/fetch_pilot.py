"""Download a small, balanced, reproducible pilot sample of a public labelled image benchmark (command line only).

    python -m app.research.fetch_pilot --out E:/TrustWave/datasets/commfor_pilot --per-class 30

Source: Community Forensics evaluation set (OwensLab/CommunityForensics-Eval, split CompEval, CC BY-NC-SA 4.0, used
here for non-commercial academic evaluation), read row by row through the public Hugging Face dataset viewer API, so
only the chosen images are downloaded. Rows are picked at seeded random offsets; at most `--per-generator` AI images
come from one generator and at most `--per-real-source` real images from one source (the set has three: LAION, RAISE, COCO), so the pilot is not dominated by one source.
Writes real/ and ai/ folders, a manifest.csv (path,label) for evaluate.py and sources.csv with each image's
provenance (row index, generator, real source, architecture, SHA-256). Existing files are never overwritten.
"""

from __future__ import annotations

import argparse
import base64
import csv
import hashlib
import json
import random
import time
import urllib.error
import urllib.request
from pathlib import Path

DATASET = "OwensLab/CommunityForensics-Eval"
SPLIT = "CompEval"
API = "https://datasets-server.huggingface.co/rows?dataset={d}&config=default&split={s}&offset={o}&length=1"
SEED = 20261221


def _row(offset: int) -> dict:
    url = API.format(d=DATASET.replace("/", "%2F"), s=SPLIT, o=offset)
    request = urllib.request.Request(url, headers={"User-Agent": "research-pilot-fetch"})
    for wait in (0, 15, 45, 90, 180):
        time.sleep(wait)
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = json.load(response)
            return data["rows"][0]["row"], data["num_rows_total"]
        except urllib.error.HTTPError as error:
            if error.code != 429:
                raise
    raise RuntimeError("The dataset API keeps rate-limiting; run the command again later (it resumes).")


def fetch(out: Path, per_class: int, per_generator: int, seed: int = SEED, max_tries: int = 600, per_real_source: int = 10) -> list[dict]:
    rng = random.Random(seed)
    cache_file = out / ".rows.json"  # metadata of rows already looked at (no image data), so a rerun resumes
    cache = json.loads(cache_file.read_text(encoding="utf-8")) if cache_file.exists() else {}
    total = cache.get("total") or _row(0)[1]
    cache["total"] = total
    picked: list[dict] = []
    seen: set[int] = set()
    counts = {"real": 0, "ai": 0}
    by_source: dict[tuple[str, str], int] = {}
    for _ in range(max_tries):
        if min(counts.values()) >= per_class:
            break
        offset = rng.randrange(total)
        if offset in seen:
            continue
        seen.add(offset)
        row = cache.get(str(offset))
        image_bytes = None
        if row is None:
            full, _ = _row(offset)
            image_bytes = base64.b64decode(full.pop("image_data"))
            row = cache[str(offset)] = full
            out.mkdir(parents=True, exist_ok=True)
            cache_file.write_text(json.dumps(cache), encoding="utf-8")
            time.sleep(1.0)  # gentle on the public API
        label = "ai" if str(row["label"]) == "1" else "real"
        key = (label, row["model_name"] if label == "ai" else row["real_source"] or "unknown")
        if counts[label] >= per_class or row.get("nsfw_flag") == "True" or by_source.get(key, 0) >= (per_generator if label == "ai" else per_real_source):
            continue
        ext = {"JPEG": ".jpg", "PNG": ".png", "WEBP": ".webp"}.get(row["format"], ".img")
        path = out / label / f"{label}_{offset:06d}{ext}"
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.exists():
            if image_bytes is None:  # cached row whose image was not kept: fetch it again
                image_bytes = base64.b64decode(_row(offset)[0]["image_data"])
            path.write_bytes(image_bytes)
        data = path.read_bytes()
        counts[label] += 1
        by_source[key] = by_source.get(key, 0) + 1
        picked.append({"path": f"{label}/{path.name}", "label": label, "row": offset, "generator": row["model_name"],
                       "architecture": row["architecture"], "real_source": row["real_source"],
                       "original_name": row["image_name"], "sha256": hashlib.sha256(data).hexdigest()})
    picked.sort(key=lambda r: r["path"])
    with (out / "manifest.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["path", "label"])
        writer.writerows([r["path"], r["label"]] for r in picked)
    with (out / "sources.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(picked[0]))
        writer.writeheader()
        writer.writerows(picked)
    (out / "README.txt").write_text(
        f"Pilot sample of {DATASET} ({SPLIT}), CC BY-NC-SA 4.0, https://huggingface.co/datasets/{DATASET}\n"
        f"Seed {seed}; {counts['real']} real + {counts['ai']} AI images; max {per_generator} per generator, {per_real_source} per real source.\n"
        "Non-commercial academic evaluation only. Provenance per image: sources.csv\n", encoding="utf-8")
    return picked


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--per-class", type=int, default=30)
    parser.add_argument("--per-generator", type=int, default=3)
    parser.add_argument("--per-real-source", type=int, default=10)
    parser.add_argument("--seed", type=int, default=SEED)
    args = parser.parse_args()
    rows = fetch(args.out, args.per_class, args.per_generator, args.seed, per_real_source=args.per_real_source)
    print(f"{len(rows)} images written to {args.out}")


if __name__ == "__main__":
    main()
