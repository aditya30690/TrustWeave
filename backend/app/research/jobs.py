"""On-demand Research Lab jobs (explanations, region scans): one at a time, time-bounded, owner-only, short-lived.

A job's work function receives `check(done, total)`: it records progress and raises JobTimeout once the time limit
has passed, so a job stops at the next model run (a single run cannot be interrupted). Images live in memory only.
"""

from __future__ import annotations

import threading
import time
import uuid
from typing import Callable

MAX_SECONDS = 10 * 60  # a job stops at the next model run after this
TTL_SECONDS = 15 * 60  # finished results are kept this long for their owner
MAX_JOBS = 32
MIN_FREE_GB = 1.5  # do not start a job when the machine is already short of memory

_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()
_slot = threading.Lock()


class JobBusy(RuntimeError):
    pass


class JobTimeout(RuntimeError):
    pass


class LowMemory(RuntimeError):
    pass


def _prune(now: float) -> None:
    with _jobs_lock:
        for key, job in list(_jobs.items()):
            if job["status"] != "running" and now - job["finished"] > TTL_SECONDS:
                _jobs.pop(key, None)
        while len(_jobs) > MAX_JOBS:
            oldest = min((k for k, j in _jobs.items() if j["status"] != "running"), key=lambda k: _jobs[k]["created"], default=None)
            if oldest is None:
                break
            _jobs.pop(oldest, None)


def _error_message(error: Exception) -> str:
    from app.research.avsync import Unavailable
    from app.research.explain import Unsupported

    if isinstance(error, JobTimeout):
        return f"Stopped after the {MAX_SECONDS // 60}-minute limit. Try a smaller setting, fewer detectors or a shorter video."
    if isinstance(error, (Unsupported, Unavailable)):
        return str(error)
    if isinstance(error, MemoryError):
        return "Not enough free memory to load this detector right now. Try again later or with one detector."
    return "The analysis could not be computed."


def submit(owner: str, kind: str, work: Callable[[Callable[[int, int], None]], dict], *,
           memory: Callable[[], float | None] | None = None, meta: dict | None = None) -> str:
    """Starts `work` in a background thread. Raises JobBusy or LowMemory instead of queueing."""
    now = time.time()
    _prune(now)
    if memory is not None:
        free = memory()
        if free is not None and free < MIN_FREE_GB:
            raise LowMemory(f"The server has less than {MIN_FREE_GB} GB of free memory; please try again later.")
    if not _slot.acquire(blocking=False):
        raise JobBusy("Another Research Lab analysis is running. Please try again shortly.")
    job_id = uuid.uuid4().hex
    deadline = time.monotonic() + MAX_SECONDS
    with _jobs_lock:
        _jobs[job_id] = {"owner": owner, "kind": kind, "status": "running", "created": now, "finished": None,
                         "progress": {"done": 0, "total": None}, **(meta or {})}

    def check(done: int, total: int) -> None:
        with _jobs_lock:
            if job_id in _jobs:
                _jobs[job_id]["progress"] = {"done": done, "total": total}
        if time.monotonic() > deadline:
            raise JobTimeout()

    def run() -> None:
        try:
            update = {"status": "done", "result": work(check)}
        except Exception as error:  # reported to the owner without internals
            update = {"status": "error", "error": _error_message(error)}
        finally:
            _slot.release()
        with _jobs_lock:
            if job_id in _jobs:
                _jobs[job_id].update(update, finished=time.time())

    try:
        threading.Thread(target=run, name=f"research-{kind}", daemon=True).start()
    except Exception:
        _slot.release()
        with _jobs_lock:
            _jobs.pop(job_id, None)
        raise
    return job_id


def get(owner: str, job_id: str) -> dict | None:
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job or job["owner"] != owner:
            return None
        return {k: v for k, v in job.items() if k not in ("owner", "created", "finished")}
