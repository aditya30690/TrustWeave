"""Binary classification metrics for the Research Lab. Positive class = AI-generated ("ai").

Pure functions, no model code. A prediction that is not "ai" or "real" (inconclusive or an error) is an abstention:
it is counted separately and left out of the confusion matrix, and coverage reports how many samples were decided.
"""

from __future__ import annotations

from statistics import mean, median

LABELS = ("ai", "real")


def _ratio(numerator: int, denominator: int) -> float | None:
    return numerator / denominator if denominator else None


def binary_metrics(truths: list[str], predictions: list[str], times_ms: list[float] | None = None) -> dict:
    if len(truths) != len(predictions):
        raise ValueError("truths and predictions must have the same length")
    tp = fp = tn = fn = abstained = 0
    for truth, pred in zip(truths, predictions):
        if truth not in LABELS:
            raise ValueError(f"unknown ground-truth label: {truth!r}")
        if pred not in LABELS:
            abstained += 1
        elif truth == "ai":
            tp += pred == "ai"
            fn += pred == "real"
        else:
            fp += pred == "ai"
            tn += pred == "real"

    decided = tp + fp + tn + fn
    precision = _ratio(tp, tp + fp)
    recall = _ratio(tp, tp + fn)
    f1 = (2 * precision * recall / (precision + recall)) if precision and recall else (0.0 if decided else None)
    timing = [t for t in (times_ms or []) if t is not None]
    return {
        "samples": len(truths),
        "decided": decided,
        "abstained": abstained,
        "coverage": _ratio(decided, len(truths)),
        "accuracy": _ratio(tp + tn, decided),
        "precision": precision,
        "recall": recall,
        "f1": f1,
        "specificity": _ratio(tn, tn + fp),  # authentic images correctly passed
        "false_positive_rate": _ratio(fp, fp + tn),  # authentic images wrongly flagged as AI
        "false_negative_rate": _ratio(fn, fn + tp),  # AI images missed
        "confusion_matrix": {"tp": tp, "fp": fp, "tn": tn, "fn": fn},
        "inference_ms": {
            "mean": mean(timing) if timing else None,
            "median": median(timing) if timing else None,
            "count": len(timing),
        },
    }
