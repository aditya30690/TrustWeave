# Phase 8 — Scientific evaluation and validation (status 2026-12-28)

**Status: INCOMPLETE.** Detectra and VoiceGuard have genuine pilot results. Smaug and UnivFD have not been
evaluated yet because the laptop does not have enough free memory, so the three-detector comparison, majority
voting, fusion and multi-detector robustness results do not exist yet. The numbers below are the only measured
results; none of them are estimates.

## 1. Datasets (small, balanced pilots; legally accessible)

| Pilot | Source and licence | Size | Sampling |
|---|---|---|---|
| Image | OwensLab/CommunityForensics-Eval (CompEval), CC BY-NC-SA 4.0, fetched through the Hugging Face rows API | 30 real + 30 AI (199 MB, `datasets/commfor_pilot`) | seed 20261221; at most 3 AI images per generator, 10 per real source; provenance in `sources.csv` |
| Voice | In-the-Wild audio deepfake dataset (HTTP range reads of single clips) | 20 bona fide + 20 spoof (`datasets/itw_pilot`) | seeded, balanced |
| Lip-sync | GRID audio-visual corpus, speakers s1–s6 | 36 videos (`datasets/grid_pilot`) | aligned, shifted and swapped-audio variants made in memory |

Leakage control: detectors are pretrained and never fitted on the pilots. Adaptive logistic fusion uses stratified
k-fold cross-validation, so no image is scored by a model fitted on it.

## 2. Results

### Detectra-OpenFake, image pilot (60 images) — `research_results/20261220T212327Z-df46ce0d.json`
- Accuracy 78.3%, precision 79.3%, recall 76.7%, F1 78.0%, specificity 80.0% (TP 23, FP 6, TN 24, FN 7).
  Mean time 244 ms per image.
- Robustness (quick set, 9 transforms): noise σ=15 → recall 40%; JPEG 30 → recall 56.7%; blur r=2 → specificity
  60%; resize 50% → unchanged.
- The file is marked *incomplete* (Smaug/UnivFD not run), so its vote and fusion rows are not valid comparisons.

### VoiceGuard (AASIST), voice pilot (40 clips) — `research_results/20261220T205714Z-ea99af62.json`
- Accuracy 62.5%, precision 60%, recall 75%, F1 66.7%, specificity 50% (TP 15, FP 10, TN 10, FN 5). Median 133 ms.

### Statistical evaluation of the existing pilot results (P8.3, computed 2026-12-28)
Computed read-only from the per-sample scores recorded in the two result files (no model run; the files are
unchanged). 95 % percentile-bootstrap intervals, 2000 resamples, seed 20261220. Definitions:
`docs/research/STATISTICS.md`.

| Metric | Detectra (60 images) | VoiceGuard (40 clips) |
|---|---|---|
| ROC-AUC | 0.899 [0.806, 0.963] | 0.633 [0.453, 0.795] |
| PR-AUC (average precision) | 0.924 [0.848, 0.974] | 0.621 [0.430, 0.826] |
| Brier score | 0.146 [0.081, 0.225] | 0.318 [0.197, 0.438] |
| ECE (10 bins) / MCE | 0.128 [0.081, 0.239] / 0.656 | 0.283 [0.182, 0.461] / 0.518 |
| Accuracy | 78.3 % [66.7, 88.3] | 62.5 % [47.5, 77.5] |
| Precision | 79.3 % [63.2, 92.9] | 60.0 % [40.0, 79.2] |
| Recall | 76.7 % [60.7, 91.3] | 75.0 % [53.3, 93.3] |
| F1 | 78.0 % [64.3, 88.5] | 66.7 % [48.8, 80.0] |
| Specificity | 80.0 % [65.4, 93.6] | 50.0 % [28.6, 72.2] |

Reading: Detectra ranks AI above real images well (AUC ≈ 0.90), better than its 78 % accuracy at the fixed 0.5
threshold suggests, but its probabilities are over-confident: most scores sit near 0 or 1 (19 images below 0.1, 22 above 0.9). Of the 19 scored below 0.1, 3 (16 %) were AI images. The largest gap (MCE 0.66) is a bin of only 4 images with a mean probability of 0.66, none of which were AI. VoiceGuard's AUC
interval includes 0.5 at its lower end (0.45), so on this pilot it is not clearly better than chance at ranking.
The intervals are wide because the pilots are small. The point estimates match the previously reported metrics
exactly, and both AUCs were cross-checked by brute-force pair counting.
**McNemar tests need at least two methods on the same samples, so none exist yet.** The image pilot has only
Detectra (Smaug/UnivFD pending), and the voice pilot has a single model.

### Validation studies — `research_results/validation/`
- **Lip-sync (GRID, 36 videos):** shifted audio flagged 21/24 (direction correct 18/24); swapped audio 6/6 not
  read as consistent; aligned videos falsely flagged 3/6.
- **Manipulation regions (15 spliced + 15 unedited):** top patch covered the splice 13/15 (≈7 expected by
  chance); regional signal in 9/15 spliced vs 3/15 unedited.
- **Explainability deletion test (10 images):** removing the top cells beat random cells 7/10; blurring as the
  deletion method confounded the test (scores sometimes rose), so this is weak evidence.

## 3. Model versions and answer-cache integrity

Each detector runs in its own process; answers are cached on disk (`temp/eval_cache/<detector>/<key>.json`). The
key is the SHA-256 of the exact decoded pixels, so every transformed copy has its own key.

- Every new answer records `_model` = `model_id@revision` (Hugging Face revision for Detectra and Smaug; SHA-256 of
  the checkpoint for UnivFD).
- An answer is reused **only** if its `_model` equals the current version. Unversioned or other-version answers are
  never relabelled; they are recomputed.
- `python -m app.research.evaluate --manifest … --robustness quick --cache … --verify-cache <detectors|none>`
  recomputes all expected keys (60 images × (1 + 9 transforms) = 600) and reports per detector: present, missing,
  unexpected, current, untrusted (unversioned / other version), and an optional spot check that re-runs the
  detector on 5 cached inputs. Exit code 0 only when every detector is complete and the spot checks pass; 2 when
  work remains.
- `backend/scripts/run_phase8.ps1` runs this check first, recomputes missing/untrusted answers one detector at a
  time (each behind a free-memory gate, plus the production memory guard inside the process), re-checks after each
  pass, and builds the experiment only when all three detectors are complete.

**Detectra cache history.** The original 600 answers had no version field. They were not relabelled: all 600 were
recomputed with `s-gehring/detectra-openfake@c84565e5bf89…` on 2026-12-28 (originals kept in
`temp/eval_cache_detectra_unversioned/`). Old and new answers are identical (max score difference 0.0, 0
prediction changes), which independently confirms the earlier Detectra-only results.

| Detector | Current-version answers | Missing | Untrusted | Unexpected |
|---|---|---|---|---|
| Detectra (`@c84565e5…`) | 600 / 600 | 0 | 0 | 0 |
| Smaug (`@c7c95951…`) | 0 / 600 | 600 | 0 | 0 |
| UnivFD (weights `4771007457…`) | 0 / 600 | 600 | 0 | 0 |

## 4. Blocked and remaining work

| Item | Blocker | Need |
|---|---|---|
| Smaug pass (600 answers) | free commit memory | ≥ 4.8 GB free. Measured 3.6 GB at the last check (28 Dec, 19:00) → **short 1.2 GB** |
| UnivFD pass (600 answers) | free commit memory | ≥ 5.6 GB free → **short 2.0 GB** |
| 3-detector comparison, majority vote, mean / confidence-weighted / adaptive logistic fusion, multi-detector robustness; their AUC/PR-AUC/Brier/ECE with CIs and McNemar tests between all methods | needs both passes | produced automatically by the runner's final step (no model load) |

**How the requirement is derived (measured 2026-12-28, no model loaded):** evaluator process 0.09 GB + PyTorch
start-up (import 1.20 GB, torchvision 0.08 GB, CUDA context 0.22 GB for Smaug) + the production load headroom
(Smaug 3.0 GB, UnivFD 4.0 GB; now re-checked after PyTorch is imported) + 0.2 GB margin.

**Memory optimisations (outputs unchanged):**
- numpy's OpenBLAS reserved ~30 MB per CPU thread at import (0.47 GB on 16 threads) in every Python process. The
  default is now one thread (`app/__init__.py`; an explicit `OPENBLAS_NUM_THREADS` still wins). The app's BLAS
  calls (32×32 DCT, `np.corrcoef`) gave bit-identical results with 1 and 16 threads, and a Detectra re-run matched
  the cache exactly. Idle backend 0.66 → 0.18 GB; evaluator 0.56 → 0.09 GB.
- UnivFD releases CLIP's text encoder after loading (~123 M parameters, ~0.49 GB in float32). It only uses
  `encode_image`, so its scores are bit-identical (tested on a small CLIP).
- The headroom guard now runs again after `import torch` (~1.2 GB), so it reflects the memory left for the model.
- What limits the laptop: 15.4 GB RAM, a 29.6 GB commit limit (system-managed pagefile, not changed). The largest
  users at the last check were Chrome 5.4 GB, Lavender Studio (pythonw) 3.6 GB, VS Code 3.5 GB, Brave 1.4 GB and
  WebView2 1.3 GB. None were stopped.

To finish: close memory-heavy programs (e.g. browser windows, other Python apps) until the runner's check passes,
then run `powershell -ExecutionPolicy Bypass -File E:\TrustWave\backend\scripts\run_phase8.ps1`. It resumes and
never skips the memory guards.

## 5. Limitations
Pilots are small (60 images, 40 clips, 36 videos), so confidence intervals are wide. Results are for these
datasets only. They do not prove general accuracy, and no thresholds were tuned on them.
