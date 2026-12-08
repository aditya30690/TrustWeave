<#
  Restores the third-party model code and weights that are NOT stored in this repository (licence and size reasons).
  Run from the repository root in PowerShell:   .\scripts\setup_third_party.ps1
  Requires git. Downloads about 40 MB of source plus the DeepGuard checkpoint (~35 MB).
  Detectra and Smaug weights are downloaded automatically from Hugging Face on first use by the backend.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

function Get-Pinned($url, $dir, $commit) {
  $target = Join-Path $root $dir
  if (Test-Path $target) { Write-Host "skip  $dir (already present)"; return }
  git clone --quiet $url $target
  git -C $target checkout --quiet $commit
  Write-Host "ok    $dir @ $commit"
}

# MIT licence — DeepGuard (face deepfake video detector)
Get-Pinned 'https://github.com/HanMoonSub/DeepGuard.git' 'backend/deepguard_source' 'd4a896f'
# TrustWeave runs DeepGuard's face detector on the CPU (one-line change)
git -C (Join-Path $root 'backend/deepguard_source') apply --check (Join-Path $root 'third_party/patches/deepguard-face-detector-cpu.patch') 2>$null
if ($LASTEXITCODE -eq 0) { git -C (Join-Path $root 'backend/deepguard_source') apply (Join-Path $root 'third_party/patches/deepguard-face-detector-cpu.patch') }

# MIT licence — UnivFD / UniversalFakeDetect (includes pretrained_weights/fc_weights.pth)
Get-Pinned 'https://github.com/WisconsinAIVision/UniversalFakeDetect.git' 'backend/univfd' '030495a'

# MIT licence — AASIST (includes models/weights/AASIST.pth)
Get-Pinned 'https://github.com/clovaai/aasist.git' 'voice_detection/aasist_source' 'a04c986'

# DeepGuard checkpoint (GitHub release asset of the DeepGuard project)
$ckptDir = Join-Path $root 'backend/models/deepguard'
$ckpt = Join-Path $ckptDir 'ms_eff_gcvit_b0_celeb_df_v2.bin'
if (-not (Test-Path $ckpt)) {
  New-Item -ItemType Directory -Force $ckptDir | Out-Null
  Invoke-WebRequest 'https://github.com/HanMoonSub/DeepGuard/releases/download/v0.1.0/ms_eff_gcvit_b0_celeb_df_v2.bin' -OutFile $ckpt
  Write-Host "ok    backend/models/deepguard/ms_eff_gcvit_b0_celeb_df_v2.bin"
} else { Write-Host "skip  DeepGuard checkpoint (already present)" }
