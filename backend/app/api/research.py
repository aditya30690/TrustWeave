"""Research Lab API: read-only access to saved offline experiments. Never runs a model."""

from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException

from app.api.auth import current_user
from app.models.user import User
from app.research import evaluate

router = APIRouter(prefix="/api/research", tags=["research"])

PLANNED = [
    {"key": "adaptive_fusion", "title": "Adaptive model fusion", "status": "experimental"},
    {"key": "robustness", "title": "Robustness testing (compression, resizing, noise)", "status": "experimental"},
    {"key": "explainability", "title": "Explainable AI (saliency / attribution maps)", "status": "planned"},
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
    return {"experiments": items, "methods": list(evaluate.METHODS), "planned": PLANNED}


@router.get("/experiments/{experiment_id}")
async def get_experiment(experiment_id: str, user: User = Depends(current_user)):
    if not evaluate.RESULT_ID.match(experiment_id):
        raise HTTPException(status_code=404, detail="Experiment not found.")
    data = _load(evaluate.RESULTS_DIR / f"{experiment_id}.json")
    if not data:
        raise HTTPException(status_code=404, detail="Experiment not found.")
    return data
