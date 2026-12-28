"""Statistical evaluation (P8.3): known numerical examples, edge cases and reproducibility. No models are loaded."""

import hashlib
import json
import math

import pytest

from app.research import evaluate, fusion, statistical as st


def pairs(truths, scores):
    return st.scored_pairs(truths, scores)


# --- ranking ---------------------------------------------------------------------------------------------------

def test_roc_auc_known_example():
    # sklearn's documented example: y = [0, 0, 1, 1], s = [0.1, 0.4, 0.35, 0.8] -> 0.75
    p = pairs(["real", "real", "ai", "ai"], [0.1, 0.4, 0.35, 0.8])
    assert st.roc_auc(p) == pytest.approx(0.75)


def test_roc_auc_perfect_inverted_and_tied():
    assert st.roc_auc(pairs(["ai", "real"], [0.9, 0.1])) == 1.0
    assert st.roc_auc(pairs(["ai", "real"], [0.1, 0.9])) == 0.0
    assert st.roc_auc(pairs(["ai", "real"], [0.5, 0.5])) == 0.5  # a tie counts one half
    # mixed ties: AI {0.8, 0.5}, real {0.5, 0.2}: pairs 1 + 1 + 0.5 + 1 = 3.5 of 4
    assert st.roc_auc(pairs(["ai", "ai", "real", "real"], [0.8, 0.5, 0.5, 0.2])) == pytest.approx(0.875)


def test_average_precision_known_example():
    # same sklearn example: AP = 0.5 * 1 + 0.5 * (2/3) = 0.8333...
    p = pairs(["real", "real", "ai", "ai"], [0.1, 0.4, 0.35, 0.8])
    assert st.average_precision(p) == pytest.approx(5 / 6)


def test_roc_curve_points_start_at_origin_and_end_at_one():
    curve = st.roc_curve(pairs(["real", "real", "ai", "ai"], [0.1, 0.4, 0.35, 0.8]))
    assert curve[0] == {"threshold": None, "fpr": 0.0, "tpr": 0.0}
    assert (curve[-1]["fpr"], curve[-1]["tpr"]) == (1.0, 1.0)
    assert [(c["fpr"], c["tpr"]) for c in curve[1:]] == [(0.0, 0.5), (0.5, 0.5), (0.5, 1.0), (1.0, 1.0)]


def test_ranking_metrics_are_undefined_with_one_class():
    p = pairs(["ai", "ai"], [0.9, 0.2])
    assert st.roc_auc(p) is None and st.average_precision(p) is None and st.roc_curve(p) is None
    assert st.roc_auc([]) is None


# --- calibration -----------------------------------------------------------------------------------------------

def test_brier_known_values():
    assert st.brier_score(pairs(["ai", "real"], [1.0, 0.0])) == 0.0
    assert st.brier_score(pairs(["ai", "real"], [0.5, 0.5])) == 0.25
    assert st.brier_score(pairs(["ai", "real"], [0.8, 0.3])) == pytest.approx((0.04 + 0.09) / 2)
    assert st.brier_score([]) is None


def test_ece_mce_and_bins_known_example():
    p = pairs(["real", "real", "ai", "real"], [0.05, 0.15, 0.95, 0.95])
    r = st.reliability(p)
    # bins: [0,0.1): 0.05 obs 0 -> gap 0.05; [0.1,0.2): 0.15 obs 0 -> 0.15; [0.9,1]: mean 0.95 obs 0.5 -> 0.45
    assert r["ece"] == pytest.approx(0.25 * 0.05 + 0.25 * 0.15 + 0.5 * 0.45)
    assert r["mce"] == pytest.approx(0.45)
    assert [b["count"] for b in r["bins"]] == [1, 1, 0, 0, 0, 0, 0, 0, 0, 2]
    assert r["bins"][2]["mean_predicted"] is None and r["bins"][9]["observed_ai_rate"] == 0.5


def test_bin_edges_and_perfect_calibration():
    r = st.reliability(pairs(["ai", "real"], [1.0, 0.1]))
    assert r["bins"][9]["count"] == 1 and r["bins"][1]["count"] == 1  # 1.0 in the last bin, 0.1 in [0.1, 0.2)
    assert st.expected_calibration_error(pairs(["ai", "real"], [1.0, 0.0])) == 0.0
    assert st.reliability([])["ece"] is None


# --- inputs ----------------------------------------------------------------------------------------------------

def test_missing_scores_are_left_out_and_invalid_ones_rejected():
    assert pairs(["ai", "real", "ai"], [0.9, None, None]) == [(1, 0.9)]
    with pytest.raises(ValueError):
        pairs(["ai"], [1.5])
    with pytest.raises(ValueError):
        pairs(["ai"], [float("nan")])
    with pytest.raises(ValueError):
        pairs(["maybe"], [0.5])
    with pytest.raises(ValueError):
        pairs(["ai"], [0.5, 0.4])


# --- bootstrap -------------------------------------------------------------------------------------------------

def _mean_stat(values):
    return lambda idx: sum(values[i] for i in idx) / len(idx)


def test_bootstrap_is_reproducible_and_seed_dependent():
    values = [0, 1, 1, 0, 1, 1, 1, 0, 1, 1]
    a = st.bootstrap_ci(len(values), _mean_stat(values), seed=7, resamples=500)
    b = st.bootstrap_ci(len(values), _mean_stat(values), seed=7, resamples=500)
    c = st.bootstrap_ci(len(values), _mean_stat(values), seed=8, resamples=500)
    assert a == b and a != c
    assert a["low"] <= 0.7 <= a["high"] and 0 <= a["low"] < a["high"] <= 1
    assert a["resamples_used"] == 500


def test_bootstrap_of_a_constant_is_a_point_and_undefined_statistics_are_skipped():
    ci = st.bootstrap_ci(5, lambda idx: 1.0, seed=1, resamples=100)
    assert ci["low"] == ci["high"] == 1.0
    assert st.bootstrap_ci(0, lambda idx: 1.0, seed=1) is None
    assert st.bootstrap_ci(3, lambda idx: None, seed=1, resamples=50) is None
    # AUC on a 1-vs-1 sample: resamples with only one class are skipped and counted
    p = pairs(["ai", "real"], [0.9, 0.1])
    ci = st.bootstrap_ci(2, lambda idx: st.roc_auc([p[i] for i in idx]), seed=3, resamples=200)
    assert 0 < ci["resamples_used"] < 200 and ci["low"] == ci["high"] == 1.0


def test_percentile_interpolation():
    assert st._percentile([1.0, 2.0, 3.0, 4.0, 5.0], 0.5) == 3.0
    assert st._percentile([1.0, 2.0], 0.25) == 1.25


def test_seed_for_is_stable_across_processes():
    expected = int.from_bytes(hashlib.sha256(b"5|smaug|roc_auc").digest()[:8], "big")
    assert st.seed_for(5, "smaug", "roc_auc") == expected


# --- McNemar ---------------------------------------------------------------------------------------------------

def test_mcnemar_known_values():
    # b = 1 (A right, B wrong), c = 6 (A wrong, B right), 3 concordant
    truths = ["ai"] * 10
    a = ["ai"] + ["real"] * 6 + ["ai"] * 3
    b = ["real"] + ["ai"] * 6 + ["ai"] * 3
    r = st.mcnemar(truths, a, b)
    assert (r["a_only_correct"], r["b_only_correct"], r["paired_samples"]) == (1, 6, 10)
    assert r["p_value"] == pytest.approx(2 * (1 + 7) / 128)  # exact two-sided binomial = 0.125
    assert r["chi2_continuity_corrected"] == pytest.approx(16 / 7)
    assert r["p_value_chi2"] == pytest.approx(math.erfc(math.sqrt(16 / 14)))


def test_mcnemar_identical_methods_and_abstentions():
    r = st.mcnemar(["ai", "real"], ["ai", "ai"], ["ai", "ai"])
    assert r["p_value"] == 1.0 and r["discordant"] == 0 and r["note"]
    r = st.mcnemar(["ai", "real", "ai"], ["ai", "abstain", "real"], ["real", "real", "ai"])
    assert r["paired_samples"] == 2  # the sample A abstained on is not paired


def test_holm_adjustment():
    adjusted = st.holm({"x": 0.01, "y": 0.04, "z": 0.03})
    assert adjusted == pytest.approx({"x": 0.03, "z": 0.06, "y": 0.06})
    assert st.holm({"x": 0.6, "y": 0.9}) == {"x": 1.0, "y": 1.0}


# --- experiment level ------------------------------------------------------------------------------------------

def _samples():
    rows = []
    for i in range(12):
        label = "ai" if i % 2 else "real"
        d = 0.8 if label == "ai" else 0.3
        s = 0.6 if i % 3 else 0.4
        rows.append({"label": label,
                     "detectra": {"prediction": "ai" if d >= 0.5 else "real", "score": d - 0.01 * i},
                     "smaug": {"prediction": "ai" if s >= 0.5 else "real", "score": s},
                     "majority_vote": {"prediction": "ai" if d >= 0.5 else "real"}})
    return rows


def test_experiment_statistics_structure_and_label_only_methods():
    out = st.experiment_statistics(_samples(), ["detectra", "smaug", "majority_vote"], seed=1, resamples=200)
    assert set(out["methods"]) == {"detectra", "smaug", "majority_vote"}
    assert out["methods"]["detectra"]["score_metrics"]["roc_auc"]["value"] == 1.0
    assert out["methods"]["majority_vote"]["score_metrics"] is None  # labels only: no ROC/calibration
    assert out["methods"]["majority_vote"]["threshold_metrics"]["accuracy"]["value"] == 1.0
    assert set(out["mcnemar"]) == {"detectra|smaug", "detectra|majority_vote", "smaug|majority_vote"}
    assert all("p_value_holm" in v for v in out["mcnemar"].values())
    again = st.experiment_statistics(_samples(), ["detectra", "smaug", "majority_vote"], seed=1, resamples=200)
    assert json.dumps(out, sort_keys=True) == json.dumps(again, sort_keys=True)


def test_a_method_that_never_answered_gets_no_values():
    samples = [{"label": l, "smaug": {"prediction": "abstain", "score": None}} for l in ("ai", "real", "ai")]
    out = st.experiment_statistics(samples, ["smaug"], seed=1, resamples=50)
    assert out["methods"]["smaug"]["score_metrics"] is None
    assert out["methods"]["smaug"]["threshold_metrics"]["accuracy"] == {"value": None, "ci": None}


def test_fused_probabilities_match_the_fused_predictions():
    samples = [{"label": l, **{d: {"score": s} for d, s in zip(fusion.DETECTORS, sc)}}
               for l, sc in [("ai", (0.9, 0.8, 0.7)), ("real", (0.2, 0.1, 0.4)), ("ai", (0.6, 0.7, 0.4)),
                             ("real", (0.3, 0.2, 0.6)), ("ai", (0.8, 0.9, 0.9)), ("real", (0.1, 0.3, 0.2))]]
    adaptive = fusion.AdaptiveFusion(samples, seed=3)
    for fused, probs in zip(fusion.fuse(samples, adaptive), fusion.fused_scores(samples, adaptive)):
        assert fused["mean_probability"] == ("ai" if probs["mean_probability"] >= 0.5 else "real")
        assert fused["adaptive_logistic"] == ("ai" if probs["adaptive_logistic"] >= 0.5 else "real")


def _mock_detectors():
    def make(offset):
        def detect(image):
            p = min(1.0, max(0.0, image["p"] + offset))
            return {"status": "success", "prediction": "LIKELY_AI_GENERATED" if p >= 0.5 else "LIKELY_AUTHENTIC",
                    "ai_score": p}
        return detect

    def vote(*answers):
        ai = sum(a.get("prediction") == "LIKELY_AI_GENERATED" for a in answers)
        return "LIKELY_AI_GENERATED" if ai >= 2 else "LIKELY_AUTHENTIC"
    return {"detectra": make(0.0), "smaug": make(0.15), "univfd": make(-0.2), "vote": vote}


def test_run_experiment_adds_statistics_for_every_method():
    rows = [{"path": f"{i}.png", "label": "ai" if i % 2 else "real"} for i in range(10)]
    load = lambda path: {"p": 0.75 if int(path.split(".")[0]) % 2 else 0.35}  # noqa: E731
    result = evaluate.run_experiment(rows, _mock_detectors(), load, "stats", mock=True)
    methods = result["statistics"]["methods"]
    assert set(methods) == set(evaluate.METHODS)
    for m in ("detectra", "smaug", "univfd", "mean_probability", "adaptive_logistic"):
        assert methods[m]["score_metrics"] is not None, m
    for m in ("majority_vote", "confidence_weighted"):
        assert methods[m]["score_metrics"] is None, m
    assert len(result["statistics"]["mcnemar"]) == len(evaluate.METHODS) * (len(evaluate.METHODS) - 1) // 2


def test_incomplete_experiments_report_statistics_only_for_methods_that_ran():
    rows = [{"path": f"{i}.png", "label": "ai" if i % 2 else "real"} for i in range(6)]
    detectors = _mock_detectors()
    detectors["smaug"] = lambda image: {"status": "error", "error": "not run in this pass"}
    load = lambda path: {"p": 0.7 if int(path.split(".")[0]) % 2 else 0.2}  # noqa: E731
    result = evaluate.run_experiment(rows, detectors, load, "partial", mock=True)
    assert result["incomplete"]["not_run"] == ["smaug"]
    assert set(result["statistics"]["methods"]) == {"detectra", "univfd"}
    assert set(result["statistics"]["mcnemar"]) == {"detectra|univfd"}


def test_command_line_is_read_only(tmp_path, capsys):
    result = {"id": "x", "name": "t", "metrics": {"detectra": {}},
              "samples": [{"label": l, "detectra": {"prediction": p, "score": s}}
                          for l, p, s in [("ai", "ai", 0.9), ("real", "real", 0.2), ("ai", "real", 0.4), ("real", "ai", 0.6)]]}
    path = tmp_path / "r.json"
    path.write_text(json.dumps(result))
    before = path.read_bytes()
    st.main([str(path), "--resamples", "100"])
    assert path.read_bytes() == before
    out = json.loads(capsys.readouterr().out)
    assert out["methods"]["detectra"]["score_metrics"]["roc_auc"]["value"] == pytest.approx(0.75)
    assert "roc_curve" not in out["methods"]["detectra"]["score_metrics"]
