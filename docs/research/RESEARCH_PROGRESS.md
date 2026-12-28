# TrustWeave research progress (2026-12-28)

Legend: **Implemented** = code works and is tested with mock inputs · **Evaluated** = measured on a real labelled
pilot · **Incomplete** · **Blocked**.

| Phase | Topic | Status | Evidence |
|---|---|---|---|
| 1–2 | Research Lab, experiment runner, metrics (accuracy, precision, recall, F1, specificity, confusion matrix; no ROC/AUC or calibration yet), CSV/PDF export | Implemented | `app/research/evaluate.py`, Research Lab UI |
| 3 | Fusion: mean probability, confidence-weighted vote, adaptive logistic (stratified k-fold CV) vs production 2-of-3 majority vote | Implemented; **not yet evaluated** (needs Smaug + UnivFD) | `app/research/fusion.py` |
| 4 | Robustness: JPEG, resize, noise, blur, crop, rotation, brightness, contrast, simulated social-media upload | Evaluated for Detectra only | Phase 8 report §2 |
| 5 | Explainability (occlusion heatmaps) | Implemented; deletion test 7/10 (weak, confounded) | `validation/` xai study |
| 6 | Manipulation-region localisation | Implemented; splice study 13/15 top-patch hits | `validation/` regions study |
| 7 | Audio–video consistency / lip-sync (YOLOv8n-face mouth motion vs speech-band energy, ±1 s lag search) | Implemented; GRID study 21/24 shifts flagged, 3/6 false flags | `app/research/avsync.py` |
| 8 | Scientific evaluation on legal pilots | **Incomplete**: Detectra + VoiceGuard evaluated; Smaug/UnivFD **blocked by memory** | `docs/research/PHASE8_REPORT.md` |

Production behaviour is unchanged by the research code: same models, thresholds, preprocessing and majority vote.

## Future work
1. Finish the Smaug and UnivFD passes, then the comparison, fusion and robustness tables.
2. Larger pilots (hundreds of samples per class) with confidence intervals.
3. Better deletion method for the explainability test (e.g. inpainting instead of blur).
4. Calibrated thresholds for fusion, validated on a held-out set.
