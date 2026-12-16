"""Download every AI model TrustWeave needs, ahead of time (used when building the server image).

Why: Detectra and Smaug are loaded with local files only, and UnivFD (CLIP ViT-L/14) and DeepGuard (YOLO face
detector) download further weights the first time they load. On a server whose disk is wiped at each restart, that
meant missing models or a long first request. Running this during the image build bakes everything in.

Each detector is loaded in its own process through TrustWeave's own code (the same paths the API uses) and run once
on a small grey probe image, so peak memory stays at the largest single model.

Usage (from backend/):  python scripts/prefetch_models.py        exit code 0 = every model is ready
"""
from __future__ import annotations

import gc
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


def step(name, fn):
    started = time.perf_counter()
    try:
        fn()
    except Exception as error:  # noqa: BLE001 - report every model, then fail at the end
        print(f"FAILED  {name}: {type(error).__name__}: {error}", flush=True)
        return False
    print(f"ok      {name} ({time.perf_counter() - started:.1f} s)", flush=True)
    gc.collect()
    return True


def hub():
    from huggingface_hub import snapshot_download

    from app.services.ai_image_detector import MODEL_ID as DETECTRA
    from app.services.smaug_image_detector import MODEL_ID as SMAUG

    for repo in (DETECTRA, SMAUG):
        snapshot_download(repo_id=repo)


def image_model(module, getter):
    def run():
        from PIL import Image

        mod = __import__(f"app.services.{module}", fromlist=[getter])
        detector = getattr(mod, getter)()
        if hasattr(detector, "load"):
            detector.load()
        detector.analyse(Image.new("RGB", (512, 512), (128, 128, 128)))
    return run


def deepguard():
    from app.services import deepguard_video_detector as dg

    dg._get_predictor()  # loads the checkpoint and downloads the YOLO face detector


def voiceguard():
    import subprocess

    from app.core.config import get_settings

    settings = get_settings()
    code = "from app.voiceguard_inference import VoiceGuard; VoiceGuard()"
    subprocess.run([settings.voiceguard_python, "-c", code], cwd=settings.voiceguard_dir, check=True, timeout=600)


STEPS = {
    "hub": ("Hugging Face downloads (Detectra, Smaug)", hub),
    "detectra": ("Detectra-OpenFake", image_model("ai_image_detector", "get_detector")),
    "smaug": ("Smaug", image_model("smaug_image_detector", "get_smaug_detector")),
    "univfd": ("UnivFD (CLIP ViT-L/14)", image_model("univfd_image_detector", "get_univfd_detector")),
    "deepguard": ("DeepGuard", deepguard),
    "voiceguard": ("VoiceGuard (AASIST)", voiceguard),
}

if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--one":
        label, fn = STEPS[sys.argv[2]]
        sys.exit(0 if step(label, fn) else 1)
    # Each model in its own process: memory is fully released before the next one loads.
    import subprocess

    failed = [key for key in STEPS
              if subprocess.run([sys.executable, __file__, "--one", key]).returncode != 0]
    if failed:
        print("Models not ready:", ", ".join(failed), flush=True)
    sys.exit(1 if failed else 0)
