"""Memory safety for the large AI models (Smaug and UnivFD).

Two protections that change scheduling only, never the models, weights, thresholds or preprocessing:

1. Headroom check before loading. Loading a multi-GB model when Windows has little *commit* memory left (RAM plus
   page file) makes the allocation fail somewhere, often in another program: on 2026-12-17 a UnivFD load on the
   development laptop coincided with WebView2 and the Windows desktop compositor (dwm.exe) crashing from memory
   exhaustion. Now the load is skipped with a clear error instead, and the endpoint reports that model as
   unavailable for that request (the other detectors still answer).

2. Idle release (MODEL_IDLE_UNLOAD_MINUTES, 0 = off). A large model unused for that long is released and loads
   again on its next use. Release happens under the server-wide inference lock, so never during an analysis.
"""
from __future__ import annotations

import gc
import logging
import sys
import threading
import time
from typing import Callable

from app.services.inference_guard import INFERENCE_LOCK

logger = logging.getLogger(__name__)

# Estimated free commit memory (GB) needed to load each model without exhausting the system: steady size plus the
# temporary copy made while loading (CLIP ViT-L/14 is read from a JIT archive and then rebuilt).
LOAD_HEADROOM_GB = {"Smaug": 3.0, "UnivFD": 4.0}


class InsufficientMemoryError(MemoryError):
    """Raised instead of loading a model when the machine does not have enough free memory for it."""


def available_commit_gb() -> float | None:
    """Memory that can still be committed, in GB: Windows commit limit headroom, or available RAM + free swap."""
    try:
        if sys.platform == "win32":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            status = MEMORYSTATUSEX()
            status.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return None
            return status.ullAvailPageFile / 1024**3  # "page file" here means the whole commit limit
        import psutil

        return (psutil.virtual_memory().available + psutil.swap_memory().free) / 1024**3
    except Exception:  # never let the check itself break an analysis
        return None


def require_headroom(model: str, measure: Callable[[], float | None] = available_commit_gb) -> None:
    """Raise InsufficientMemoryError if loading ``model`` now could exhaust the machine's memory."""
    needed = LOAD_HEADROOM_GB.get(model)
    free = measure()
    if needed is None or free is None:
        return
    if free < needed:
        # Release idle models first: they may be what is holding the memory.
        release_idle(0, skip=model)
        free = measure() or free
    if free < needed:
        # The exact figures go to the server log only; the message reaches API clients, who need not know how much
        # memory the server has.
        logger.warning("Not loading %s: %.1f GB of memory free, needs about %.1f GB.", model, free, needed)
        raise InsufficientMemoryError(
            f"{model} is temporarily unavailable due to insufficient server memory. Please try again later."
        )


# --- Idle release ----------------------------------------------------------------------------------------------
_registry: dict[str, dict] = {}
_registry_lock = threading.Lock()
_watcher_started = False


def register(model: str, is_loaded: Callable[[], bool], unload: Callable[[], None]) -> None:
    with _registry_lock:
        _registry.setdefault(model, {"last_used": time.monotonic()})
        _registry[model].update(is_loaded=is_loaded, unload=unload)


def touch(model: str) -> None:
    with _registry_lock:
        if model in _registry:
            _registry[model]["last_used"] = time.monotonic()


def release_idle(idle_seconds: float, now: Callable[[], float] = time.monotonic, skip: str | None = None) -> list[str]:
    """Unload every registered model unused for at least ``idle_seconds``. Returns the names released."""
    released = []
    # Non-blocking: if an analysis is running, the models are in use and nothing is released this time.
    if not INFERENCE_LOCK.acquire(blocking=False):
        return released
    try:
        with _registry_lock:
            entries = [(name, dict(entry)) for name, entry in _registry.items() if name != skip]
        for name, entry in entries:
            if entry["is_loaded"]() and now() - entry["last_used"] >= idle_seconds:
                entry["unload"]()
                released.append(name)
        if released:
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass
            logger.info("Released idle AI model(s) to free memory: %s", ", ".join(released))
    finally:
        INFERENCE_LOCK.release()
    return released


def start_idle_release(minutes: float) -> bool:
    """Start the background thread that releases models idle for ``minutes`` (0 or less: disabled)."""
    global _watcher_started
    if minutes <= 0 or _watcher_started:
        return False
    _watcher_started = True
    idle_seconds = minutes * 60

    def watch():
        while True:
            time.sleep(min(60, idle_seconds))
            try:
                release_idle(idle_seconds)
            except Exception:
                logger.exception("Idle model release failed.")

    threading.Thread(target=watch, name="ai-model-idle-release", daemon=True).start()
    logger.info("Idle AI models are released after %.0f minutes without use.", minutes)
    return True
