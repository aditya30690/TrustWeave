"""Memory safety for the large models: no load without headroom, idle models released, results untouched."""
import threading

import pytest

from app.services import model_memory
from app.services.inference_guard import INFERENCE_LOCK


class FakeModel:
    def __init__(self):
        self.loaded = True

    def is_loaded(self):
        return self.loaded

    def unload(self):
        self.loaded = False


@pytest.fixture(autouse=True)
def clean_registry():
    saved = dict(model_memory._registry)
    model_memory._registry.clear()
    yield
    model_memory._registry.clear()
    model_memory._registry.update(saved)


def test_a_model_is_not_loaded_without_enough_memory(caplog):
    with caplog.at_level("WARNING", logger=model_memory.logger.name):
        with pytest.raises(model_memory.InsufficientMemoryError) as error:
            model_memory.require_headroom("UnivFD", measure=lambda: 1.2)
    assert str(error.value) == "UnivFD is temporarily unavailable due to insufficient server memory. Please try again later."
    assert "GB" not in str(error.value)  # memory figures never reach API clients ...
    assert "1.2 GB of memory free" in caplog.text  # ... they stay in the server log


def test_enough_memory_or_an_unknown_reading_allows_the_load():
    model_memory.require_headroom("UnivFD", measure=lambda: 9.0)
    model_memory.require_headroom("Smaug", measure=lambda: None)  # cannot measure: behave as before
    model_memory.require_headroom("Detectra", measure=lambda: 0.1)  # small models are never blocked


def test_low_memory_first_releases_the_other_idle_model():
    smaug = FakeModel()
    model_memory.register("Smaug", smaug.is_loaded, smaug.unload)
    readings = iter([2.0, 6.0])  # before and after Smaug is released
    model_memory.require_headroom("UnivFD", measure=lambda: next(readings))
    assert smaug.loaded is False


def test_models_idle_for_the_set_time_are_released_and_recent_ones_kept():
    clock = [1000.0]
    old, recent = FakeModel(), FakeModel()
    model_memory.register("Smaug", old.is_loaded, old.unload)
    model_memory.register("UnivFD", recent.is_loaded, recent.unload)
    model_memory._registry["Smaug"]["last_used"] = 0.0
    model_memory._registry["UnivFD"]["last_used"] = 990.0
    released = model_memory.release_idle(900, now=lambda: clock[0])
    assert released == ["Smaug"]
    assert old.loaded is False and recent.loaded is True


def test_nothing_is_released_while_an_analysis_holds_the_lock():
    model = FakeModel()
    model_memory.register("Smaug", model.is_loaded, model.unload)
    model_memory._registry["Smaug"]["last_used"] = 0.0
    holding, done = threading.Event(), threading.Event()

    def analysis():
        with INFERENCE_LOCK:
            holding.set()
            done.wait(5)

    worker = threading.Thread(target=analysis)
    worker.start()
    holding.wait(5)
    try:
        assert model_memory.release_idle(0) == []
        assert model.loaded is True
    finally:
        done.set()
        worker.join()


def test_idle_release_is_off_by_default():
    from app.core.config import Settings
    assert Settings().model_idle_unload_minutes == 0
    assert model_memory.start_idle_release(0) is False


def test_low_memory_reports_the_model_unavailable_instead_of_crashing(monkeypatch):
    from app.api import ai_image_analysis

    class Detector:
        def analyse(self, image):
            raise model_memory.InsufficientMemoryError("UnivFD is temporarily unavailable: test")

    monkeypatch.setattr(ai_image_analysis, "get_univfd_detector", lambda: Detector())
    monkeypatch.setattr(ai_image_analysis, "get_smaug_detector", lambda: Detector())
    univfd = ai_image_analysis.run_univfd(object())
    smaug = ai_image_analysis.run_smaug(object())
    assert univfd["status"] == smaug["status"] == "unavailable"
    assert "temporarily unavailable" in univfd["error"]


def test_the_real_commit_reading_works_here():
    free = model_memory.available_commit_gb()
    assert free is None or free >= 0


def test_an_idle_server_does_not_import_pytorch():
    """PyTorch (~1 GB) is imported only when Smaug or UnivFD is first used, never by importing the app."""
    import subprocess
    import sys

    code = "import sys, app.main; print('torch' in sys.modules, 'torchvision' in sys.modules)"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=180, check=True)
    assert out.stdout.strip().splitlines()[-1] == "False False"


def test_univfd_preprocessing_is_unchanged_with_the_lazy_import():
    from torchvision import transforms

    from app.services.univfd_image_detector import UnivFDImageDetector

    steps = UnivFDImageDetector().transform.transforms  # no weights are loaded
    assert [type(s) for s in steps] == [transforms.CenterCrop, transforms.ToTensor, transforms.Normalize]
    assert steps[0].size == (224, 224)
    assert steps[2].mean == [0.48145466, 0.4578275, 0.40821073] and steps[2].std == [0.26862954, 0.26130258, 0.27577711]


def test_openblas_uses_one_thread_by_default_but_an_explicit_value_wins():
    """numpy's OpenBLAS commits ~30 MB per thread at import (0.47 GB on 16 threads); the app needs no big BLAS work."""
    import os
    import subprocess
    import sys

    code = "import os, app, numpy; print(os.environ['OPENBLAS_NUM_THREADS'])"
    env = {k: v for k, v in os.environ.items() if k != "OPENBLAS_NUM_THREADS"}
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120, check=True, env=env)
    assert out.stdout.strip().splitlines()[-1] == "1"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120, check=True,
                         env={**env, "OPENBLAS_NUM_THREADS": "4"})
    assert out.stdout.strip().splitlines()[-1] == "4"


def test_releasing_the_clip_text_encoder_leaves_image_features_bit_identical():
    import sys

    import torch

    from app.services.univfd_image_detector import UNIVFD_ROOT, drop_text_encoder

    if str(UNIVFD_ROOT) not in sys.path:
        sys.path.insert(0, str(UNIVFD_ROOT))
    from models.clip.model import CLIP

    torch.manual_seed(0)
    clip = CLIP(embed_dim=16, image_resolution=32, vision_layers=2, vision_width=64, vision_patch_size=8,
                context_length=8, vocab_size=50, transformer_width=32, transformer_heads=4, transformer_layers=2).eval()
    clip.float()
    image = torch.rand(2, 3, 32, 32)
    with torch.no_grad():
        before = clip.encode_image(image)
    total = sum(p.numel() for p in clip.parameters())
    text = (sum(p.numel() for m in (clip.transformer, clip.token_embedding, clip.ln_final) for p in m.parameters())
            + clip.positional_embedding.numel() + clip.text_projection.numel())
    assert drop_text_encoder(clip) == text
    assert sum(p.numel() for p in clip.parameters()) == total - text
    with torch.no_grad():
        assert torch.equal(clip.encode_image(image), before)


@pytest.mark.real_models  # needs the real load(); it never reaches the weights (see the guard stub)
@pytest.mark.parametrize("module, model", [("smaug_image_detector", "Smaug"), ("univfd_image_detector", "UnivFD")])
def test_the_memory_guard_is_checked_again_after_pytorch_is_imported(monkeypatch, tmp_path, module, model):
    """Importing PyTorch commits ~1.2 GB, so the model-load headroom must also hold after that import."""
    import importlib
    import sys

    detector = importlib.import_module(f"app.services.{module}")
    seen = []

    def guard(name, *args, **kwargs):
        seen.append((name, "torch" in sys.modules))
        if len(seen) == 2:
            raise model_memory.InsufficientMemoryError("stop before loading weights")

    monkeypatch.setattr(model_memory, "require_headroom", guard)
    monkeypatch.setattr(detector, "snapshot_download", lambda **kw: str(tmp_path), raising=False)
    if hasattr(detector, "CHECKPOINT_PATH"):
        (tmp_path / "fc.pth").write_bytes(b"")
        monkeypatch.setattr(detector, "CHECKPOINT_PATH", tmp_path / "fc.pth")
    cls = next(v for k, v in vars(detector).items() if k.endswith("ImageDetector") and isinstance(v, type))
    with pytest.raises(model_memory.InsufficientMemoryError):
        cls().load()  # real load code; the stub guard stops it at the second check, before any weights are read
    assert [name for name, _ in seen] == [model, model] and seen[1][1] is True
