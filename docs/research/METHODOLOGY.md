# Research methodology

This chapter describes how TrustWeave's detectors are evaluated: the questions asked, the data, the protocol, the
statistics, and the checks that guard against misleading results. It is written to be lifted into the M.Tech
report. Detailed definitions are in [STATISTICS.md](STATISTICS.md); measured results and the state of the
remaining runs are in [PHASE8_REPORT.md](PHASE8_REPORT.md) and [RESEARCH_PROGRESS.md](RESEARCH_PROGRESS.md). The
software that implements each step is shown in [../ARCHITECTURE.md §4](../ARCHITECTURE.md#4-offline-research-pipeline).

## 1. Research questions

1. **Detection.** How well do the integrated pretrained detectors separate AI-generated from real images, and
   synthetic (spoofed) from bona fide speech, on independent, legally accessible data?
2. **Calibration.** Can a detector's score be read as a probability, or only as a ranking?
3. **Operating point.** How do accuracy and false-positive rate change with the decision threshold?
4. **Robustness.** How much do everyday degradations (re-compression, resizing, noise, blur, cropping, rotation,
   colour changes, a simulated social-media upload) change the answers?
5. **Combination.** Does combining detectors (majority vote, score fusion) beat the best single detector?
6. **Validity.** Do the results reflect the detectors, or properties of the dataset (format, size, source) that
   happen to differ between the classes?

Questions 1–3, 4 (Detectra) and 6 have measured answers on pilot data. Question 5 and the Smaug and UnivFD parts
of 1–4 wait for the remaining detector runs (§10).

## 2. Design principles

* **The detectors are not modified.** They are pretrained models published by their authors. Evaluation calls the
  same production model code (read-only), with the same preprocessing and thresholds. No threshold is tuned on the
  evaluation data, and nothing is fitted on it except the explicitly cross-validated fusion model (§7).
* **Results are files.** Every experiment is written as one JSON file holding every per-sample answer and score,
  so every later statistic can be recomputed from it without running a model.
* **Report everything measured, including failures.** Abstentions (inconclusive or unavailable answers) are
  counted and reported as coverage, not dropped silently. Files with a missing detector are marked *incomplete*,
  and their vote and fusion rows are not presented as comparisons.
* **Small pilots, wide intervals.** The pilots are small because of licence, download and memory limits. Every
  point estimate is given with a bootstrap interval, and in-sample choices are labelled as optimistic.

## 3. Datasets

| Pilot | Source and licence | Size | Sampling |
|---|---|---|---|
| Image | Community Forensics evaluation set (CompEval), CC BY-NC-SA 4.0 | 30 real + 30 AI | seed 20261221; ≤ 3 AI images per generator, ≤ 10 real images per source; provenance in `sources.csv` |
| Voice | In-the-Wild audio deepfake dataset | 20 bona fide + 20 spoof | seeded, balanced |
| Lip-sync | GRID audio-visual corpus, speakers s1–s6 | 36 videos | aligned, shifted and swapped-audio variants made in memory |

The image pilot is deliberately spread over many generators (GAN, latent diffusion, pixel diffusion, commercial
services) and several real sources (LAION, RAISE, COCO, ImageNet, FFHQ), so that a result is not one generator's
result. A dataset is described by a manifest (`path,label`). Its **fingerprint** (SHA-256 over every sample's relative path,
label and file size) is stored with each result, so files added, removed, relabelled or resized afterwards are
detected. An edit that keeps a file's size is not; the per-image answer cache, keyed by the SHA-256 of the decoded
pixels, covers that case for the detector answers.

## 4. Data quality and shortcut audit

Before trusting a result, the dataset itself is checked (`app/research/dataset_audit.py`, no model):

* **Duplicates and leakage:** exact duplicates by SHA-256; near duplicates by perceptual hash (≤ 6 of 64 bits, or ≤ 12
  confirmed by SSIM ≥ 0.8), flagged when they cross classes or train/test splits.
* **Balance:** class, generator, architecture and real-source counts.
* **Shortcuts:** for each file property (format, extension, resolution, JPEG quality, camera metadata, colour mode),
  the accuracy of predicting the label from that property alone (each value's majority label; values seen fewer
  than 3 times count as a coin flip), compared with always guessing the larger class, plus Cramér's V. A property
  is a *strong* shortcut at accuracy ≥ 0.90 with a lift ≥ 0.20, or V ≥ 0.5, and *moderate* at accuracy ≥ 0.75 with
  lift ≥ 0.15, or V ≥ 0.3. The V rule was added after the first audit had been seen; this is disclosed.

**Finding on the image pilot:** no duplicates, but a strong **format confound**. File format alone predicts the
label for 90 % of the images (V 0.82), and format plus resolution for 97 %: most AI images are PNG, most real ones
JPEG or TIFF. Resolution, JPEG quality and camera metadata are moderate shortcuts. A detector that responded to
file format could therefore score well here without detecting generation. This is why the error analysis (§8)
looks *within* each class.

## 5. Evaluation protocol

1. Each sample is analysed by each detector independently, through the production code path, one model per process
   when memory is short. Answers are cached on disk under the SHA-256 of the exact decoded pixels. A cached answer
   is reused only if it records the current model version (`model_id@revision`, or the checkpoint hash); anything
   else is recomputed, never relabelled. A cache check counts present, missing, untrusted and unexpected answers and
   re-runs a spot sample.
2. Each answer gives a label (AI / real / inconclusive) and, where the model provides one, a score in [0, 1]
   ("probability of AI"). The positive class is *AI-generated* (or *spoof* for voice).
3. The production majority vote and the experimental fusion methods are computed from the recorded answers, with no
   extra inference.
4. The result file records the dataset fingerprint, model ids and revisions, thresholds, seeds and the software
   environment (Python, package versions, platform).

## 6. Metrics and statistics

Definitions are in [STATISTICS.md](STATISTICS.md). In brief:

* **Threshold metrics** over the decided samples: accuracy, precision, recall (TPR), F1, specificity, FPR and the
  confusion matrix, plus **coverage** (share decided) and inference time.
* **Ranking:** ROC curve and ROC-AUC (exact, from ranks), precision–recall curve and average precision
  (step-wise, not interpolated).
* **Calibration:** Brier score, a 10-bin reliability diagram, ECE and MCE.
* **Uncertainty:** 95 % percentile-bootstrap intervals (2000 resamples). Each method and metric gets its own seed,
  derived from the experiment seed 20261220, so the numbers are identical on every run.
* **Paired comparison:** exact McNemar test on the samples both methods decided, with Holm–Bonferroni correction
  across all pairs.
* **Operating points:** accuracy, TPR and FPR at threshold 0.50, at the most sensitive threshold with FPR ≤ 1 % and
  ≤ 5 %, and (Detectra) at its authors' 0.95. They are read from the stored ROC points. The FPR-budget rows choose the
  threshold on the same images they report on, so they are optimistic, and with N real images the FPR moves in steps
  of 1/N.

## 7. Robustness and combination

**Robustness** (`app/research/robustness.py`): 20 degradations in 8 families: JPEG quality 90/70/50/30;
resolution 75/50/25 %; Gaussian noise σ 5/15; blur radius 1/2; centre crop 90/70 %; rotation 5°/15°; brightness and
contrast 70/130 %; and a simulated social-media upload (longest side 1080 px, JPEG 75 then 85, 4:2:0 chroma).
A quick set of 9 is the default. Degraded copies exist only in memory. Reported per transform: the change in
accuracy and F1 against the originals, and the share of answers that flipped.

**Combination** (`app/research/fusion.py`), compared with the production 2-of-3 majority vote:

* *mean probability:* the average of the available scores, ≥ 0.5 → AI;
* *confidence-weighted vote:* each detector votes with weight |p − 0.5|;
* *adaptive logistic fusion:* logistic regression on the three scores, evaluated by **stratified k-fold
  cross-validation** (up to 5 folds), so no image is scored by a model fitted on it.

These are research methods only. Production keeps the majority vote and shows every detector's score.

## 8. Error analysis

`app/research/error_analysis.py` reads a result file and the dataset, without running a model:

* lists the false positives and missed AI images, most confident first, with each file's format, resolution, JPEG
  quality, camera metadata and generator or real source; an error is *confident* when its score is ≥ 0.9 (false
  positive) or ≤ 0.1 (miss);
* gives the error rate by group **within each class** (miss rate for AI images, false-positive rate for real
  images), so a dependence on format or source inside a class becomes visible;
* compares the two largest groups (≥ 3 images each) of every property and class with Fisher's exact test, with Holm
  correction across all tests of a method.

**Finding (Detectra, image pilot, in-sample):** 13 errors (6 false positives, 7 misses, 4 confident). 5 of the 6
false positives are RAISE TIFF photographs with camera metadata (real TIFF 5/10 wrong vs real JPEG 1/19, p = 0.011).
Misses concentrate on pixel diffusion (Hourglass, 3/3) and GANs (3/4) against 1/18 for commercial generators
(p = 0.010), and on AI images under 512 px (3/4 vs 4/26, p = 0.031). **None survives Holm correction (smallest
adjusted p ≈ 0.11).** With groups of 3–10 images these are leads to test on a larger set, not established effects.
They agree with the format confound found by the audit (§4).

## 9. Validation studies

Three supporting studies (`research_results/validation/`) test the explanation features rather than the detectors:

* **Lip-sync consistency** (GRID, 36 videos): shifted audio flagged 21/24 (direction correct 18/24), swapped audio
  6/6 not read as consistent, but 3/6 aligned videos falsely flagged.
* **Manipulation regions** (15 spliced + 15 unedited): the top patch covered the splice in 13/15 (≈ 7 expected by
  chance); a regional signal in 9/15 spliced vs 3/15 unedited.
* **Explanation deletion test** (10 images): removing the top-ranked cells beat removing random cells in 7/10. The
  blur used for deletion sometimes raised the score, so this is weak evidence.

## 10. Results status

| Question | Status |
|---|---|
| Detectra on the image pilot | Measured: accuracy 78.3 % [66.7, 88.3], ROC-AUC 0.899 [0.806, 0.963], ECE 0.128 (over-confident; scores cluster near 0 and 1) |
| VoiceGuard on the voice pilot | Measured: accuracy 62.5 % [47.5, 77.5], ROC-AUC 0.633 [0.453, 0.795]; the interval includes chance |
| Detectra robustness (quick set) | Measured: noise σ 15 → recall 40 %; JPEG 30 → recall 56.7 %; blur r 2 → specificity 60 %; resize 50 % unchanged |
| Dataset audit, error analysis, operating points | Measured (no model needed) |
| Smaug and UnivFD; three-detector comparison; vote and fusion; McNemar tests; per-generator comparison across detectors | **Not yet run.** Needs ≥ 4.8 GB (Smaug) and ≥ 5.6 GB (UnivFD) of free commit memory; the runner (`backend/scripts/run_phase8.ps1`) resumes from the cache and never bypasses the memory guards |

## 11. Threats to validity

* **Sample size.** 60 images, 40 clips and 36 videos give wide intervals. Subgroup tests have little power, and a
  non-significant result does not show the absence of an effect.
* **Dataset confounds.** On the image pilot, format, size and metadata differ between classes (§4). Pilot accuracy
  may partly measure those properties; the within-class error analysis shows the detector's errors follow them.
* **In-sample choices.** Operating points chosen under an FPR budget, and any reading of the error analysis, use
  the same data they describe. Only the cross-validated fusion model is protected against this.
* **Generalisation.** Results hold for these datasets only. They are not a general accuracy claim, and newer
  generators may behave differently.
* **Pretrained models.** The detectors' own training data is not under our control and may overlap with public
  evaluation sets; this cannot be ruled out.
* **Incomplete comparison.** Until Smaug and UnivFD are evaluated, no claim is made about which detector or
  combination is best.

## 12. Reproducing the results

```bash
cd backend
# evaluation (loads models; one detector per process when memory is short)
python -m app.research.evaluate --manifest E:/TrustWave/datasets/commfor_pilot/manifest.csv --cache E:/TrustWave/temp/eval_cache --only detectra
# statistics, dataset audit and error analysis (no model)
python -m app.research.statistical research_results/20261220T212327Z-df46ce0d.json
python -m app.research.dataset_audit --manifest E:/TrustWave/datasets/commfor_pilot/manifest.csv
python -m app.research.error_analysis --result 20261220T212327Z-df46ce0d
```

Result files are named `<UTC timestamp>-<random suffix>.json` and listed in [PHASE8_REPORT.md](PHASE8_REPORT.md).
Because every seed is fixed and every statistic is computed from the stored answers, the no-model steps reproduce
the published numbers exactly.
