# Statistical evaluation: definitions and assumptions (P8.3)

Implementation: `backend/app/research/statistical.py` (pure Python, deterministic). Tests:
`backend/tests/test_research_statistics.py`.

## Scope and data separation
- Everything is computed **only** from answers already recorded in an experiment: each sample's label, each
  method's prediction and, if the method has one, its AI probability. No model is loaded.
- **Nothing is fitted on the evaluated samples.** No calibration (for example temperature scaling) is fitted; the
  calibration metrics describe the raw probabilities. The adaptive logistic fusion's probabilities are
  *out-of-fold*: each sample is scored by a model fitted on the other folds (see `fusion.py`).
- The detectors are pretrained third-party models and were never trained or tuned on the pilot data.
- Positive class = AI-generated (`ai`, label 1); `real` = 0. Scores are AI probabilities in [0, 1].
- A sample without a score (the method abstained or failed) is left out of the score-based metrics; the number of
  scored and unscored samples is reported. Out-of-range or NaN scores are rejected.

## Which methods get which metrics
| Method | Probability | Score metrics (ROC-AUC, PR-AUC, Brier, ECE, reliability) | Threshold metrics + CIs | McNemar |
|---|---|---|---|---|
| Detectra, Smaug, UnivFD, VoiceGuard | detector output | yes | yes | yes |
| mean_probability fusion | mean of available detector probabilities | yes | yes | yes |
| adaptive_logistic fusion | out-of-fold logistic probability | yes | yes | yes |
| confidence_weighted fusion | none (weighted vote) | no | yes | yes |
| majority_vote (production) | none (label only) | no | yes | yes |

## Definitions
- **ROC-AUC**: the probability that a randomly chosen AI sample has a higher score than a randomly chosen real
  sample, with ties counting ½. Computed exactly from average ranks (Mann–Whitney U). Undefined (None) unless both
  classes are present.
- **ROC curve**: (false-positive rate, true-positive rate) at every distinct score threshold, from (0, 0) to (1, 1).
  Tied scores share one threshold.
- **PR-AUC (average precision)**: Σₙ (Rₙ − Rₙ₋₁)·Pₙ over the distinct thresholds, from the highest score down.
  This is the step-wise estimator; trapezoidal interpolation would overstate it. Undefined unless both classes are
  present.
- **Brier score**: mean of (p − y)². 0 is perfect; always answering 0.5 gives 0.25.
- **Reliability diagram**: 10 equal-width bins [0, 0.1), …, [0.9, 1.0], with 1.0 in the last bin. For each bin:
  the sample count, the mean predicted AI probability and the observed AI fraction. Empty bins are listed with
  count 0.
- **ECE (expected calibration error)**: Σ_bins (nᵦ/N)·|observed AI fraction − mean predicted probability|.
  **MCE**: the largest such gap over the non-empty bins. With small samples, ECE is noisy and biased upwards; read
  it together with its interval and the bin counts.
- **95 % confidence intervals**: percentile bootstrap. 2000 resamples of the evaluated samples, drawn with
  replacement. The interval runs from the 2.5th to the 97.5th percentile, using linear interpolation between
  ranks. Resamples where a statistic is undefined (for example a single class for AUC) are skipped, and the number
  used is reported. Each (method, metric) pair gets its own seed, derived with SHA-256 from the experiment seed
  (default 20261220), so the results are identical on every run and do not depend on which other methods are
  present. The intervals describe sampling uncertainty for *this dataset only*.
- **McNemar test**: compares the error rates of two methods on the same samples. Only samples both methods decided
  are used. b = A right and B wrong; c = A wrong and B right. The reported p-value is the exact two-sided binomial
  test, 2·Σ_{k ≤ min(b,c)} C(b+c, k)·0.5^(b+c), capped at 1, which is valid at any sample size. The
  continuity-corrected χ² statistic and its p-value are also given for reference. With no discordant pairs, p = 1.
  **Holm–Bonferroni** adjusted p-values (`p_value_holm`) control the family-wise error over all pairs in an
  experiment.

## Where the results appear
- New experiments: a `statistics` block in the result JSON (`run_experiment`, `voice_eval.run`).
- Existing results, read-only (the file is not modified):
  `python -m app.research.statistical research_results/<id>.json [--curves]`
- Research Lab (W.1): table (ROC-AUC, PR-AUC, Brier, ECE with 95 % intervals, MCE, accuracy and F1 with
  intervals), ROC curves, precision-recall curves, reliability diagram with per-bin counts, McNemar table, and the
  Statistics CSV / PDF. Results saved before P8.3 get their statistics computed on request (cached; file unchanged).
- Precision-recall curve: derived in the browser from the stored ROC points and the class counts in the reliability
  bins (precision = TPR·P / (TPR·P + FPR·N), recall = TPR), drawn as steps; it reproduces the stored average
  precision exactly (checked on both pilots: 0.923751 and 0.620585). The chance line is the AI share P / (P + N).
- The view warns when a sample is small (< 100 scored), when a method lacks one class, and which detectors an
  incomplete experiment did not evaluate. Methods are compared only within one experiment (same samples).

## Known limitations
- Percentile bootstrap intervals are approximate for small n and for metrics near 0 or 1.
- The bootstrap is not stratified, so a resample's class balance varies, as in the original sampling.
- Robustness results store per-transform aggregates only. Per-transform AUC would need the per-sample answers,
  which are in the answer cache, but this is not computed yet.
