"""Run a labelled-dataset experiment (offline, command line only).

    python -m app.research.evaluate --manifest E:/data/manifest.csv [--limit 50] [--name "pilot"]
    python -m app.research.evaluate --dataset-dir E:/data/benchmark [--limit 50] [--name "pilot"]
    python -m app.research.evaluate --dataset-dir E:/data/benchmark --limit 20 --robustness quick
    python -m app.research.evaluate --manifest m.csv --cache E:/cache --only smaug   (one model per process; then
        run once more with --cache and without --only to build the experiment from the cached answers)


A dataset is either a CSV manifest with columns `path,label` (label `ai` or `real`; relative paths are resolved next
to the manifest) or a folder with subfolders for each class: `real/` (or `authentic/`) and `ai/` (or `fake/`,
`ai-generated/`); images in them are used in sorted order, alternating classes when --limit is given.
The result records the dataset fingerprint, model ids and revisions, decision thresholds and the software
environment, so the experiment can be repeated. Each image is analysed by Detectra-OpenFake, Smaug and UnivFD individually, using the same production
model code (read-only), and by the production majority vote. Experimental fusion methods (fusion.py) are computed
from the recorded detector probabilities without extra inference. With --robustness every image is also analysed
after each selected degradation (robustness.py; in memory only, the files are never modified). Results are written to backend/research_results/ as
JSON. This loads the large models: run it only when the machine has enough free memory, and start small (--limit).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sys
import platform
import re
import time
import uuid
from importlib import metadata
from itertools import zip_longest
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from app.research import fusion, robustness, statistical
from app.research.metrics import LABELS, binary_metrics

RESULTS_DIR = Path(__file__).resolve().parents[2] / "research_results"
BASE_METHODS = ("detectra", "smaug", "univfd", "majority_vote")
METHODS = BASE_METHODS + fusion.FUSION_METHODS
RESULT_ID = re.compile(r"^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}$")
IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}
CLASS_DIRS = {"real": "real", "authentic": "real", "ai": "ai", "fake": "ai", "ai-generated": "ai", "ai_generated": "ai"}


def read_manifest(manifest: Path, limit: int | None = None) -> list[dict]:
    rows = []
    with manifest.open(newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            label = (row.get("label") or "").strip().lower()
            path = (row.get("path") or "").strip()
            if label not in LABELS or not path:
                raise ValueError(f"bad manifest row: {row!r} (need path and label ai|real)")
            file = Path(path)
            rows.append({"path": file if file.is_absolute() else manifest.parent / file, "label": label})
            if limit and len(rows) >= limit:
                break
    if not rows:
        raise ValueError("the manifest has no rows")
    return rows


def read_dataset_dir(root: Path, limit: int | None = None) -> list[dict]:
    """Labelled folders (real/ and ai/, see the module docstring). With a limit the classes alternate (balanced)."""
    by_class: dict[str, list[Path]] = {"real": [], "ai": []}
    for child in sorted(p for p in root.iterdir() if p.is_dir()):
        label = CLASS_DIRS.get(child.name.lower())
        if label:
            by_class[label] += sorted(f for f in child.rglob("*") if f.is_file() and f.suffix.lower() in IMAGE_TYPES)
    if not by_class["real"] or not by_class["ai"]:
        raise ValueError(f"{root} needs images in both a real/ (or authentic/) and an ai/ (or fake/) subfolder")
    rows = []
    for pair in zip_longest(by_class["real"], by_class["ai"]):
        for label, path in zip(("real", "ai"), pair):
            if path is not None and (not limit or len(rows) < limit):
                rows.append({"path": path, "label": label})
    return rows


def dataset_fingerprint(rows: list[dict], root: Path | None = None) -> str:
    """SHA-256 over (relative path, label, file size) of every sample: changes when the dataset changes."""
    digest = hashlib.sha256()
    for row in sorted(rows, key=lambda r: str(r["path"])):
        path = Path(row["path"])
        rel = path.relative_to(root).as_posix() if root and path.is_relative_to(root) else path.name
        size = path.stat().st_size if path.exists() else -1
        digest.update(f"{rel}|{row['label']}|{size}\n".encode())
    return digest.hexdigest()


def _hf_revision(model_id: str) -> str | None:
    """Revision (commit hash) of the locally cached Hugging Face snapshot, read from the cache without loading it."""
    try:
        from huggingface_hub.constants import HF_HUB_CACHE

        ref = Path(HF_HUB_CACHE) / f"models--{model_id.replace('/', '--')}" / "refs" / "main"
        return ref.read_text(encoding="utf-8").strip() if ref.exists() else None
    except Exception:
        return None


def _file_sha256(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def production_model_details() -> dict:
    """Model ids, versions and thresholds as used by production (constants only; no model is loaded)."""
    from app.services import ai_image_detector as detectra
    from app.services import smaug_image_detector as smaug
    from app.services import univfd_image_detector as univfd

    return {
        "detectra": {"name": detectra.MODEL_NAME, "model_id": detectra.MODEL_ID, "revision": _hf_revision(detectra.MODEL_ID),
                     "threshold": detectra.AI_THRESHOLD, "rule": "AI probability >= threshold -> AI-generated"},
        "smaug": {"name": "Smaug", "model_id": smaug.MODEL_ID, "revision": _hf_revision(smaug.MODEL_ID),
                  "threshold": smaug.AI_THRESHOLD, "rule": "AI probability >= threshold -> AI-generated"},
        "univfd": {"name": "UnivFD", "model_id": univfd.BACKBONE, "revision": None,
                   "weights_sha256": _file_sha256(univfd.CHECKPOINT_PATH),
                   "threshold": univfd.AI_THRESHOLD, "rule": "AI probability >= threshold -> AI-generated"},
        "majority_vote": {"name": "Majority vote", "rule": "at least 2 of the 3 detectors agree; otherwise inconclusive"},
    }


def environment() -> dict:
    """Software versions (package metadata only, nothing heavy is imported)."""
    versions = {}
    for package in ("torch", "transformers", "open_clip_torch", "pillow"):
        try:
            versions[package] = metadata.version(package)
        except metadata.PackageNotFoundError:
            versions[package] = None
    return {"python": platform.python_version(), "platform": platform.platform(terse=True), "packages": versions}


def _to_label(prediction: str | None) -> str:
    from app.services.ai_image_detector import LIKELY_AI, LIKELY_AUTHENTIC

    return {LIKELY_AI: "ai", LIKELY_AUTHENTIC: "real"}.get(prediction or "", "abstain")


def production_detectors() -> dict[str, Callable]:
    """The production detector calls, imported lazily so tests never load models."""
    from app.api import ai_image_analysis as prod
    from app.services import ai_image_detector

    def detectra(image):
        try:
            return {"status": "success", **ai_image_detector.get_detector().analyse(image)}
        except Exception as error:  # an unavailable model counts as an abstention
            return {"status": "error", "error": str(error)}

    return {"detectra": detectra, "smaug": prod.run_smaug, "univfd": prod.run_univfd, "vote": prod.get_consensus_prediction}


def cache_key(image) -> str:
    """Identifies an image by its exact pixels (so each transformed copy has its own key)."""
    return hashlib.sha256(f"{image.size}{image.mode}".encode() + image.tobytes()).hexdigest()


def model_versions(models: dict) -> dict[str, str]:
    """'model_id@revision-or-weights-hash' per detector, stored with every cached answer."""
    return {k: f"{m.get('model_id')}@{m.get('revision') or m.get('weights_sha256')}" for k, m in models.items()
            if k in fusion.DETECTORS}


def cached_detectors(detectors: dict[str, Callable], cache_dir: Path, only: set[str] | None = None,
                     versions: dict[str, str] | None = None) -> dict[str, Callable]:
    """Wraps each detector with an on-disk answer cache keyed by the image pixels (so transformed images get their
    own entries). With `only`, the other detectors are not called and report "not run in this pass"; running one
    detector per process and then all from the cache lets a low-memory machine evaluate every model. Only the
    fields the vote and metrics use are stored, with the time the original call took."""
    cache_dir.mkdir(parents=True, exist_ok=True)

    def wrap(name, fn):
        def call(image):
            path = cache_dir / name / f"{cache_key(image)}.json"
            if path.exists():
                answer = json.loads(path.read_text(encoding="utf-8"))
                # An answer from another model version, or with no recorded version, is never reused: recomputed.
                if not (versions and versions.get(name)) or answer.get("_model") == versions[name]:
                    return answer
            if only is not None and name not in only:
                return {"status": "error", "error": "not run in this pass"}
            started = time.perf_counter()
            raw = fn(image)
            answer = {k: raw.get(k) for k in ("status", "prediction", "ai_score", "error") if k in raw}
            answer["_ms"] = round((time.perf_counter() - started) * 1000, 2)
            if versions and versions.get(name):
                answer["_model"] = versions[name]
            if answer.get("status", "success") == "success":  # failures (e.g. low memory) are retried next pass
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(answer), encoding="utf-8")
            return answer
        return call

    return {**{k: wrap(k, v) for k, v in detectors.items() if k != "vote"}, "vote": detectors["vote"]}


def verify_cache(rows, cache_dir: Path, transforms, seed: int, load_image, versions: dict[str, str],
                 spot: dict[str, Callable] | None = None, spot_count: int = 5) -> dict:
    """Checks the cache against the exact expected inputs: every image and every transformed copy (recomputed
    pixel keys), per detector: present, missing, unexpected extra files, and the model versions recorded.
    `spot` re-runs the given (loadable) detectors on a few cached inputs and compares the scores."""
    expected, inputs = [], {}
    for index, row in enumerate(rows):
        image = load_image(row["path"])
        for variant in [image] + [robustness.apply(t, image, seed=seed, index=index) for t in transforms or []]:
            key = cache_key(variant)
            expected.append(key)
            if len(inputs) < spot_count:
                inputs[key] = variant
    want = set(expected)
    report = {"expected": len(expected), "unique_expected": len(want), "detectors": {}}
    for name in fusion.DETECTORS:
        folder = cache_dir / name
        have = {p.stem for p in folder.glob("*.json")} if folder.is_dir() else set()
        models: dict[str, int] = {}
        for key in have & want:
            tag = json.loads((folder / f"{key}.json").read_text(encoding="utf-8")).get("_model") or "unrecorded"
            models[tag] = models.get(tag, 0) + 1
        current = models.get(versions.get(name), 0) if versions.get(name) else 0
        report["detectors"][name] = {"present": len(have & want), "missing": len(want - have),
                                     "current": current, "untrusted": len(have & want) - current,
                                     "complete": current == len(want),
                                     "unexpected": len(have - want), "models": models,
                                     "current_model": versions.get(name)}
    for name, fn in (spot or {}).items():
        diffs = []
        for key, image in inputs.items():
            path = cache_dir / name / f"{key}.json"
            if path.exists():
                cached = json.loads(path.read_text(encoding="utf-8"))
                fresh = fn(image)
                diffs.append(abs(float(cached["ai_score"]) - float(fresh["ai_score"])))
        worst = max(diffs) if diffs else None
        report["detectors"][name]["spot_check"] = {"compared": len(diffs), "max_abs_score_diff": worst,
                                                   "passed": bool(diffs) and worst <= 1e-6}
    return report


def _score(raw: dict) -> float | None:
    """The detector's AI probability (0..1), or None if it did not answer."""
    value = raw.get("ai_score") if raw.get("status", "success") == "success" else None
    return float(value) if isinstance(value, (int, float)) and 0.0 <= value <= 1.0 else None


def analyse(image, detectors: dict[str, Callable]) -> dict:
    """One image through the three detectors and the production vote: prediction, AI probability and time."""
    entry, raw = {}, {}
    for method in fusion.DETECTORS:
        started = time.perf_counter()
        raw[method] = detectors[method](image)
        ok = raw[method].get("status", "success") == "success"
        measured = (time.perf_counter() - started) * 1000
        entry[method] = {
            "prediction": _to_label(raw[method].get("prediction")) if ok else "abstain",
            "score": _score(raw[method]),
            "ms": round(raw[method].get("_ms", measured), 2),  # _ms: time recorded when a cached answer was made
        }
    vote = detectors["vote"](raw["detectra"], raw["smaug"], raw["univfd"])
    entry["majority_vote"] = {"prediction": _to_label(vote), "ms": round(sum(entry[m]["ms"] for m in fusion.DETECTORS), 2)}
    return entry


def _add_fusion(entries: list[dict], adaptive: fusion.AdaptiveFusion) -> None:
    for entry, fused, probabilities in zip(entries, fusion.fuse(entries, adaptive), fusion.fused_scores(entries, adaptive)):
        for method, prediction in fused.items():
            entry[method] = {"prediction": prediction, "ms": entry["majority_vote"]["ms"]}
            if method in probabilities:  # fused AI probability, for ROC/PR and calibration
                entry[method]["score"] = probabilities[method]


def _metrics(entries: list[dict]) -> dict:
    truths = [e["label"] for e in entries]
    return {
        method: binary_metrics(truths, [e[method]["prediction"] for e in entries], [e[method]["ms"] for e in entries])
        for method in METHODS
    }


def run_robustness(rows, samples, detectors, load_image, adaptive, transforms, seed) -> dict:
    """Re-runs every image after each transform and compares with the original answers (`samples`)."""
    original_metrics = _metrics(samples)
    results = {}
    for transform in transforms:
        entries = []
        for index, row in enumerate(rows):
            image = robustness.apply(transform, load_image(row["path"]), seed=seed, index=index)
            entries.append({"label": row["label"], **analyse(image, detectors)})
        _add_fusion(entries, adaptive)  # learned weights come from the original images (same folds)
        metrics = _metrics(entries)
        results[transform.key] = {
            "metrics": metrics,
            "degradation": {m: robustness.degradation(original_metrics[m], metrics[m]) for m in METHODS},
            "prediction_change_rate": {
                m: robustness.prediction_change_rate([s[m]["prediction"] for s in samples], [e[m]["prediction"] for e in entries])
                for m in METHODS
            },
            "mean_abs_score_shift": {
                m: robustness.mean_abs_shift([s[m]["score"] for s in samples], [e[m]["score"] for e in entries])
                for m in fusion.DETECTORS
            },
        }
    return {**robustness.settings(transforms, seed), "results": results}


def run_experiment(
    rows: list[dict],
    detectors: dict[str, Callable],
    load_image: Callable,
    name: str = "",
    *,
    dataset: dict | None = None,
    models: dict | None = None,
    env: dict | None = None,
    mock: bool = False,
    transforms: list | None = None,
    seed: int = fusion.DEFAULT_SEED,
) -> dict:
    """Runs every detector on every row. `mock=True` marks results made with stand-in detectors (tests/demos only).
    `transforms` (robustness.Transform list) adds the robustness comparison."""
    samples = []
    for row in rows:
        entry = {"file": Path(row["path"]).name, "label": row["label"]}
        entry.update(analyse(load_image(row["path"]), detectors))
        samples.append(entry)
    adaptive = fusion.AdaptiveFusion(samples, seed)
    _add_fusion(samples, adaptive)

    truths = [s["label"] for s in samples]
    now = datetime.now(timezone.utc)
    result = {
        "id": f"{now:%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:8]}",
        "name": name or "Unnamed experiment",
        "created_at": now.isoformat(),
        "mock": bool(mock),
        "dataset": {**(dataset or {}), "samples": len(samples), "ai": truths.count("ai"), "real": truths.count("real")},
        "models": models or {},
        "environment": env or {},
        "positive_class": "ai",
        "metrics": _metrics(samples),
        "fusion": fusion.describe(adaptive),
        "statistics": statistical.experiment_statistics(samples, list(METHODS), seed=seed),
        "samples": samples,
    }
    if transforms:
        result["robustness"] = run_robustness(rows, samples, detectors, load_image, adaptive, transforms, seed)
    _mark_incomplete(result)
    return result


def _mark_incomplete(result: dict) -> None:
    """A detector that answered for no image (e.g. not loadable for lack of memory) is reported as not run, and the
    majority vote and fusion methods, which need all three, are removed instead of being shown with fewer inputs."""
    missing = [d for d in fusion.DETECTORS if not result["metrics"][d].get("coverage")]
    if not missing:
        return
    drop = set(missing) | {"majority_vote", *fusion.FUSION_METHODS}
    keep = lambda table: {k: v for k, v in table.items() if k not in drop}  # noqa: E731
    result["metrics"] = keep(result["metrics"])
    result.pop("fusion", None)
    result["samples"] = [keep(s) | {"file": s["file"], "label": s["label"]} for s in result["samples"]]
    if result.get("statistics"):  # recomputed for the methods that ran (McNemar pairs and Holm adjustment change)
        result["statistics"] = statistical.experiment_statistics(
            result["samples"], list(result["metrics"]), seed=result["statistics"]["seed"],
            resamples=result["statistics"]["resamples"])
    for entry in (result.get("robustness") or {}).get("results", {}).values():
        for field in ("metrics", "degradation", "prediction_change_rate", "mean_abs_score_shift"):
            entry[field] = keep(entry[field])
    result["incomplete"] = {
        "not_run": missing,
        "reason": "These detectors gave no answer for any image (on the test machine they could not be loaded within "
                  "the free-memory safeguard). The production majority vote and the fusion methods need all three "
                  "detectors, so they are not reported for this experiment.",
    }


def save(result: dict, directory: Path = RESULTS_DIR) -> Path:
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{result['id']}.json"
    path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return path


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--manifest", type=Path, help="CSV with columns path,label")
    source.add_argument("--dataset-dir", type=Path, help="folder with real/ and ai/ subfolders")
    parser.add_argument("--limit", type=int, default=None)
    parser.add_argument("--name", default="")
    parser.add_argument("--description", default="", help="where the images come from, licence, notes")
    parser.add_argument("--robustness", default=None, metavar="SET",
                        help="also test degraded copies: 'quick', 'all' or comma-separated keys "
                             f"({', '.join(robustness.BY_KEY)}); each transform repeats the full analysis")
    parser.add_argument("--seed", type=int, default=fusion.DEFAULT_SEED, help="seed for noise and cross-validation folds")
    parser.add_argument("--cache", type=Path, default=None, help="answer cache folder (lets each model run separately)")
    parser.add_argument("--only", default=None, help="with --cache: run only these detectors (comma list) and save nothing")
    parser.add_argument("--verify-cache", default=None, metavar="SPOT",
                        help="with --cache: check the cache against the expected inputs and model versions; SPOT is a "
                             "comma list of detectors to re-run on a few cached inputs ('none' for no re-run)")
    args = parser.parse_args()


    from app.api.ai_image_analysis import load_rgb_image

    def load_image(path):  # decoded exactly like production verification (orientation, transparency, limits)
        return load_rgb_image(Path(path).read_bytes())[0]

    if args.manifest:
        rows, root, kind = read_manifest(args.manifest, args.limit), args.manifest.parent, "manifest"
    else:
        rows, root, kind = read_dataset_dir(args.dataset_dir, args.limit), args.dataset_dir, "folders"
    dataset = {
        "source": str(args.manifest or args.dataset_dir), "format": kind, "description": args.description,
        "limit": args.limit, "fingerprint_sha256": dataset_fingerprint(rows, root),
    }
    transforms = robustness.select(args.robustness) if args.robustness else None
    models = production_model_details()
    versions = model_versions(models)
    if args.verify_cache:
        spot = {d: production_detectors()[d] for d in args.verify_cache.split(",") if d in fusion.DETECTORS}
        report = verify_cache(rows, args.cache, transforms, args.seed, load_image, versions, spot)
        report["ok"] = all(d["complete"] and d.get("spot_check", {}).get("passed", True) for d in report["detectors"].values())
        print(json.dumps(report, indent=1))
        sys.exit(0 if report["ok"] else 2)  # 2: answers missing, unversioned, from another version, or spot check failed
    detectors = production_detectors()
    if args.cache:
        detectors = cached_detectors(detectors, args.cache, set(args.only.split(",")) if args.only else None, versions)
    if args.only:  # a caching pass: fill the cache for these detectors, save no experiment
        for row in rows:
            image = load_image(row["path"])
            analyse(image, detectors)
            for transform in transforms or []:
                analyse(robustness.apply(transform, image, seed=args.seed, index=rows.index(row)), detectors)
        print(f"Cached {args.only} answers for {len(rows)} images in {args.cache}")
        return
    result = run_experiment(rows, detectors, load_image, args.name, dataset=dataset,
                            models=models, env=environment(), transforms=transforms, seed=args.seed)
    print(f"Saved {save(result)}")


if __name__ == "__main__":
    main()
