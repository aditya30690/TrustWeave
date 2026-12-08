
import json
import logging
import queue
import subprocess
import threading
import uuid
from pathlib import Path


logger = logging.getLogger(__name__)


class VoiceGuardClient:
    def __init__(self, python_exe: str, worker_dir: str, timeout: int = 120):
        self.python_exe = str(python_exe)
        self.worker_dir = str(worker_dir)
        self.timeout = timeout

        self.process = None
        self.response_queue = queue.Queue()
        self.request_lock = threading.Lock()

    def _read_stdout(self):
        """Read worker responses without blocking the backend."""
        try:
            for line in self.process.stdout:
                self.response_queue.put(line)
        finally:
            self.response_queue.put(None)

    def _read_stderr(self):
        """Keep reading worker logs to prevent pipe blockage."""
        try:
            for line in self.process.stderr:
                logger.info("VoiceGuard: %s", line.rstrip())
        except Exception:
            logger.exception("VoiceGuard stderr reader failed")

    def _start_worker(self):
        if self.process and self.process.poll() is None:
            return

        self.response_queue = queue.Queue()

        self.process = subprocess.Popen(
            [
                self.python_exe,
                "-u",
                "-m",
                "app.voiceguard_worker",
            ],
            cwd=self.worker_dir,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
        )

        threading.Thread(
            target=self._read_stdout,
            daemon=True,
        ).start()

        threading.Thread(
            target=self._read_stderr,
            daemon=True,
        ).start()

        response = self._send_request({"action": "ping"})

        if response.get("status") != "ready":
            self._stop_worker()
            raise RuntimeError("VoiceGuard worker failed to become ready.")

        logger.info("VoiceGuard worker ready: %s", response.get("device"))

    def _send_request(self, data):
        if not self.process or self.process.poll() is not None:
            raise RuntimeError("VoiceGuard worker is not running.")

        request_id = str(uuid.uuid4())
        data["id"] = request_id

        self.process.stdin.write(json.dumps(data) + "\n")
        self.process.stdin.flush()

        try:
            line = self.response_queue.get(timeout=self.timeout)
        except queue.Empty:
            self._stop_worker()
            raise TimeoutError("VoiceGuard worker timed out.")

        if line is None:
            raise RuntimeError("VoiceGuard worker stopped unexpectedly.")

        response = json.loads(line)

        if response.get("id") != request_id:
            raise RuntimeError("VoiceGuard returned an unexpected response.")

        if response.get("status") == "error":
            raise RuntimeError(response.get("error", "Voice analysis failed."))

        return response

    def warm_up(self):
        """Start the worker and load the AASIST model ahead of the first request (same path as analyze)."""
        with self.request_lock:
            self._start_worker()

    def analyze(self, audio_path: str):
        with self.request_lock:
            self._start_worker()

            return self._send_request({
                "action": "analyze",
                "path": str(Path(audio_path).resolve()),
            })

    def _stop_worker(self):
        if self.process and self.process.poll() is None:
            self.process.terminate()

            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()

        self.process = None

    def close(self):
        with self.request_lock:
            self._stop_worker()
            logger.info("VoiceGuard worker closed.")
