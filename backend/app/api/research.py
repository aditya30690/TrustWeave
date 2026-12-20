"""Research Lab API: read-only access to saved offline experiments. Never runs a model."""

from __future__ import annotations

import io
import json
import threading
import time
import asyncio
import uuid

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from PIL import Image, UnidentifiedImageError

from app.api.auth import current_user
from app.models.user import User
from app.research import evaluate, explain

router = APIRouter(prefix="/api/research", tags=["research"])

PLANNED = [
    {"key": "adaptive_fusion", "title": "Adaptive model fusion", "status": "experimental"},
    {"key": "robustness", "title": "Robustness testing (compression, resizing, noise)", "status": "experimental"},
    {"key": "explainability", "title": "Explainable AI (occlusion / gradient attribution maps)", "status": "experimental"},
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


# ---------- Phase 5: explainability, on demand ----------
# One explanation runs at a time (it repeats a detector many times); the image stays in memory only and the result
# is kept for a short time for its owner to collect. Normal verification never calls this.

MAX_EXPLAIN_BYTES = 12 * 1024 * 1024
MAX_EXPLAIN_PIXELS = 40_000_000
JOB_TTL_SECONDS = 15 * 60
_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()
_running = threading.Lock()


def capabilities() -> dict:
    return {"detectors": explain.SUPPORT, "methods": explain.METHODS, "grids": list(explain.GRID_CHOICES),
            "default_grid": explain.DEFAULT_GRID, "limitations": explain.LIMITATIONS}


def _owner(user) -> str:
    return str(getattr(user, "id", id(user)))


def _prune() -> None:
    cutoff = time.time() - JOB_TTL_SECONDS
    with _jobs_lock:
        for key in [k for k, j in _jobs.items() if j["created"] < cutoff and j["status"] != "running"]:
            _jobs.pop(key, None)


def _run_job(job_id: str, image, detector: str, method: str, grid: int) -> None:
    try:
        result = explain.explain(image, detector, method, grid)
        update = {"status": "done", "result": result}
    except explain.Unsupported as error:
        update = {"status": "error", "error": str(error)}
    except MemoryError:
        update = {"status": "error", "error": "Not enough free memory to load this detector right now. Try again later."}
    except Exception:  # never leak internals
        update = {"status": "error", "error": "The explanation could not be computed."}
    finally:
        _running.release()
    with _jobs_lock:
        if job_id in _jobs:
            _jobs[job_id].update(update)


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
    data = await file.read(MAX_EXPLAIN_BYTES + 1)
    if len(data) > MAX_EXPLAIN_BYTES:
        raise HTTPException(status_code=413, detail="Image is larger than 12 MB.")
    try:
        with Image.open(io.BytesIO(data)) as opened:
            if opened.width * opened.height > MAX_EXPLAIN_PIXELS:
                raise HTTPException(status_code=413, detail="Image has too many pixels.")
            image = opened.convert("RGB")
    except (UnidentifiedImageError, OSError, Image.DecompressionBombError) as error:
        raise HTTPException(status_code=400, detail="Unsupported or damaged image.") from error

    _prune()
    if not _running.acquire(blocking=False):
        raise HTTPException(status_code=429, detail="Another explanation is running. Please try again shortly.")
    job_id = uuid.uuid4().hex
    with _jobs_lock:
        _jobs[job_id] = {"owner": _owner(user), "status": "running", "created": time.time(),
                         "detector": detector, "method": method, "grid": grid}

    asyncio.get_running_loop().run_in_executor(None, _run_job, job_id, image, detector, method, grid)
    return {"job": job_id, "status": "running"}


@router.get("/explain/{job_id}")
async def explanation_status(job_id: str, user: User = Depends(current_user)):
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job or job["owner"] != _owner(user):
            raise HTTPException(status_code=404, detail="Explanation not found.")
        return {k: v for k, v in job.items() if k not in ("owner", "created")}
