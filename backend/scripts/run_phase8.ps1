<#
Completes the Phase 8 image pilot: Smaug and UnivFD, each in its own process, then builds the full experiment
(three detectors, majority vote, fusion, robustness) from the answer cache. Answers are checked against the exact inputs and model versions first.
Each pass starts only when Windows has enough free commit memory; otherwise it stops and says how much is missing.
The production memory guard inside each pass stays active. Nothing is downloaded.

    powershell -ExecutionPolicy Bypass -File E:\TrustWave\backend\scripts\run_phase8.ps1
#>
$ErrorActionPreference = 'Stop'
$Backend = Split-Path $PSScriptRoot -Parent
$Python = Join-Path $Backend '.venv\Scripts\python.exe'
$Manifest = 'E:/TrustWave/datasets/commfor_pilot/manifest.csv'
$Cache = 'E:/TrustWave/temp/eval_cache'
# Free commit memory needed before a pass starts, measured 2026-12-28 on this laptop (no model loaded):
#   evaluator process 0.09 GB (numpy's OpenBLAS limited to one thread; was 0.56 GB)
#   + PyTorch start-up: import 1.20 GB, + torchvision 0.08, + CUDA context 0.22 (Smaug runs on the GPU)
#   + the production load headroom (model_memory: Smaug 3.0 GB, UnivFD 4.0 GB), re-checked after PyTorch loads
#   + 0.2 GB margin.  Smaug 0.09+1.50+3.0+0.2 = 4.8;  UnivFD 0.09+1.28+4.0+0.2 = 5.6;  Detectra (ONNX) 1.5.
$Need = @{ detectra = 1.5; smaug = 4.8; univfd = 5.6 }

function Get-FreeCommitGB { [math]::Round((Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory / 1MB, 1) }

Set-Location $Backend
# Key-exact check: every image and every transformed copy (recomputed pixel keys) must have an answer recorded
# with the current model version. Missing, unversioned or other-version answers are recomputed, never relabelled.
function Get-CacheReport {
    $json = (& $Python -m app.research.evaluate --manifest $Manifest --robustness quick --cache $Cache --verify-cache none) -join "`n"
    # exit 2 = the check ran and found work to do (missing / unversioned / stale answers); anything else is a failure
    if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 2) { Write-Host "Cache check failed (exit code $LASTEXITCODE)."; exit 1 }
    $json | ConvertFrom-Json
}
$report = Get-CacheReport
foreach ($d in 'detectra', 'smaug', 'univfd') {
    $r = $report.detectors.$d
    if ($r.unexpected -gt 0) { Write-Host "Note: $d has $($r.unexpected) cached answers for other inputs (ignored)." }
    if ($r.complete) { Write-Host "$d complete ($($r.current) answers, $($r.current_model))."; continue }
    $free = Get-FreeCommitGB
    if ($free -lt $Need[$d]) {
        Write-Host "Not starting $d ($($r.missing) missing, $($r.untrusted) untrusted): $free GB free, needs about $($Need[$d]) GB. Short by $([math]::Round($Need[$d] - $free, 1)) GB."
        exit 1
    }
    Write-Host "Running $d ($free GB free; $($r.missing) missing, $($r.untrusted) to recompute)..."
    & $Python -m app.research.evaluate --manifest $Manifest --robustness quick --cache $Cache --only $d
    if ($LASTEXITCODE -ne 0) { Write-Host "$d pass failed (exit code $LASTEXITCODE); cached answers are kept, run this again."; exit 1 }
    $r = (Get-CacheReport).detectors.$d
    if (-not $r.complete) { Write-Host "$d has only $($r.current) current answers (the memory guard refused some). Run this again later; it resumes."; exit 1 }
}
Write-Host 'Building the full experiment from the cache (no model loads)...'
& $Python -m app.research.evaluate --manifest $Manifest --robustness quick --cache $Cache `
    --name 'Image pilot: Community Forensics CompEval (30 real + 30 AI), all detectors' `
    --description 'OwensLab/CommunityForensics-Eval (CompEval), CC BY-NC-SA 4.0; seeded sample (seed 20261221), max 3 AI images per generator, 10 per real source; provenance in sources.csv. Each detector run in its own process (answer cache).'
if ($LASTEXITCODE -ne 0) { Write-Host "Building the experiment failed (exit code $LASTEXITCODE)."; exit 1 }
Write-Host 'Done. The new experiment appears in the Research Lab; the earlier Detectra-only one stays for reference.'
