"""Statistical evaluation for the Research Lab: ranking, calibration, uncertainty and paired significance.

Pure Python (no numpy/scipy), deterministic, and computed only from answers already recorded in an experiment
(each sample's ground-truth label, each method's prediction and, where the method has one, its AI probability).
No model is loaded, nothing is fitted on the evaluated data, and a quantity that cannot be computed (for example
ROC-AUC with only one class present) is reported as None, never estimated. Definitions: docs/research/STATISTICS.md.

Positive class = "ai" (label 1); "real" = 0. Scores are AI probabilities in [0, 1].
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
import sys
from pathlib import Path
from typing import Callable

from app.research.metrics import LABELS, binary_metrics

DEFAULT_RESAMPLES = 2000
DEFAULT_SEED = 20261220  # same default as fusion.py / robustness.py
CONFIDENCE = 0.95
RELIABILITY_BINS = 10
THRESHOLD_METRICS = ("accuracy", "precision", "recall", "f1", "specificity")


# ---------------------------------------------------------------------------------------------------------------
# input handling
# ---------------------------------------------------------------------------------------------------------------

def _check_labels(truths: list[str]) -> None:
    for truth in truths:
        if truth not in LABELS:
            raise ValueError(f"unknown ground-truth label: {truth!r}")


def scored_pairs(truths: list[str], scores: list[float | None]) -> list[tuple[int, float]]:
    """(label 1/0, score) for every sample that has a score. Samples without one (the method abstained or had no
    probability) are left out; callers report how many were used."""
    if len(truths) != len(scores):
        raise ValueError("truths and scores must have the same length")
    _check_labels(truths)
    pairs = []
    for truth, score in zip(truths, scores):
        if score is None:
            continue
        score = float(score)
        if not 0.0 <= score <= 1.0 or math.isnan(score):
            raise ValueError(f"score outside [0, 1]: {score!r}")
        pairs.append((1 if truth == "ai" else 0, score))
    return pairs


def seed_for(seed: int, *parts: str) -> int:
    """A stable per-(method, metric) seed. Python's hash() is randomised per process, so it is not used."""
    digest = hashlib.sha256("|".join([str(seed), *parts]).encode()).digest()
    return int.from_bytes(digest[:8], "big")


# ---------------------------------------------------------------------------------------------------------------
# ranking metrics
# ---------------------------------------------------------------------------------------------------------------

def roc_auc(pairs: list[tuple[int, float]]) -> float | None:
    """Area under the ROC curve = probability that a random AI sample scores higher than a random real one (ties
    count 1/2); computed exactly from average ranks (Mann-Whitney U). None unless both classes are present."""
    positives = sum(y for y, _ in pairs)
    negatives = len(pairs) - positives
    if not positives or not negatives:
        return None
    order = sorted(range(len(pairs)), key=lambda i: pairs[i][1])
    ranks = [0.0] * len(pairs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and pairs[order[j + 1]][1] == pairs[order[i]][1]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2 + 1  # average rank of the tied group (1-based)
        i = j + 1
    rank_sum = sum(r for r, (y, _) in zip(ranks, pairs) if y)
    return (rank_sum - positives * (positives + 1) / 2) / (positives * negatives)


def _thresholds(pairs):
    """(threshold, tp, fp) after including every sample scoring >= threshold, from the highest score down."""
    ordered = sorted(pairs, key=lambda p: -p[1])
    tp = fp = 0
    out = []
    for index, (y, score) in enumerate(ordered):
        tp += y
        fp += 1 - y
        if index + 1 == len(ordered) or ordered[index + 1][1] != score:  # tied scores share one threshold
            out.append((score, tp, fp))
    return out


def roc_curve(pairs: list[tuple[int, float]]) -> list[dict] | None:
    """ROC points (false-positive rate, true-positive rate) for every distinct threshold, starting at (0, 0)."""
    positives = sum(y for y, _ in pairs)
    negatives = len(pairs) - positives
    if not positives or not negatives:
        return None
    points = [{"threshold": None, "fpr": 0.0, "tpr": 0.0}]
    points += [{"threshold": t, "fpr": fp / negatives, "tpr": tp / positives} for t, tp, fp in _thresholds(pairs)]
    return points


def average_precision(pairs: list[tuple[int, float]]) -> float | None:
    """PR-AUC as average precision: sum over thresholds of (recall gain) x precision, the step-wise estimator
    (no interpolation, which would overstate it). None unless both classes are present."""
    positives = sum(y for y, _ in pairs)
    if not positives or positives == len(pairs):
        return None
    total, previous_recall = 0.0, 0.0
    for _, tp, fp in _thresholds(pairs):
        recall = tp / positives
        total += (recall - previous_recall) * (tp / (tp + fp))
        previous_recall = recall
    return total


# ---------------------------------------------------------------------------------------------------------------
# calibration
# ---------------------------------------------------------------------------------------------------------------

def brier_score(pairs: list[tuple[int, float]]) -> float | None:
    """Mean squared difference between the AI probability and the outcome (0 = perfect; 0.25 = always 0.5)."""
    if not pairs:
        return None
    return sum((score - y) ** 2 for y, score in pairs) / len(pairs)


def reliability(pairs: list[tuple[int, float]], bins: int = RELIABILITY_BINS) -> dict:
    """Reliability-diagram data and calibration error for the AI probability.

    Equal-width bins [0, 0.1), [0.1, 0.2), ..., [0.9, 1.0] (the last includes 1.0). Per bin: sample count, mean
    predicted AI probability and observed AI fraction. ECE = sum over bins of (count / N) x |observed - predicted|;
    MCE = the largest such gap over non-empty bins. Empty bins are listed with count 0 and no values."""
    table = []
    for b in range(bins):
        low, high = b / bins, (b + 1) / bins
        members = [(y, s) for y, s in pairs if low <= s < high or (b == bins - 1 and s == 1.0)]
        count = len(members)
        table.append({
            "lower": low,
            "upper": high,
            "count": count,
            "mean_predicted": sum(s for _, s in members) / count if count else None,
            "observed_ai_rate": sum(y for y, _ in members) / count if count else None,
        })
    used = [row for row in table if row["count"]]
    total = len(pairs)
    gaps = [abs(row["observed_ai_rate"] - row["mean_predicted"]) for row in used]
    return {
        "bins": table,
        "scored": total,
        "ece": sum(row["count"] / total * gap for row, gap in zip(used, gaps)) if total else None,
        "mce": max(gaps) if gaps else None,
    }


def expected_calibration_error(pairs: list[tuple[int, float]], bins: int = RELIABILITY_BINS) -> float | None:
    return reliability(pairs, bins)["ece"]


# ---------------------------------------------------------------------------------------------------------------
# uncertainty: percentile bootstrap
# ---------------------------------------------------------------------------------------------------------------

def _percentile(sorted_values: list[float], q: float) -> float:
    """Linear interpolation between closest ranks (the common 'type 7' definition)."""
    position = (len(sorted_values) - 1) * q
    low = math.floor(position)
    high = min(low + 1, len(sorted_values) - 1)
    return sorted_values[low] + (sorted_values[high] - sorted_values[low]) * (position - low)


def bootstrap_ci(n: int, statistic: Callable[[list[int]], float | None], *, seed: int,
                 resamples: int = DEFAULT_RESAMPLES, confidence: float = CONFIDENCE) -> dict | None:
    """Percentile bootstrap interval. Draws `resamples` samples of size n with replacement (indices into the
    evaluated samples), evaluates `statistic` on each, and returns the (1-confidence)/2 and (1+confidence)/2
    percentiles. Resamples where the statistic is undefined (e.g. only one class drawn) are skipped and counted.
    None if n == 0 or no resample gives a value."""
    if n <= 0 or resamples <= 0:
        return None
    rng = random.Random(seed)
    values = []
    for _ in range(resamples):
        value = statistic([rng.randrange(n) for _ in range(n)])
        if value is not None:
            values.append(value)
    if not values:
        return None
    values.sort()
    alpha = (1 - confidence) / 2
    return {
        "low": _percentile(values, alpha),
        "high": _percentile(values, 1 - alpha),
        "confidence": confidence,
        "resamples": resamples,
        "resamples_used": len(values),
        "method": "percentile bootstrap",
    }


# ---------------------------------------------------------------------------------------------------------------
# paired comparison: McNemar
# ---------------------------------------------------------------------------------------------------------------

def mcnemar(truths: list[str], predictions_a: list[str], predictions_b: list[str]) -> dict:
    """Paired test of whether two methods have the same error rate on the same samples. Only samples that both
    methods decided (ai/real) are used. b = A right and B wrong, c = A wrong and B right. The exact two-sided
    binomial p-value (valid at any sample size) is the main result; the continuity-corrected chi-square is given
    for reference."""
    if not len(truths) == len(predictions_a) == len(predictions_b):
        raise ValueError("truths and predictions must have the same length")
    _check_labels(truths)
    both = a_only = b_only = 0
    for truth, a, b in zip(truths, predictions_a, predictions_b):
        if a not in LABELS or b not in LABELS:
            continue
        both += 1
        a_only += a == truth and b != truth
        b_only += b == truth and a != truth
    discordant = a_only + b_only
    if discordant:
        tail = sum(math.comb(discordant, k) for k in range(min(a_only, b_only) + 1)) / 2 ** discordant
        p_exact = min(1.0, 2 * tail)
        chi2 = (abs(a_only - b_only) - 1) ** 2 / discordant
        p_chi2 = math.erfc(math.sqrt(chi2 / 2))  # chi-square, 1 degree of freedom
    else:
        p_exact, chi2, p_chi2 = 1.0, 0.0, 1.0
    return {
        "paired_samples": both,
        "a_only_correct": a_only,
        "b_only_correct": b_only,
        "discordant": discordant,
        "p_value": p_exact,
        "test": "exact binomial (two-sided)",
        "chi2_continuity_corrected": chi2,
        "p_value_chi2": p_chi2,
        "note": None if discordant else "no discordant pairs: the methods made the same errors on these samples",
    }


def holm(p_values: dict[str, float]) -> dict[str, float]:
    """Holm-Bonferroni adjusted p-values (controls the family-wise error rate across all pairwise tests)."""
    order = sorted(p_values, key=p_values.get)
    adjusted, running = {}, 0.0
    for rank, key in enumerate(order):
        running = max(running, min(1.0, (len(order) - rank) * p_values[key]))
        adjusted[key] = running
    return adjusted


# ---------------------------------------------------------------------------------------------------------------
# experiment-level summary
# ---------------------------------------------------------------------------------------------------------------

def _value(entry: dict, field: str):
    return (entry or {}).get(field)


def score_statistics(truths: list[str], scores: list[float | None], *, seed: int, method: str,
                     resamples: int = DEFAULT_RESAMPLES) -> dict:
    pairs = scored_pairs(truths, scores)
    out = {
        "scored": len(pairs),
        "unscored": len(truths) - len(pairs),
        "classes_present": sorted({"ai" if y else "real" for y, _ in pairs}),
    }
    for name, fn in (("roc_auc", roc_auc), ("pr_auc", average_precision), ("brier", brier_score),
                     ("ece", expected_calibration_error)):
        out[name] = {
            "value": fn(pairs),
            "ci": bootstrap_ci(len(pairs), lambda idx, fn=fn: fn([pairs[i] for i in idx]),
                               seed=seed_for(seed, method, name), resamples=resamples),
        }
    out["reliability"] = reliability(pairs)
    out["roc_curve"] = roc_curve(pairs)
    return out


def threshold_statistics(truths: list[str], predictions: list[str], *, seed: int, method: str,
                         resamples: int = DEFAULT_RESAMPLES) -> dict:
    """Bootstrap intervals for the threshold metrics of binary_metrics (one resampling per metric; the seed is
    derived from method and metric so that adding a method does not change another method's interval)."""
    n = len(truths)
    point = binary_metrics(truths, predictions)
    out = {}
    for metric in THRESHOLD_METRICS:
        out[metric] = {
            "value": point[metric],
            "ci": bootstrap_ci(n, lambda idx, metric=metric: binary_metrics(
                [truths[i] for i in idx], [predictions[i] for i in idx])[metric],
                seed=seed_for(seed, method, metric), resamples=resamples),
        }
    return out


def experiment_statistics(samples: list[dict], methods: list[str], *, seed: int = DEFAULT_SEED,
                          resamples: int = DEFAULT_RESAMPLES) -> dict:
    """Statistics for every method of an experiment, from its recorded samples only.

    `samples`: [{"label": "ai"|"real", <method>: {"prediction": ..., "score": ...}}]. Score-based metrics are
    computed only for methods that recorded an AI probability (detectors, mean_probability, adaptive_logistic);
    the majority vote and the confidence-weighted vote produce labels only, so they get threshold metrics and
    McNemar tests but no ROC/PR/calibration values."""
    truths = [s["label"] for s in samples]
    _check_labels(truths)
    per_method = {}
    for method in methods:
        predictions = [_value(s.get(method), "prediction") or "abstain" for s in samples]
        scores = [_value(s.get(method), "score") for s in samples]
        entry = {"threshold_metrics": threshold_statistics(truths, predictions, seed=seed, method=method,
                                                           resamples=resamples)}
        if any(score is not None for score in scores):
            entry["score_metrics"] = score_statistics(truths, scores, seed=seed, method=method, resamples=resamples)
        else:
            entry["score_metrics"] = None
            entry["score_metrics_note"] = "this method produces a label only (no probability)"
        per_method[method] = entry

    pairs = {}
    for i, a in enumerate(methods):
        for b in methods[i + 1:]:
            pairs[f"{a}|{b}"] = {"a": a, "b": b, **mcnemar(
                truths, [_value(s.get(a), "prediction") or "abstain" for s in samples],
                [_value(s.get(b), "prediction") or "abstain" for s in samples])}
    for key, adjusted in holm({k: v["p_value"] for k, v in pairs.items()}).items():
        pairs[key]["p_value_holm"] = adjusted

    return {
        "seed": seed,
        "resamples": resamples,
        "confidence": CONFIDENCE,
        "reliability_bins": RELIABILITY_BINS,
        "positive_class": "ai",
        "methods": per_method,
        "mcnemar": pairs,
        "notes": [
            "Computed only from the predictions and probabilities recorded in this experiment; no model was run.",
            "Nothing is fitted on these samples here; adaptive_logistic probabilities are out-of-fold.",
            "Bootstrap intervals describe sampling uncertainty for this dataset only.",
            "McNemar p-values are adjusted for multiple comparisons with the Holm method (p_value_holm).",
        ],
    }


def statistics_for_result(result: dict, *, seed: int | None = None, resamples: int = DEFAULT_RESAMPLES) -> dict:
    """Statistics for an existing result file's samples (read-only), using the methods it reports metrics for."""
    methods = [m for m in result.get("metrics", {}) if any(m in s for s in result.get("samples", []))]
    return experiment_statistics(result["samples"], methods, seed=seed if seed is not None else DEFAULT_SEED,
                                 resamples=resamples)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Compute statistics for an existing experiment result (read-only).")
    parser.add_argument("result", type=Path, help="research_results/<id>.json")
    parser.add_argument("--resamples", type=int, default=DEFAULT_RESAMPLES)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--curves", action="store_true", help="include ROC points and reliability bins")
    args = parser.parse_args(argv)
    result = json.loads(args.result.read_text(encoding="utf-8"))
    stats = statistics_for_result(result, seed=args.seed, resamples=args.resamples)
    if not args.curves:
        for entry in stats["methods"].values():
            if entry.get("score_metrics"):
                entry["score_metrics"].pop("roc_curve", None)
                entry["score_metrics"]["reliability"].pop("bins", None)
    json.dump({"result": result.get("id"), "name": result.get("name"), **stats}, sys.stdout, indent=1)
    print()


if __name__ == "__main__":
    main()
