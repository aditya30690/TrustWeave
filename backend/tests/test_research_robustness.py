"""Research Lab phases 3-4: fusion rules, cross-validation without leakage, reproducible in-memory transforms,
and the robustness comparison. Mock detectors and tiny generated images only (no model is loaded)."""

import hashlib

import pytest
from PIL import Image

from app.research import evaluate, fusion, robustness
from app.services.ai_image_detector import LIKELY_AI, LIKELY_AUTHENTIC


def test_fusion_rules_match_hand_computed_examples():
    assert fusion.mean_probability([0.9, 0.2, 0.3]) == "real"  # mean 0.4667
    assert fusion.mean_probability([0.9, 0.2, 0.4]) == "ai"  # mean exactly 0.5 counts as AI (>=)
    assert fusion.mean_probability([0.9, 0.2, 0.5]) == "ai"  # mean 0.5333
    assert fusion.mean_probability([None, 0.7, None]) == "ai"
    assert fusion.mean_probability([None, None, None]) == "abstain"
    # 0.95 votes AI with weight 0.45; 0.4 and 0.3 vote real with 0.1 + 0.2 = 0.3 -> AI wins
    assert fusion.confidence_weighted([0.95, 0.4, 0.3]) == "ai"
    assert fusion.confidence_weighted([0.6, 0.4, None]) == "abstain"  # exact tie
    assert fusion.confidence_weighted([None, None, None]) == "abstain"


def test_folds_are_stratified_and_need_two_of_each_class():
    labels = ["ai"] * 6 + ["real"] * 4
    folds = fusion.stratified_folds(labels, seed=1)
    assert folds == fusion.stratified_folds(labels, seed=1)  # reproducible
    for fold in set(folds):
        members = [l for l, f in zip(labels, folds) if f == fold]
        assert "ai" in members and "real" in members
    assert fusion.stratified_folds(["ai", "ai", "real"]) is None


def _sample(label, d, s, u):
    return {"label": label, "detectra": {"score": d}, "smaug": {"score": s}, "univfd": {"score": u}}


def test_adaptive_fusion_learns_to_trust_the_informative_detector():
    # Smaug separates the classes perfectly; Detectra always says 0.9 and UnivFD always says 0.1 (uninformative).
    samples = [_sample("ai", 0.9, 0.8, 0.1) for _ in range(6)] + [_sample("real", 0.9, 0.2, 0.1) for _ in range(6)]
    adaptive = fusion.AdaptiveFusion(samples, seed=3)
    summary = adaptive.summary()
    assert summary["available"] and summary["folds"] == 5
    assert summary["weights_all_data"]["smaug"] > 1
    predictions = fusion.fuse(samples, adaptive)
    assert [p["adaptive_logistic"] for p in predictions] == [s["label"] for s in samples]


def test_adaptive_fusion_never_scores_an_image_with_a_model_trained_on_it():
    samples = [_sample("ai", 0.7, 0.6, 0.8) for _ in range(4)] + [_sample("real", 0.3, 0.4, 0.2) for _ in range(4)]
    adaptive = fusion.AdaptiveFusion(samples, seed=5)
    for index in range(len(samples)):
        fold = adaptive.folds[index]
        refit = fusion.fit_logistic(
            [fusion._features(fusion._scores(s)) for i, s in enumerate(samples) if adaptive.folds[i] != fold],
            [1 if s["label"] == "ai" else 0 for i, s in enumerate(samples) if adaptive.folds[i] != fold],
        )
        assert refit == adaptive.fold_weights[fold]


def test_adaptive_fusion_abstains_without_enough_data():
    adaptive = fusion.AdaptiveFusion([_sample("ai", 0.9, 0.9, 0.9), _sample("real", 0.1, 0.1, 0.1)])
    assert not adaptive.available and adaptive.summary()["available"] is False
    assert {p["adaptive_logistic"] for p in fusion.fuse([_sample("ai", 0.9, 0.9, 0.9)], adaptive)} == {"abstain"}


def _image(seed=0, size=(64, 48)):
    return Image.effect_noise(size, 40 + seed).convert("RGB")


@pytest.mark.parametrize("transform", robustness.TRANSFORMS, ids=lambda t: t.key)
def test_every_transform_returns_a_new_rgb_image_and_leaves_the_input_alone(transform):
    image = _image()
    before = image.tobytes()
    out = robustness.apply(transform, image, seed=7, index=0)
    assert out is not image and out.mode == "RGB" and out.size[0] > 0 and out.size[1] > 0
    assert image.tobytes() == before


def test_transforms_are_reproducible_and_noise_depends_on_the_seed():
    image = _image()
    noise = robustness.BY_KEY["noise_15"]
    assert robustness.apply(noise, image, seed=1, index=2).tobytes() == robustness.apply(noise, image, seed=1, index=2).tobytes()
    assert robustness.apply(noise, image, seed=1, index=2).tobytes() != robustness.apply(noise, image, seed=2, index=2).tobytes()
    assert robustness.apply(robustness.BY_KEY["crop_70"], image).size == (45, 34)
    assert robustness.apply(robustness.BY_KEY["resize_50"], image).size == image.size


def test_transform_selection():
    assert [t.key for t in robustness.select(None)] == list(robustness.QUICK)
    assert len(robustness.select("all")) == len(robustness.TRANSFORMS)
    assert [t.key for t in robustness.select("jpeg_30, blur_1")] == ["jpeg_30", "blur_1"]
    with pytest.raises(ValueError):
        robustness.select("jpeg_5")


def test_change_rate_shift_and_degradation():
    assert robustness.prediction_change_rate(["ai", "real", "abstain", "ai"], ["ai", "ai", "real", "ai"]) == 0.5
    assert robustness.mean_abs_shift([0.9, None, 0.2], [0.7, 0.5, 0.2]) == pytest.approx(0.1)
    assert robustness.degradation({"accuracy": 0.9, "f1": None, "coverage": 1.0}, {"accuracy": 0.6, "f1": 0.5, "coverage": 1.0}) == \
        {"accuracy": pytest.approx(-0.3), "f1": None, "coverage": 0.0}


def _mock_detectors():
    """Score = brightness-based for Smaug (flips when the image is darkened); the others are constant."""
    def scored(fn):
        def run(image):
            p = fn(image)
            return {"status": "success", "ai_score": p, "prediction": LIKELY_AI if p >= 0.5 else LIKELY_AUTHENTIC}
        return run

    def brightness(image):
        return sum(image.convert("L").tobytes()) / (255 * image.size[0] * image.size[1])

    def vote(*results):
        preds = [r["prediction"] for r in results]
        return LIKELY_AI if preds.count(LIKELY_AI) >= 2 else LIKELY_AUTHENTIC

    return {"detectra": scored(lambda image: 0.8), "smaug": scored(lambda image: min(1.0, brightness(image) * 1.1)),
            "univfd": scored(lambda image: 0.3), "vote": vote}


def test_robustness_experiment_end_to_end_without_modifying_files(tmp_path):
    rows = []
    for i, (label, value) in enumerate([("ai", 230), ("ai", 220), ("real", 40), ("real", 30)]):
        path = tmp_path / f"{i}.png"
        Image.new("RGB", (40, 30), (value, value, value)).save(path)
        rows.append({"path": path, "label": label})
    hashes = {r["path"]: hashlib.sha256(r["path"].read_bytes()).hexdigest() for r in rows}

    def load(path):
        with Image.open(path) as opened:
            return opened.convert("RGB")

    transforms = robustness.select("jpeg_70,brightness_70")
    result = evaluate.run_experiment(rows, _mock_detectors(), load, "robust", mock=True, transforms=transforms, seed=11)

    assert set(result["metrics"]) == set(evaluate.METHODS)
    assert result["samples"][0]["smaug"]["score"] is not None
    assert result["fusion"]["experimental"] is True
    rob = result["robustness"]
    assert rob["seed"] == 11 and [t["key"] for t in rob["transforms"]] == ["jpeg_70", "brightness_70"]
    # Original: the vote is perfect. Darkening to 70% lowers Smaug's scores (0.99 -> 0.69, 0.95 -> 0.66, ...)
    # without crossing 0.5, so its answers stay the same while the probabilities shift.
    assert result["metrics"]["majority_vote"]["accuracy"] == 1.0
    dark = rob["results"]["brightness_70"]
    assert dark["mean_abs_score_shift"]["detectra"] == 0.0
    assert dark["mean_abs_score_shift"]["smaug"] == pytest.approx(0.168, abs=0.01)
    assert dark["prediction_change_rate"]["smaug"] == 0.0
    assert dark["prediction_change_rate"]["detectra"] == 0.0
    assert set(dark["degradation"]) == set(evaluate.METHODS)
    assert rob["results"]["jpeg_70"]["prediction_change_rate"]["smaug"] == 0.0  # flat grey survives JPEG
    for row in rows:
        assert hashlib.sha256(row["path"].read_bytes()).hexdigest() == hashes[row["path"]]
