<#
Completes the Phase 8 image pilot: Smaug and UnivFD, each in its own process, then builds the full experiment
(three detectors, majority vote, fusion, robustness) from the answer cache. Detectra's answers are already cached.
Each pass starts only when Windows has enough free commit memory; otherwise it stops and says how much is missing.
The production memory guard inside each pass stays active. Nothing is downloaded.

    powershell -ExecutionPolicy Bypass -File E:\TrustWave\backend\scripts\run_phase8.ps1
#>
$ErrorActionPreference = 'Stop'
$Backend = Split-Path $PSScriptRoot -Parent
$Python = Join-Path $Backend '.venv\Scripts\python.exe'
$Manifest = 'E:/TrustWave/datasets/commfor_pilot/manifest.csv'
$Cache = 'E:/TrustWave/temp/eval_cache'
# Model need (production guard) + about 1.8 GB for PyTorch/CUDA start-up in a fresh process.
$Need = @{ smaug = 4.8; univfd = 5.8 }

function Get-FreeCommitGB { [math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory / 1MB, 1) }

Set-Location $Backend
foreach ($d in 'smaug', 'univfd') {
    $done = (Get-ChildItem (Join-Path $Cache $d) -Filter *.json -ErrorAction SilentlyContinue).Count
    if ($done -ge 600) { Write-Host "$d already complete ($done cached answers)."; continue }
    $free = Get-FreeCommitGB
    if ($free -lt $Need[$d]) {
        Write-Host "Not starting $d : $free GB free, needs about $($Need[$d]) GB. Close other programs and run this again."
        exit 1
    }
    Write-Host "Running $d ($free GB free)..."
    & $Python -m app.research.evaluate --manifest $Manifest --robustness quick --cache $Cache --only $d
    $done = (Get-ChildItem (Join-Path $Cache $d) -Filter *.json -ErrorAction SilentlyContinue).Count
    if ($done -lt 600) { Write-Host "$d finished only $done of 600 answers (memory guard refused some). Run this again later."; exit 1 }
}
Write-Host 'Building the full experiment from the cache (no model loads)...'
& $Python -m app.research.evaluate --manifest $Manifest --robustness quick --cache $Cache `
    --name 'Image pilot: Community Forensics CompEval (30 real + 30 AI), all detectors' `
    --description 'OwensLab/CommunityForensics-Eval (CompEval), CC BY-NC-SA 4.0; seeded sample (seed 20261221), max 3 AI images per generator, 10 per real source; provenance in sources.csv. Each detector run in its own process (answer cache).'
Write-Host 'Done. The new experiment appears in the Research Lab; the earlier Detectra-only one stays for reference.'
