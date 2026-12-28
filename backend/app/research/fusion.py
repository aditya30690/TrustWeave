"""Experimental score-level fusion of the three image detectors (Research Lab only; production is unchanged).

Everything here works offline on the AI probabilities the detectors already returned (`ai_score`, 0..1), so it
needs no model and no extra inference. Production keeps the 2-of-3 majority vote; these methods are compared with it.

* mean_probability    - average of the available AI probabilities; >= 0.5 -> AI-generated.
* confidence_weighted - each detector votes with weight |p - 0.5| (how far from undecided it is); the sign of the
                        weighted sum decides; an exact tie is inconclusive.
* adaptive_logistic   - learned weights: logistic regression on the three probabilities. To avoid testing on the
                        training data it is evaluated by stratified k-fold cross-validation: every image is scored
                        by a model fitted only on the other folds. Needs at least 2 images of each class.

A detector that did not answer (error/unavailable) contributes no probability; the learned model sees 0.5 for it.
Pure Python, deterministic (fixed seed and iteration count).
"""

from __future__ import annotations

import math
import random

DETECTORS = ("detectra", "smaug", "univfd")
FUSION_METHODS = ("mean_probability", "confidence_weighted", "adaptive_logistic")
THRESHOLD = 0.5
DEFAULT_SEED = 20261220
MAX_FOLDS = 5
_ITERATIONS = 600
_LEARNING_RATE = 0.5
_L2 = 0.01

DESCRIPTIONS = {
    "mean_probability": "Average of the available detector AI probabilities; >= 0.5 -> AI-generated.",
    "confidence_weighted": "Weighted vote; each detector's weight is |p - 0.5|; an exact tie is inconclusive.",
    "adaptive_logistic": "Logistic regression on the three probabilities, evaluated with stratified k-fold "
                         "cross-validation (each image scored by a model fitted on the other folds).",
}


def _scores(sample: dict) -> list[float | None]:
    return [(sample.get(d) or {}).get("score") for d in DETECTORS]


def mean_probability(scores: list[float | None]) -> str:
    present = [s for s in scores if s is not None]
    if not present:
        return "abstain"
    return "ai" if sum(present) / len(present) >= THRESHOLD else "real"


def mean_score(scores: list[float | None]) -> float | None:
    """The mean_probability method's fused AI probability (None if no detector answered)."""
    present = [s for s in scores if s is not None]
    return sum(present) / len(present) if present else None


def confidence_weighted(scores: list[float | None]) -> str:
    total = sum((1 if s >= THRESHOLD else -1) * abs(s - THRESHOLD) for s in scores if s is not None)
    if not any(s is not None for s in scores) or total == 0:
        return "abstain"
    return "ai" if total > 0 else "real"


def _features(scores: list[float | None]) -> list[float]:
    return [0.5 if s is None else float(s) for s in scores]


def _sigmoid(z: float) -> float:
    return 1 / (1 + math.exp(-z)) if z >= 0 else math.exp(z) / (1 + math.exp(z))


def fit_logistic(features: list[list[float]], labels: list[int]) -> list[float]:
    """Batch gradient descent with a small L2 penalty. Returns [bias, w_detectra, w_smaug, w_univfd]."""
    weights = [0.0] * (len(features[0]) + 1)
    n = len(features)
    for _ in range(_ITERATIONS):
        grad = [0.0] * len(weights)
        for x, y in zip(features, labels):
            err = _sigmoid(weights[0] + sum(w * v for w, v in zip(weights[1:], x))) - y
            grad[0] += err
            for j, v in enumerate(x, start=1):
                grad[j] += err * v
        for j in range(len(weights)):
            penalty = _L2 * weights[j] if j else 0.0
            weights[j] -= _LEARNING_RATE * (grad[j] / n + penalty)
    return weights


def predict_logistic(weights: list[float], scores: list[float | None]) -> tuple[str, float]:
    if all(s is None for s in scores):
        return "abstain", None
    p = _sigmoid(weights[0] + sum(w * v for w, v in zip(weights[1:], _features(scores))))
    return ("ai" if p >= THRESHOLD else "real"), p


def stratified_folds(labels: list[str], seed: int = DEFAULT_SEED) -> list[int] | None:
    """Fold index per sample (same class balance in every fold), or None if a class has fewer than 2 samples."""
    by_class = {"ai": [i for i, l in enumerate(labels) if l == "ai"], "real": [i for i, l in enumerate(labels) if l == "real"]}
    k = min(MAX_FOLDS, len(by_class["ai"]), len(by_class["real"]))
    if k < 2:
        return None
    rng = random.Random(seed)
    folds = [0] * len(labels)
    for indices in by_class.values():
        shuffled = indices[:]
        rng.shuffle(shuffled)
        for position, index in enumerate(shuffled):
            folds[index] = position % k
    return folds


class AdaptiveFusion:
    """Cross-validated logistic fusion fitted on the original (unmodified) images of one experiment."""

    def __init__(self, samples: list[dict], seed: int = DEFAULT_SEED):
        labels = [s["label"] for s in samples]
        self.seed = seed
        self.folds = stratified_folds(labels, seed)
        self.fold_weights: dict[int, list[float]] = {}
        self.weights_all_data: list[float] | None = None
        if self.folds is None:
            return
        features = [_features(_scores(s)) for s in samples]
        targets = [1 if l == "ai" else 0 for l in labels]
        for fold in sorted(set(self.folds)):
            train = [i for i, f in enumerate(self.folds) if f != fold]
            self.fold_weights[fold] = fit_logistic([features[i] for i in train], [targets[i] for i in train])
        self.weights_all_data = fit_logistic(features, targets)

    @property
    def available(self) -> bool:
        return self.folds is not None

    def predict(self, index: int, scores: list[float | None]) -> str:
        """Prediction for sample `index` (its own fold's model, never trained on it)."""
        if not self.available:
            return "abstain"
        return predict_logistic(self.fold_weights[self.folds[index]], scores)[0]

    def probability(self, index: int, scores: list[float | None]) -> float | None:
        """Out-of-fold AI probability for sample `index` (the same model and value `predict` thresholds)."""
        if not self.available:
            return None
        return predict_logistic(self.fold_weights[self.folds[index]], scores)[1]

    def summary(self) -> dict:
        if not self.available:
            return {"available": False, "reason": "needs at least 2 images of each class for cross-validation"}
        bias, *weights = self.weights_all_data
        return {
            "available": True,
            "folds": len(self.fold_weights),
            "seed": self.seed,
            "evaluation": "stratified k-fold cross-validation (out-of-fold predictions)",
            "weights_all_data": {"bias": round(bias, 4), **{d: round(w, 4) for d, w in zip(DETECTORS, weights)}},
            "weights_note": "Fitted on all images, for interpretation only; the reported metrics use the per-fold models.",
        }


def fuse(samples: list[dict], adaptive: AdaptiveFusion | None = None) -> list[dict[str, str]]:
    """Fusion predictions for each sample (same order). `adaptive` defaults to one fitted on these samples."""
    adaptive = adaptive or AdaptiveFusion(samples)
    out = []
    for index, sample in enumerate(samples):
        scores = _scores(sample)
        out.append({
            "mean_probability": mean_probability(scores),
            "confidence_weighted": confidence_weighted(scores),
            "adaptive_logistic": adaptive.predict(index, scores),
        })
    return out


def fused_scores(samples: list[dict], adaptive: AdaptiveFusion) -> list[dict[str, float | None]]:
    """The fused AI probabilities behind the predictions of `fuse` (confidence_weighted is a weighted vote and has
    no probability). Used only for the statistical evaluation (ROC/PR, calibration)."""
    return [{"mean_probability": mean_score(_scores(s)), "adaptive_logistic": adaptive.probability(i, _scores(s))}
            for i, s in enumerate(samples)]


def describe(adaptive: AdaptiveFusion) -> dict:
    return {
        "experimental": True,
        "threshold": THRESHOLD,
        "methods": {m: DESCRIPTIONS[m] for m in FUSION_METHODS},
        "adaptive_logistic": adaptive.summary(),
        "note": "Research comparison only; the production decision is still the 2-of-3 majority vote.",
    }
