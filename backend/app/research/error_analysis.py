"""R.E error analysis: which images a detector gets wrong, and whether its errors follow a dataset confound.

Reads a saved experiment (research_results/<id>.json) and the dataset it was run on; loads no model. Every sample's
recorded prediction is joined (by file name) to the dataset's provenance (sources.csv: generator, architecture,
real source) and to file facts measured one image at a time with the dataset audit's inspector (format,
resolution, JPEG quality, camera metadata).

Reported per method:
  * the false positives (real images called AI) and false negatives (AI images missed), most confident first, with
    their provenance and file facts; an error is "confident" when its score is >= 0.9 (FP) or <= 0.1 (FN);
  * error rates within each class broken down by property (the miss rate for AI images, the false-positive rate for
    real images), so a dependence on format or size *inside* a class is visible;
  * within-class tests: for each class and property, the two largest groups (>= 3 images each) are compared with
    Fisher's exact test (two-sided); p-values are Holm-adjusted across all tests of the method. With pilot-sized
    groups these tests have little power: a large p-value does not show the absence of an effect.

The dataset fingerprint is recomputed and compared with the one stored in the experiment, so an analysis of a
dataset that changed since the run is flagged.

CLI:  python -m app.research.error_analysis --result 20261220T212327Z-df46ce0d [--manifest path] [--no-save]
"""
from __future__ import annotations

import argparse
import json
import math
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

from app.research import dataset_audit, evaluate
from app.research.statistical import holm

SCHEMA_VERSION = 1
ANALYSES_DIR = evaluate.RESULTS_DIR / "error_analysis"
CONFIDENT_FP, CONFIDENT_FN = 0.9, 0.1
MIN_GROUP = 3
PROPERTIES = {
    "format": "File format",
    "resolution": "Resolution",
    "format_resolution": "Format and resolution",
    "jpeg_quality": "Estimated JPEG quality",
    "exif": "Camera metadata",
    "architecture": "Generator architecture (AI images)",
    "generator": "Generator (AI images)",
    "real_source": "Real image source (real images)",
}
CLASS_ONLY = {"architecture": "ai", "generator": "ai", "real_source": "real"}


def fisher_exact(a: int, b: int, c: int, d: int) -> float:
    """Two-sided Fisher exact p-value for the 2x2 table [[a, b], [c, d]] (sum of tables no more likely than this)."""
    row1, row2, col1, n = a + b, c + d, a + c, a + b + c + d

    def probability(x: int) -> float:
        return math.comb(row1, x) * math.comb(row2, col1 - x) / math.comb(n, col1)

    observed = probability(a)
    low, high = max(0, col1 - row2), min(row1, col1)
    return min(1.0, sum(p for x in range(low, high + 1) if (p := probability(x)) <= observed * (1 + 1e-9)))


def _facts(rows: list[dict], root: Path, metadata: dict) -> dict[str, dict]:
    """File facts and provenance per file name, measured one image at a time (no model)."""
    facts = {}
    for row in rows:
        path = Path(row["path"])
        meta = metadata.get(dataset_audit._key(path.relative_to(root).as_posix() if path.is_relative_to(root)
                                                else path.name)) or metadata.get(path.name.lower()) or {}
        info = dataset_audit.inspect_image(path) if path.is_file() else {"error": "file not found"}
        entry = {"generator": meta.get("generator"), "architecture": meta.get("architecture"),
                 "real_source": meta.get("real_source")}
        if "error" not in info:
            short = min(info["width"], info["height"])
            resolution = f"<{dataset_audit.SMALL_SIDE_PX} px" if short < dataset_audit.SMALL_SIDE_PX \
                else f">={dataset_audit.SMALL_SIDE_PX} px"
            entry.update(format=info["format"], resolution=resolution, format_resolution=f"{info['format']} {resolution}",
                         jpeg_quality=dataset_audit.quality_bucket(info["jpeg_quality"]),
                         exif="yes" if info["exif"] else "no", width=info["width"], height=info["height"])
        facts[path.name] = entry
    return facts


def _methods(samples: list[dict]) -> list[str]:
    names = []
    for sample in samples:
        for key, value in sample.items():
            if isinstance(value, dict) and "prediction" in value and key not in names:
                names.append(key)
    return names


def _case(sample: dict, method: str, facts: dict) -> dict:
    answer = sample[method]
    score = answer.get("score")
    kind = "false_positive" if sample["label"] == "real" else "false_negative"
    confident = score is not None and (score >= CONFIDENT_FP if kind == "false_positive" else score <= CONFIDENT_FN)
    return {"file": sample["file"], "label": sample["label"], "kind": kind, "score": score, "confident": confident,
            **{k: v for k, v in facts.get(sample["file"], {}).items()
               if v is not None and CLASS_ONLY.get(k, sample["label"]) == sample["label"]}}


def analyse_method(samples: list[dict], method: str, facts: dict) -> dict:
    decided = [s for s in samples if (s.get(method) or {}).get("prediction") in ("ai", "real")]
    wrong = [s for s in decided if s[method]["prediction"] != s["label"]]
    cases = sorted((_case(s, method, facts) for s in wrong),
                   key=lambda c: -abs((c["score"] if c["score"] is not None else 0.5) - 0.5))

    breakdown, tests = {}, []
    for prop, title in PROPERTIES.items():
        groups: dict[str, dict[str, list[int]]] = defaultdict(lambda: defaultdict(lambda: [0, 0]))  # label -> value
        for s in decided:
            if CLASS_ONLY.get(prop, s["label"]) != s["label"]:
                continue
            value = facts.get(s["file"], {}).get(prop)
            if value is None:
                continue
            cell = groups[s["label"]][value]
            cell[0] += 1
            cell[1] += s[method]["prediction"] != s["label"]
        if not groups:
            continue
        breakdown[prop] = {"title": title, "classes": {
            label: [{"value": v, "images": n, "errors": e, "error_rate": round(e / n, 3)}
                    for v, (n, e) in sorted(values.items(), key=lambda kv: (-kv[1][0], kv[0]))]
            for label, values in sorted(groups.items())}}
        for label, rows in breakdown[prop]["classes"].items():
            big = [r for r in rows if r["images"] >= MIN_GROUP][:2]
            if len(big) == 2:
                first, second = big
                tests.append({"property": prop, "class": label, "a": first["value"], "b": second["value"],
                              "a_errors": f"{first['errors']}/{first['images']}",
                              "b_errors": f"{second['errors']}/{second['images']}",
                              "p_value": fisher_exact(first["errors"], first["images"] - first["errors"],
                                                      second["errors"], second["images"] - second["errors"])})
    adjusted = holm({str(i): t["p_value"] for i, t in enumerate(tests)}) if tests else {}
    for i, test in enumerate(tests):
        test["p_value"] = round(test["p_value"], 4)
        test["p_value_holm"] = round(adjusted[str(i)], 4)

    by_label = defaultdict(lambda: [0, 0])
    for s in decided:
        by_label[s["label"]][0] += 1
        by_label[s["label"]][1] += s[method]["prediction"] != s["label"]
    return {
        "decided": len(decided), "abstained": len(samples) - len(decided), "errors": len(wrong),
        "false_positives": sum(c["kind"] == "false_positive" for c in cases),
        "false_negatives": sum(c["kind"] == "false_negative" for c in cases),
        "confident_errors": sum(c["confident"] for c in cases),
        "error_rate_by_class": {label: {"images": n, "errors": e, "error_rate": round(e / n, 3)}
                                for label, (n, e) in sorted(by_label.items())},
        "cases": cases, "breakdown": breakdown, "within_class_tests": tests,
    }


def analyse(result: dict, rows: list[dict], root: Path, metadata: dict | None = None) -> dict:
    facts = _facts(rows, root, metadata or {})
    stored = (result.get("dataset") or {}).get("fingerprint_sha256")
    current = evaluate.dataset_fingerprint(rows, root)
    samples = result.get("samples") or []
    unmatched = sorted({s["file"] for s in samples} - set(facts))
    methods = {m: analyse_method(samples, m, facts) for m in _methods(samples)}
    notes = [
        "Errors are counted from the predictions recorded in the experiment; no model was run.",
        "Within-class tests compare the two largest groups of a property (>= 3 images each) with Fisher's exact "
        "test; p-values are Holm-adjusted per method. Pilot-sized groups give these tests little power.",
        "Error rates inside a class show whether a detector's mistakes depend on a property; they do not show why.",
    ]
    if stored and stored != current:
        notes.insert(0, "WARNING: the dataset fingerprint differs from the one stored in the experiment: the files "
                        "changed after the run, so the joined file facts may not describe the analysed images.")
    return {
        "schema_version": SCHEMA_VERSION,
        "id": f"{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}-{uuid.uuid4().hex[:8]}",
        "kind": "error_analysis",
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "experiment": {"id": result.get("id"), "name": result.get("name"), "modality": result.get("modality") or "image"},
        "dataset": {"name": root.name, "fingerprint_matches": stored == current if stored else None,
                    "unmatched_samples": unmatched},
        "settings": {"confident_false_positive_score": CONFIDENT_FP, "confident_false_negative_score": CONFIDENT_FN,
                     "min_group": MIN_GROUP},
        "methods": methods,
        "notes": notes,
    }


def save(report: dict, directory: Path | None = None) -> Path:
    directory = directory or ANALYSES_DIR
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{report['id']}.json"
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return path


def main(argv=None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--result", required=True, help="experiment id (research_results/<id>.json) or a path")
    parser.add_argument("--manifest", type=Path, help="dataset manifest (default: the one recorded in the experiment)")
    parser.add_argument("--no-save", action="store_true")
    args = parser.parse_args(argv)

    path = Path(args.result)
    if not path.is_file():
        path = evaluate.RESULTS_DIR / f"{args.result}.json"
    result = json.loads(path.read_text(encoding="utf-8"))
    if (result.get("modality") or "image") != "image":
        raise SystemExit("Error analysis joins image file facts; only image experiments are supported.")
    manifest = (args.manifest or Path((result.get("dataset") or {}).get("source", ""))).resolve()
    if manifest.suffix.lower() != ".csv" or not manifest.is_file():
        raise SystemExit(f"Dataset manifest not found ({manifest}); pass --manifest.")
    rows = evaluate.read_manifest(manifest)
    report = analyse(result, rows, manifest.parent, dataset_audit.read_metadata(manifest, manifest.parent / "sources.csv"))
    for name, m in report["methods"].items():
        print(f"{name}: {m['errors']} errors of {m['decided']} ({m['false_positives']} FP, {m['false_negatives']} FN, "
              f"{m['confident_errors']} confident)")
        for t in m["within_class_tests"]:
            print(f"  {t['class']} by {t['property']}: {t['a']} {t['a_errors']} vs {t['b']} {t['b_errors']} "
                  f"(Fisher p {t['p_value']}, Holm {t['p_value_holm']})")
    print("fingerprint matches:", report["dataset"]["fingerprint_matches"])
    if not args.no_save:
        print("saved", save(report))


if __name__ == "__main__":
    main()
