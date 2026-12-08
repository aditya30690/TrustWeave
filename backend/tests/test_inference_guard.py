import threading
import time

from app.services import inference_guard, photo_forensics


def test_photo_forensics_uses_the_shared_lock():
    assert photo_forensics.INFERENCE_LOCK is inference_guard.INFERENCE_LOCK


def test_run_locked_serialises_work_and_is_reentrant():
    active = 0
    peak = 0
    guard = threading.Lock()

    def work():
        nonlocal active, peak
        with guard:
            active += 1
            peak = max(peak, active)
        time.sleep(0.02)
        with guard:
            active -= 1
        return inference_guard.run_locked(lambda: "nested ok")  # re-entrant from the same thread

    threads = [threading.Thread(target=inference_guard.run_locked, args=(work,)) for _ in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert peak == 1
    assert inference_guard.run_locked(work) == "nested ok"
