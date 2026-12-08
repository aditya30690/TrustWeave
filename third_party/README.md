# Third-party components

These projects are used by TrustWeave but are **not stored in this repository**. `scripts/setup_third_party.ps1`
clones them at the exact commits TrustWeave was developed and tested with.

| Component | Used for | Upstream | Pinned commit | Licence |
|---|---|---|---|---|
| DeepGuard | Face-deepfake video analysis (optional) | https://github.com/HanMoonSub/DeepGuard | `d4a896f` | MIT |
| UnivFD (UniversalFakeDetect) | AI-generated image detection | https://github.com/WisconsinAIVision/UniversalFakeDetect | `030495a` | MIT |
| AASIST | Synthetic-voice (spoof) detection | https://github.com/clovaai/aasist | `a04c986` | MIT |

Model weights downloaded at runtime: Detectra-OpenFake (`s-gehring/detectra-openfake`) and Smaug
(`abacusai/Smaug-AI-Image-Detector`) from Hugging Face; check each model card for its licence before
redistributing weights. The DeepGuard checkpoint `ms_eff_gcvit_b0_celeb_df_v2.bin` comes from the DeepGuard
v0.1.0 GitHub release.

`patches/deepguard-face-detector-cpu.patch` is TrustWeave's only change to third-party code: it runs DeepGuard's
YOLO face detector on the CPU so it does not compete with the image detectors for GPU memory.
