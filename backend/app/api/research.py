"""Research Lab API: read-only access to saved offline experiments, plus on-demand explanation and region-scan jobs
(the only research endpoints that run a model, one job at a time; see app/research/jobs.py)."""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile

from app.api.auth import current_user
from app.models.user import User
from app.api.ai_image_analysis import InvalidImage, load_rgb_image
from app.research import evaluate, explain, jobs, regions
from app.services.model_memory import available_commit_gb

router = APIRouter(prefix="/api/research", tags=["research"])

PLANNED = [
    {"key": "adaptive_fusion", "title": "Adaptive model fusion", "status": "experimental"},
    {"key": "robustness", "title": "Robustness testing (compression, resizing, noise)", "status": "experimental"},
    {"key": "explainability", "title": "Explainable AI (occlusion / gradient attribution maps)", "status": "experimental"},
    {"key": "regions", "title": "Partial manipulation screening (regional AI signals)", "status": "experimental"},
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
                items.append({**{k: data.get(k) for k in ("id", "name", "created_at", "dataset", "metrics", "mock")},
                              "robustness": bool(data.get("robustness"))})
    return {"experiments": items, "methods": list(evaluate.METHODS), "planned": PLANNED, "explainability": capabilities()}


@router.get("/experiments/{experiment_id}")
async def get_experiment(experiment_id: str, user: User = Depends(current_user)):
    if not evaluate.RESULT_ID.match(experiment_id):
        raise HTTPException(status_code=404, detail="Experiment not found.")
    data = _load(evaluate.RESULTS_DIR / f"{experiment_id}.json")
    if not data:
        raise HTTPException(status_code=404, detail="Experiment not found.")
    return data


# ---------- Phases 5-6: explanations and region scans, on demand ----------
# One analysis runs at a time (app/research/jobs.py: time limit, free-memory check, results expire). Images are
# decoded exactly like production verification (orientation, transparency, size limits) and kept in memory only.
# Normal verification never calls these endpoints.

MAX_UPLOAD_BYTES = 12 * 1024 * 1024


def capabilities() -> dict:
    return {"detectors": explain.SUPPORT, "methods": explain.METHODS, "grids": list(explain.GRID_CHOICES),
            "default_grid": explain.DEFAULT_GRID, "limitations": explain.LIMITATIONS,
            "regions": {"densities": {k: v["label"] for k, v in regions.DENSITIES.items()},
                        "limitations": regions.LIMITATIONS},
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


@router.get("/jobs/{job_id}")
@router.get("/explain/{job_id}")
async def job_status(job_id: str, user: User = Depends(current_user)):
    job = jobs.get(_owner(user), job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Analysis not found or expired.")
    return job
