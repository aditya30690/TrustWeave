#!/usr/bin/env sh
# Linux/macOS/container version of setup_third_party.ps1: third-party model code at the exact tested commits,
# TrustWeave's one-line DeepGuard patch, and the DeepGuard checkpoint. Run from the repository root.
set -eu
root=$(pwd)

pinned() { # url dir commit
  if [ -d "$2" ]; then echo "skip  $2 (already present)"; return; fi
  git clone --quiet "$1" "$2"
  git -C "$2" checkout --quiet "$3"
  echo "ok    $2 @ $3"
}

pinned https://github.com/HanMoonSub/DeepGuard.git backend/deepguard_source d4a896f
if git -C backend/deepguard_source apply --check "$root/third_party/patches/deepguard-face-detector-cpu.patch" 2>/dev/null; then
  git -C backend/deepguard_source apply "$root/third_party/patches/deepguard-face-detector-cpu.patch"
fi
pinned https://github.com/WisconsinAIVision/UniversalFakeDetect.git backend/univfd 030495a
pinned https://github.com/clovaai/aasist.git voice_detection/aasist_source a04c986

ckpt=backend/models/deepguard/ms_eff_gcvit_b0_celeb_df_v2.bin
if [ ! -f "$ckpt" ]; then
  mkdir -p "$(dirname "$ckpt")"
  curl -fsSL -o "$ckpt" https://github.com/HanMoonSub/DeepGuard/releases/download/v0.1.0/ms_eff_gcvit_b0_celeb_df_v2.bin
  echo "ok    $ckpt"
fi
