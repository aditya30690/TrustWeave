"""Research Lab API: read-only access to saved offline experiments, plus on-demand explanation and region-scan jobs
(the only research endpoints that run a model, one job at a time; see app/research/jobs.py)."""

from __future__ import annotations

import json
import os
import tempfile
from collections import Counter
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from starlette.concurrency import run_in_threadpool

from app.api.auth import current_user
from app.models.user import User
from app.api.ai_image_analysis import InvalidImage, load_rgb_image
from app.research import avsync, dataset_audit, error_analysis, evaluate, explain, jobs, model_cards, regions, statistical
from app.services.video_frame_extractor import VideoError, inspect_video
from app.services.model_memory import available_commit_gb

router = APIRouter(prefix="/api/research", tags=["research"])

PLANNED = [
    {"key": "adaptive_fusion", "title": "Adaptive model fusion", "status": "experimental"},
    {"key": "robustness", "title": "Robustness testing (compression, resizing, noise)", "status": "experimental"},
    {"key": "explainability", "title": "Explainable AI (occlusion / gradient attribution maps)", "status": "experimental"},
    {"key": "regions", "title": "Partial manipulation screening (regional AI signals)", "status": "experimental"},
    {"key": "avsync", "title": "Audio-video consistency and lip-sync screening", "status": "experimental"},
]


def _load(path) -> dict | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) and evaluate.RESULT_ID.match(str(data.get("id", ""))) else None


@router.get("/experiments")
async def list_experiments(user: User = Depends(current_user)):
    items = []
    if evaluate.RESULTS_DIR.is_dir():
        for path in sorted(evaluate.RESULTS_DIR.glob("*.json"), reverse=True):
            data = _load(path)
            if data:
                items.append({**{k: data.get(k) for k in ("id", "name", "created_at", "dataset", "metrics", "mock", "modality")},
                              "robustness": bool(data.get("robustness"))})
    return {"experiments": items, "methods": list(evaluate.METHODS), "planned": PLANNED, "explainability": capabilities()}


@router.get("/validations")
async def list_validations(user: User = Depends(current_user)):
    """Phase 8 controlled validation studies (app/research/validate.py), newest first. Read-only."""
    folder = evaluate.RESULTS_DIR / "validation"
    studies = [d for d in (_load(p) for p in sorted(folder.glob("*.json"), reverse=True)) if d] if folder.is_dir() else []
    return {"studies": studies}


# Statistics for results saved before P8.3 (no "statistics" block): computed from the samples recorded in the file,
# cached until the file changes, never written back (result files stay exactly as produced).
_STATS_CACHE: dict[tuple[str, int], dict] = {}
MAX_ON_REQUEST_SAMPLES = 5000


def _with_statistics(data: dict, path: Path) -> dict:
    if data.get("statistics"):
        data["statistics_origin"] = "stored with the experiment"
        return data
    samples = data.get("samples") or []
    if not samples or len(samples) > MAX_ON_REQUEST_SAMPLES:
        return data
    key = (str(path), path.stat().st_mtime_ns)
    if key not in _STATS_CACHE:
        for stale in [k for k in _STATS_CACHE if k[0] == key[0]] + list(_STATS_CACHE)[:max(0, len(_STATS_CACHE) - 7)]:
            _STATS_CACHE.pop(stale, None)  # an older version of this file, and anything beyond the 8 most recent
        _STATS_CACHE[key] = statistical.statistics_for_result(data)
    data["statistics"] = _STATS_CACHE[key]
    data["statistics_origin"] = "computed on request from the samples recorded in the result file (file unchanged)"
    return data


@router.get("/dataset-audits")
async def list_dataset_audits(user: User = Depends(current_user)):
    """Dataset Quality & Bias Monitor reports (app/research/dataset_audit.py), newest first. Read-only: audits are
    produced offline by the CLI; this only reads the saved JSON files."""
    folder = dataset_audit.AUDITS_DIR
    items = []
    if folder.is_dir():
        for path in sorted(folder.glob("*.json"), reverse=True):
            data = _load(path)
            if data and data.get("kind") == "dataset_audit":
                items.append({"id": data["id"], "name": data.get("name"), "created_at": data.get("created_at"),
                              "dataset": {k: data.get("dataset", {}).get(k) for k in ("name", "audited", "rows")},
                              "warnings": Counter(w.get("severity") for w in data.get("warnings", []))})
    return {"audits": items}


@router.get("/dataset-audits/{audit_id}")
async def get_dataset_audit(audit_id: str, user: User = Depends(current_user)):
    if not evaluate.RESULT_ID.match(audit_id):
        raise HTTPException(status_code=404, detail="Dataset audit not found.")
    data = _load(dataset_audit.AUDITS_DIR / f"{audit_id}.json")
    if not data or data.get("kind") != "dataset_audit":
        raise HTTPException(status_code=404, detail="Dataset audit not found.")
    return data


@router.get("/error-analyses")
async def list_error_analyses(user: User = Depends(current_user)):
    """R.E error analyses (app/research/error_analysis.py), newest first. Read-only: produced offline by the CLI."""
    folder = error_analysis.ANALYSES_DIR
    items = []
    if folder.is_dir():
        for path in sorted(folder.glob("*.json"), reverse=True):
            data = _load(path)
            if data and data.get("kind") == "error_analysis":
                items.append({"id": data["id"], "created_at": data.get("created_at"), "experiment": data.get("experiment"),
                              "errors": {m: v.get("errors") for m, v in (data.get("methods") or {}).items()}})
    return {"analyses": items}


@router.get("/error-analyses/{analysis_id}")
async def get_error_analysis(analysis_id: str, user: User = Depends(current_user)):
    if not evaluate.RESULT_ID.match(analysis_id):
        raise HTTPException(status_code=404, detail="Error analysis not found.")
    data = _load(error_analysis.ANALYSES_DIR / f"{analysis_id}.json")
    if not data or data.get("kind") != "error_analysis":
        raise HTTPException(status_code=404, detail="Error analysis not found.")
    return data


@router.get("/experiments/{experiment_id}")
async def get_experiment(experiment_id: str, user: User = Depends(current_user)):
    if not evaluate.RESULT_ID.match(experiment_id):
        raise HTTPException(status_code=404, detail="Experiment not found.")
    path = evaluate.RESULTS_DIR / f"{experiment_id}.json"
    data = _load(path)
    if not data:
        raise HTTPException(status_code=404, detail="Experiment not found.")
    return await run_in_threadpool(_with_statistics, data, path)  # pure Python, a second or two at most


@router.get("/model-cards")
async def get_model_cards(user: User = Depends(current_user)):
    """W.3: one card per production detector (author-reported facts, how TrustWeave uses it, installed version and
    the metrics measured in saved experiments, with their version status). Reads files only; loads no model."""
    return await run_in_threadpool(lambda: model_cards.build(model_cards.load_results(_load, _with_statistics)))


# ---------- Phases 5-6: explanations and region scans, on demand ----------
# One analysis runs at a time (app/research/jobs.py: time limit, free-memory check, results expire). Images are
# decoded exactly like production verification (orientation, transparency, size limits) and kept in memory only.
# Normal verification never calls these endpoints.

MAX_UPLOAD_BYTES = 12 * 1024 * 1024
MAX_VIDEO_BYTES = 50 * 1024 * 1024  # same limit and formats as production video verification
VIDEO_TYPES = {".mp4", ".webm"}
TMP_DIR = Path(__file__).resolve().parents[2] / "tmp" / "research"  # on the project drive; git-ignored


def capabilities() -> dict:
    return {"detectors": explain.SUPPORT, "methods": explain.METHODS, "grids": list(explain.GRID_CHOICES),
            "default_grid": explain.DEFAULT_GRID, "limitations": explain.LIMITATIONS,
            "regions": {"densities": {k: v["label"] for k, v in regions.DENSITIES.items()},
                        "limitations": regions.LIMITATIONS},
            "avsync": {"max_mb": MAX_VIDEO_BYTES // (1024 * 1024), "max_seconds": avsync.MAX_ANALYSED_SECONDS,
                       "formats": sorted(VIDEO_TYPES), "limitations": avsync.LIMITATIONS},
            "max_job_minutes": jobs.MAX_SECONDS // 60}


def _owner(user) -> str:
    return str(getattr(user, "id", id(user)))


async def _read_image(file: UploadFile):
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Image is larger than 12 MB.")
    try:
        image, _info = load_rgb_image(data)
        return image
    except InvalidImage as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=400, detail="Unsupported or damaged image.") from error


def _submit(user, kind, work, meta) -> dict:
    try:
        job_id = jobs.submit(_owner(user), kind, work, memory=available_commit_gb, meta=meta)
    except jobs.JobBusy as error:
        raise HTTPException(status_code=429, detail=str(error)) from error
    except jobs.LowMemory as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    return {"job": job_id, "status": "running"}


@router.post("/explain", status_code=202)
async def start_explanation(
    file: UploadFile = File(...),
    detector: str = Form(...),
    method: str = Form("occlusion"),
    grid: int = Form(explain.DEFAULT_GRID),
    user: User = Depends(current_user),
):
    try:
        explain.check_supported(detector, method)
    except explain.Unsupported as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if grid not in explain.GRID_CHOICES:
        raise HTTPException(status_code=400, detail=f"Grid must be one of {list(explain.GRID_CHOICES)}.")
    image = await _read_image(file)
    return _submit(user, "explain", lambda check: explain.explain(image, detector, method, grid, check=check),
                   {"detector": detector, "method": method, "grid": grid})


@router.post("/regions", status_code=202)
async def start_region_scan(
    file: UploadFile = File(...),
    detectors: str = Form(...),
    density: str = Form("coarse"),
    user: User = Depends(current_user),
):
    chosen = list(dict.fromkeys(d.strip() for d in detectors.split(",") if d.strip()))
    if not chosen or len(chosen) > regions.MAX_DETECTORS or any(d not in explain.SUPPORT for d in chosen):
        raise HTTPException(status_code=400, detail="Choose 1 to 3 of: detectra, smaug, univfd.")
    if density not in regions.DENSITIES:
        raise HTTPException(status_code=400, detail=f"Density must be one of {list(regions.DENSITIES)}.")
    image = await _read_image(file)
    scorers = {d: explain.production_scorer(d) for d in chosen}
    return _submit(user, "regions", lambda check: regions.scan(image, scorers, density, check),
                   {"detectors": chosen, "density": density})


async def _save_video(file: UploadFile) -> Path:
    suffix = Path(file.filename or "").suffix.lower()
    if suffix not in VIDEO_TYPES:
        raise HTTPException(status_code=400, detail="Please upload an MP4 or WebM video.")
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    handle, name = tempfile.mkstemp(prefix="av_", suffix=suffix, dir=TMP_DIR)
    size = 0
    try:
        with os.fdopen(handle, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_VIDEO_BYTES:
                    raise HTTPException(status_code=413, detail="Video is larger than 50 MB.")
                out.write(chunk)
        if not size:
            raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    except BaseException:
        Path(name).unlink(missing_ok=True)
        raise
    return Path(name)


@router.post("/avsync", status_code=202)
async def start_avsync(
    request: Request,
    file: UploadFile = File(...),
    detectors: bool = Form(False),
    user: User = Depends(current_user),
):
    """Phase 7: experimental audio-video consistency screening. The video is kept in a temporary file only until
    the job ends; `detectors` also runs the unchanged production frame detectors and VoiceGuard (heavier)."""
    path = await _save_video(file)
    try:
        info = await run_in_threadpool(inspect_video, path)
    except VideoError as error:
        path.unlink(missing_ok=True)
        raise HTTPException(status_code=error.status_code, detail=error.message) from error
    except Exception as error:
        path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Unsupported or damaged video.") from error
    voiceguard = getattr(request.app.state, "voiceguard", None) if detectors else None

    def work(check):
        try:
            return avsync.analyse(path, info, check, detectors=detectors, voiceguard=voiceguard, tmp_dir=TMP_DIR)
        finally:
            path.unlink(missing_ok=True)

    try:
        return _submit(user, "avsync", work, {"detectors": detectors})
    except HTTPException:
        path.unlink(missing_ok=True)
        raise


@router.get("/jobs/{job_id}")
@router.get("/explain/{job_id}")
async def job_status(job_id: str, user: User = Depends(current_user)):
    job = jobs.get(_owner(user), job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Analysis not found or expired.")
    return job
