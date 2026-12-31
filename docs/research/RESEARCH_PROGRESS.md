# TrustWeave research progress (2026-12-30)

Legend: **Implemented** = code works and is tested with mock inputs · **Evaluated** = measured on a real labelled
pilot · **Incomplete** · **Blocked**.

| Phase | Topic | Status | Evidence |
|---|---|---|---|
| 1–2 | Research Lab, experiment runner, metrics (accuracy, precision, recall, F1, specificity, confusion matrix), CSV/PDF export | Implemented | `app/research/evaluate.py`, Research Lab UI |
| 3 | Fusion: mean probability, confidence-weighted vote, adaptive logistic (stratified k-fold CV) vs production 2-of-3 majority vote | Implemented; **not yet evaluated** (needs Smaug + UnivFD) | `app/research/fusion.py` |
| 4 | Robustness: JPEG, resize, noise, blur, crop, rotation, brightness, contrast, simulated social-media upload | Evaluated for Detectra only | Phase 8 report §2 |
| 5 | Explainability (occlusion heatmaps) | Implemented; deletion test 7/10 (weak, confounded) | `validation/` xai study |
| 6 | Manipulation-region localisation | Implemented; splice study 13/15 top-patch hits | `validation/` regions study |
| 7 | Audio–video consistency / lip-sync (YOLOv8n-face mouth motion vs speech-band energy, ±1 s lag search) | Implemented; GRID study 21/24 shifts flagged, 3/6 false flags | `app/research/avsync.py` |
| P8.3 / W.1 | Statistics: ROC-AUC, PR-AUC, Brier, ECE/MCE with reliability diagrams, bootstrap 95 % intervals, exact McNemar with Holm; Research Lab charts and CSV/PDF | Implemented; computed for Detectra and VoiceGuard | `app/research/statistical.py`, `docs/research/STATISTICS.md` |
| W.3 | Model cards per detector (Detectra, Smaug, UnivFD, VoiceGuard): author-reported facts kept apart from TrustWeave's own measurements; a measurement is marked current only if its result file recorded the installed model version | Implemented | `app/research/model_cards.py`, `GET /api/research/model-cards`, Research Lab |
| Operating points | Accuracy / TPR / FPR at threshold 0.50, <= 1 % FPR, <= 5 % FPR and (Detectra) the authors' 0.95, read from stored ROC points in the Research Lab statistics view | Implemented; Detectra pilot: 0.50 -> 78.3 % (FPR 20 %), 0.95 -> 83.3 % (FPR 0 %); FPR budgets are in-sample (optimistic) | `frontend/src/api/researchFormat.js`, `docs/research/STATISTICS.md` |
| Dataset audit | Dataset Quality & Bias Monitor: class / generator / architecture / source balance, exact (SHA-256) and near (pHash, SSIM-confirmed) duplicates with cross-class and cross-split leakage flags, per-class format / extension / resolution / JPEG quality / camera-metadata distributions, and shortcut warnings (property-only accuracy vs guessing, Cramér's V). No model loaded; streams one image at a time | Implemented; run on `commfor_pilot`: no duplicates, **format confound** (format alone predicts the label for 90 %, with resolution 97 %), resolution, JPEG quality and camera metadata moderate | `app/research/dataset_audit.py`, `GET /api/research/dataset-audits`, Research Lab |
| Error analysis (R.E) | Per-method list of false positives and missed AI images (most confident first, with format / resolution / JPEG quality / camera metadata and generator / architecture / real source), within-class error rates by property, and Fisher exact tests of the two largest groups per class and property with Holm correction. Reads stored predictions only (no model); checks the dataset fingerprint. Image experiments only | Implemented; Detectra pilot: 13 errors (6 FP, 7 missed, 4 confident). 5 of 6 FPs are RAISE TIFF photos with camera metadata (real TIFF 5/10 vs JPEG 1/19, p = 0.011); missed: PixDiff (Hourglass) 3/3, GAN 3/4 vs commercial 1/18 (p = 0.010); AI < 512 px 3/4 vs 4/26 (p = 0.031). **None survives Holm (smallest adjusted p ≈ 0.11)**; in-sample, groups of 3-10 images, so leads to test on a larger set, consistent with the dataset audit's format confound | `app/research/error_analysis.py`, `GET /api/research/error-analyses`, Research Lab |
| 8 | Scientific evaluation on legal pilots | **Incomplete**: Detectra + VoiceGuard evaluated; Smaug/UnivFD **blocked by memory** | `docs/research/PHASE8_REPORT.md` |

Production behaviour is unchanged by the research code: same models, thresholds, preprocessing and majority vote.

## Future work
1. Finish the Smaug and UnivFD passes, then the comparison, fusion and robustness tables.
2. Larger pilots (hundreds of samples per class) with confidence intervals.
3. Better deletion method for the explainability test (e.g. inpainting instead of blur).
4. Calibrated thresholds for fusion, validated on a held-out set.
