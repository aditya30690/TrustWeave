"""
Background warm-up of the AI models, started once after the API has started.

Why: the models are loaded lazily, so the first AI image request after every restart waits for model loading
(measured on the development laptop: Detectra 0.6 s, Smaug 37-49 s, UnivFD 13-21 s) plus a slow first inference.

Memory: preloading everything holds about 7 GB (+1.8 GB VoiceGuard) from startup. On the 15 GB development laptop,
together with browsers, editors and a test run, that exhausted the Windows commit limit and native code crashed
("The memory could not be written"). The default is therefore "light"; "all" is for servers and checks free RAM.

How it stays safe:
  - It runs in one daemon thread, so it never delays startup, /health or any other request.
  - It uses the same singletons, loaders and locks as the endpoints (double-checked locking), so a request that
    arrives during warm-up simply waits for the same load instead of loading a second copy.
  - The one inference per model on a plain grey test image only initialises the runtime (CUDA kernels, ONNX session).
    Its result is discarded; thresholds, preprocessing and decisions are untouched.
  - A model that fails to load is logged and skipped; the endpoint then reports it as unavailable exactly as before.
"""
import logging
import threading
import time

logger = logging.getLogger(__name__)

_started = False
_start_lock = threading.Lock()
status: dict = {"state": "not_started", "models": {}}


def available_memory_gb() -> float | None:
    try:
        import psutil

        return psutil.virtual_memory().available / 1024**3
    except Exception:  # noqa: BLE001 - psutil missing or unsupported: unknown
        return None


def _warm_image_models(names) -> None:
    from PIL import Image

    from app.services.ai_image_detector import get_detector
    from app.services.smaug_image_detector import get_smaug_detector
    from app.services.univfd_image_detector import get_univfd_detector

    getters = {"detectra": get_detector, "smaug": get_smaug_detector, "univfd": get_univfd_detector}
    probe = Image.new("RGB", (512, 512), (128, 128, 128))
    for name in names:
        getter = getters[name]
        started = time.perf_counter()
        try:
            detector = getter()
            if hasattr(detector, "load"):
                detector.load()
            detector.analyse(probe.copy())
            seconds = round(time.perf_counter() - started, 1)
            status["models"][name] = {"ready": True, "seconds": seconds}
            logger.info("AI model warm-up: %s ready in %.1f s", name, seconds)
        except Exception as error:  # noqa: BLE001 - a missing model must not stop the others
            status["models"][name] = {"ready": False, "error": type(error).__name__}
            logger.warning("AI model warm-up: %s could not be loaded (%s); it will be tried again on demand.", name, error)


def _warm_voiceguard(client) -> None:
    started = time.perf_counter()
    try:
        client.warm_up()
        seconds = round(time.perf_counter() - started, 1)
        status["models"]["voiceguard"] = {"ready": True, "seconds": seconds}
        logger.info("AI model warm-up: VoiceGuard worker ready in %.1f s", seconds)
    except Exception as error:  # noqa: BLE001
        status["models"]["voiceguard"] = {"ready": False, "error": type(error).__name__}
        logger.warning("AI model warm-up: VoiceGuard worker could not start (%s); it will start on demand.", error)


def _run(mode, voiceguard_client, min_free_gb) -> None:
    status["state"] = "running"
    started = time.perf_counter()
    names = ["detectra"]
    if mode == "all":
        free = available_memory_gb()
        if free is not None and free < min_free_gb:
            # Loading Smaug and UnivFD (~7 GB) now could exhaust memory and crash this or other programs.
            status["skipped"] = f"Only {free:.1f} GB RAM available (needs {min_free_gb:.0f} GB); large models load on first use."
            logger.warning("AI model warm-up: %s", status["skipped"])
            voiceguard_client = None
        else:
            names += ["smaug", "univfd"]
    _warm_image_models(names)
    if voiceguard_client is not None:
        _warm_voiceguard(voiceguard_client)
    status["state"] = "done"
    logger.info("AI model warm-up finished in %.1f s", time.perf_counter() - started)


def start_background_warmup(mode="light", voiceguard_client=None, min_free_gb=10.0) -> bool:
    """
    Starts the warm-up thread once per process. Returns False if it was already started or mode is "none".
    mode: "none" | "light" (Detectra only) | "all" (also Smaug and UnivFD, only with enough free RAM).
    """
    global _started
    mode = (mode or "light").strip().lower()
    if mode not in ("none", "light", "all"):
        logger.warning("Unknown AI_MODEL_PRELOAD=%r; using 'light'.", mode)
        mode = "light"
    status["mode"] = mode
    if mode == "none":
        status["state"] = "disabled"
        return False
    with _start_lock:
        if _started:
            return False
        _started = True
    threading.Thread(target=_run, args=(mode, voiceguard_client, min_free_gb), name="ai-model-warmup", daemon=True).start()
    return True
