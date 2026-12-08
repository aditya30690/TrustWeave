
"""Optional DeepGuard face-deepfake analysis for TrustWeave."""

import sys
import threading
from pathlib import Path

import numpy as np

BACKEND_DIR = Path(__file__).resolve().parents[2]
SOURCE_DIR = BACKEND_DIR / "deepguard_source"
CHECKPOINT = BACKEND_DIR / "models" / "deepguard" / "ms_eff_gcvit_b0_celeb_df_v2.bin"

_lock = threading.Lock()
_predictor = None

MIN_USABLE_FACES = 3
NUM_FRAMES = 20


def _get_predictor():
    global _predictor

    if _predictor is not None:
        return _predictor

    if not SOURCE_DIR.is_dir() or not CHECKPOINT.is_file():
        raise FileNotFoundError("DeepGuard source or checkpoint missing")

    if str(SOURCE_DIR) not in sys.path:
        sys.path.insert(0, str(SOURCE_DIR))

    import torch
    import timm
    import deepguard.models.ms_eff_gcvit
    from inference.video_predictor import VideoPredictor

    # Load our verified local checkpoint.
    def load_local_model(self, model_name, dataset):
        model = timm.create_model(model_name, pretrained=False)
        state = torch.load(
            CHECKPOINT,
            map_location="cpu",
            weights_only=True,
        )
        model.load_state_dict(state, strict=True)
        return model

    # This affects the DeepGuard predictor, not TrustWeave's
    # Detectra, Smaug, or UnivFD detectors.
    VideoPredictor._load_model = load_local_model

    _predictor = VideoPredictor(
        margin_ratio=0.2,
        conf_thres=0.5,
        min_face_ratio=0.001,
        model_name="ms_eff_gcvit_b0",
        dataset="celeb_df_v2",
    )
    return _predictor


def analyze_deepguard_video(video_path: str) -> dict:
    """Return separate face-analysis evidence, never a majority vote."""

    with _lock:
        try:
            predictor = _get_predictor()
            scores = predictor._get_predict(
                str(video_path),
                num_frames=NUM_FRAMES,
                tta_hflip=0,
            )

            usable = len(scores) if scores is not None else 0

            if usable < MIN_USABLE_FACES:
                return {
                    "status": "inconclusive",
                    "label": "Insufficient face evidence",
                    "frames_requested": NUM_FRAMES,
                    "faces_analyzed": usable,
                    "fake_score": None,
                    "message": (
                        f"Only {usable} usable face frame(s) were found. "
                        "At least 3 are required for a video-level assessment."
                    ),
                }

            scores = np.asarray(scores, dtype=float)
            score = float(predictor._frame_aggregate(scores, "conf"))

            return {
                "status": "completed",
                "label": (
                    "Face manipulation indicators detected"
                    if score >= 0.5
                    else "Face manipulation not flagged"
                ),
                "frames_requested": NUM_FRAMES,
                "faces_analyzed": usable,
                "fake_score": round(score, 4),
                "frames_flagged": int(np.sum(scores > 0.5)),
                "message": (
                    "DeepGuard analyzed sampled face crops. "
                    "The score is a model output, not proof of authenticity "
                    "or manipulation."
                ),
            }

        except Exception:
            return {
                "status": "unavailable",
                "label": "DeepGuard analysis unavailable",
                "frames_requested": NUM_FRAMES,
                "faces_analyzed": 0,
                "fake_score": None,
                "message": "DeepGuard could not complete face analysis.",
            }
