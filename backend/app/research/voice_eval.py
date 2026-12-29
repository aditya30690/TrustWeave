"""Voice pilot evaluation of the production VoiceGuard (AASIST) detector (command line only).

    python -m app.research.voice_eval fetch --out E:/TrustWave/datasets/itw_pilot --per-class 20
    python -m app.research.voice_eval run --dataset-dir E:/TrustWave/datasets/itw_pilot --name "Voice pilot"

fetch: reads only the chosen clips of the public "In-the-Wild" audio deepfake dataset (Mueller et al., 2022,
"Does Audio Deepfake Detection Generalize?", https://huggingface.co/datasets/mueller91/In-The-Wild, CC BY-SA 4.0) with
HTTP range requests on its zip, so the 8 GB archive is never downloaded. Clips are picked with a fixed seed, at most one
per speaker and class, so the pilot spans many speakers. VoiceGuard was trained on ASVspoof 2019 LA, a different corpus,
so this is an out-of-domain test (no train/test overlap).

run: converts each clip exactly like production voice verification (first 4.04 s, mono 16 kHz WAV) and sends it to
the production VoiceGuard worker, unchanged (its own decision rule). Results go to backend/research_results/ with
the same metrics as the image experiments (positive class = spoof).
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import random
import tempfile
import time
import urllib.request
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from app.research.evaluate import RESULTS_DIR, dataset_fingerprint, environment, save
from app.research.metrics import binary_metrics
from app.research.model_cards import installed_versions
from app.research.statistical import experiment_statistics

URL = "https://huggingface.co/datasets/mueller91/In-The-Wild/resolve/main/release_in_the_wild.zip"
SEED = 20261221


class RangeFile(io.RawIOBase):
    """A read-only, seekable view of a remote file using HTTP range requests (enough for zipfile)."""

    def __init__(self, url: str):
        self.url, self.pos, self.fetched = url, 0, 0
        request = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "research-pilot-fetch"})
        with urllib.request.urlopen(request, timeout=60) as response:
            self.size = int(response.headers["Content-Length"])

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = {0: offset, 1: self.pos + offset, 2: self.size + offset}[whence]
        return self.pos

    def readinto(self, buffer):
        if self.pos >= self.size:
            return 0
        end = min(self.size, self.pos + len(buffer)) - 1
        request = urllib.request.Request(self.url, headers={"Range": f"bytes={self.pos}-{end}",
                                                            "User-Agent": "research-pilot-fetch"})
        with urllib.request.urlopen(request, timeout=120) as response:
            data = response.read()
        buffer[:len(data)] = data
        self.pos += len(data)
        self.fetched += len(data)
        return len(data)


def fetch(out: Path, per_class: int, seed: int = SEED) -> list[dict]:
    remote = RangeFile(URL)
    archive = zipfile.ZipFile(io.BufferedReader(remote, buffer_size=1 << 20))
    names = {Path(n).name: n for n in archive.namelist()}
    meta = archive.read(names["meta.csv"]).decode("utf-8")
    rows = list(csv.DictReader(io.StringIO(meta)))
    rng = random.Random(seed)
    rng.shuffle(rows)
    picked, used = [], set()
    for row in rows:
        label = "spoof" if row["label"].strip().lower() == "spoof" else "real"
        key = (label, row["speaker"])
        if key in used or sum(p["label"] == label for p in picked) >= per_class or row["file"] not in names:
            continue
        used.add(key)
        target = out / label / row["file"]
        target.parent.mkdir(parents=True, exist_ok=True)
        if not target.exists():
            target.write_bytes(archive.read(names[row["file"]]))
        picked.append({"path": f"{label}/{row['file']}", "label": label, "speaker": row["speaker"],
                       "original_label": row["label"]})
        if len(picked) >= 2 * per_class:
            break
    picked.sort(key=lambda r: r["path"])
    with (out / "sources.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(picked[0]))
        writer.writeheader()
        writer.writerows(picked)
    (out / "README.txt").write_text(
        "Pilot sample of the In-the-Wild audio deepfake dataset (Mueller et al., 2022), CC BY-SA 4.0,\n"
        f"{URL}\nSeed {seed}; one clip per speaker and class; labels from meta.csv (bona-fide -> real, spoof).\n",
        encoding="utf-8")
    print(f"{len(picked)} clips written; {remote.fetched / 1e6:.1f} MB transferred of {remote.size / 1e9:.1f} GB")
    return picked


def read_rows(root: Path) -> list[dict]:
    rows = [{"path": str(p), "label": label} for label in ("spoof", "real") for p in sorted((root / label).glob("*.wav"))]
    spoof = [r for r in rows if r["label"] == "spoof"]
    real = [r for r in rows if r["label"] == "real"]
    return [r for pair in zip(spoof, real) for r in pair]  # balanced, alternating


def run(rows: list[dict], analyse, name: str, dataset: dict, models: dict) -> dict:
    from app.api.voice_analysis import convert_audio

    samples = []
    with tempfile.TemporaryDirectory(dir=RESULTS_DIR.parent / "tmp") as folder:
        for row in rows:
            wav = Path(folder) / "clip.wav"
            started = time.perf_counter()
            convert_audio(Path(row["path"]), wav)
            out = analyse(str(wav))
            ms = (time.perf_counter() - started) * 1000
            pred = "ai" if out["prediction"].upper() == "SPOOF" else "real"
            samples.append({"file": Path(row["path"]).name, "label": "ai" if row["label"] == "spoof" else "real",
                            "voiceguard": {"prediction": pred, "score": round(float(out["spoof_score"]), 6),
                                           "ms": round(ms, 1)}})
    truths = [s["label"] for s in samples]
    now = datetime.now(timezone.utc)
    return {
        "id": f"{now:%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:8]}",
        "name": name, "created_at": now.isoformat(), "mock": False, "modality": "voice",
        "methods": ["voiceguard"], "positive_class": "ai",
        "positive_class_note": "ai = spoofed (synthetic) speech, real = bona fide speech",
        "dataset": {**dataset, "samples": len(samples), "ai": truths.count("ai"), "real": truths.count("real")},
        "models": models, "environment": environment(),
        "metrics": {"voiceguard": binary_metrics(truths, [s["voiceguard"]["prediction"] for s in samples],
                                                 [s["voiceguard"]["ms"] for s in samples])},
        "statistics": experiment_statistics(samples, ["voiceguard"]),
        "samples": samples,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    f = sub.add_parser("fetch")
    f.add_argument("--out", type=Path, required=True)
    f.add_argument("--per-class", type=int, default=20)
    r = sub.add_parser("run")
    r.add_argument("--dataset-dir", type=Path, required=True)
    r.add_argument("--name", default="Voice pilot")
    r.add_argument("--description", default="In-the-Wild (Mueller et al. 2022), CC BY-SA 4.0; seeded pilot sample.")
    args = parser.parse_args()
    if args.command == "fetch":
        fetch(args.out, args.per_class)
        return
    from app.core.config import get_settings

    settings = get_settings()
    from app.services.voiceguard_client import VoiceGuardClient

    rows = read_rows(args.dataset_dir)
    client = VoiceGuardClient(python_exe=settings.voiceguard_python, worker_dir=settings.voiceguard_dir)
    try:
        result = run(rows, client.analyze, args.name,
                     {"source": str(args.dataset_dir), "description": args.description,
                      "format": "folder", "fingerprint_sha256": dataset_fingerprint(rows, args.dataset_dir)},
                     {"voiceguard": {"name": "VoiceGuard (AASIST)", "model_id": "AASIST (ASVspoof 2019 LA)",
                                     "weights_sha256": installed_versions()["voiceguard"]["weights_sha256"],
                                     "threshold": "production worker decision rule (unchanged)"}})
    finally:
        client.close()
    print(json.dumps(result["metrics"], indent=1))
    print("saved", save(result))


if __name__ == "__main__":
    main()
