"""One server-wide guard for AI model work.

Every endpoint that runs the image detectors (Detectra, Smaug, UnivFD) on the shared, already-loaded models takes
this lock, so model work never overlaps:

* the first use of a lazily loaded model (several GB) never happens twice at the same time, which kept peak memory
  above what the development machine had (Windows "paging file too small", OS error 1455);
* Smaug and UnivFD never run on the GPU from two threads at once, which was measured to fail with
  "CUDA error: invalid resource handle" (see api/ai_video_analysis.py);
* the CPU is not oversubscribed by several PyTorch thread pools running together.

Only the scheduling changes: the same models run on the same inputs, so every result is identical. Re-entrant, so a
helper that already holds it can call another helper that takes it.
"""

import threading

INFERENCE_LOCK = threading.RLock()


def run_locked(function, *args, **kwargs):
    """Call ``function`` while holding the inference lock (use from a worker thread, e.g. run_in_threadpool)."""
    with INFERENCE_LOCK:
        return function(*args, **kwargs)
