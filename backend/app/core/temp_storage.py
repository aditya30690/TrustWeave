"""Where uploaded videos and audio are written while they are being analysed.

The files only exist for the duration of one request and are deleted afterwards (see api/ai_video_analysis.py and
api/voice_analysis.py). By default Python uses the system temp folder (on this machine C:). Set TRUSTWEAVE_TEMP_DIR
to choose another folder; without it the project's own ``temp/runtime`` folder next to ``backend/`` is used, so large
uploads stay on the project drive. If that folder cannot be created, the system default is kept.
"""

import logging
import os
import shutil
import tempfile
import time
from pathlib import Path

logger = logging.getLogger(__name__)

DEFAULT_DIR = Path(__file__).resolve().parents[3] / "temp" / "runtime"
OWN_PREFIXES = ("trustweave_video_", "trustweave_voice_", "trustweave_probe_")
STALE_AFTER_SECONDS = 6 * 3600


def remove_stale_files(folder: Path, now: float | None = None) -> int:
    """Deletes leftovers of this app only (its own name prefixes, older than 6 hours), e.g. after a crash."""
    now = time.time() if now is None else now
    removed = 0
    for entry in folder.iterdir():
        if not entry.name.startswith(OWN_PREFIXES):
            continue
        try:
            if now - entry.stat().st_mtime < STALE_AFTER_SECONDS:
                continue
            if entry.is_dir():
                shutil.rmtree(entry)
            else:
                entry.unlink()
            removed += 1
        except OSError as error:  # in use or already gone: leave it for the next start
            logger.debug("Could not remove stale temporary item %s: %s", entry, error)
    return removed


def configure_temp_dir(environ=os.environ) -> str:
    target = Path(environ.get("TRUSTWEAVE_TEMP_DIR") or DEFAULT_DIR)
    try:
        target.mkdir(parents=True, exist_ok=True)
        probe = tempfile.NamedTemporaryFile(dir=target, prefix="trustweave_probe_", delete=True)
        probe.close()
    except OSError as error:
        logger.warning("Temporary folder %s is not usable (%s); using the system default.", target, error)
        return tempfile.gettempdir()
    tempfile.tempdir = str(target)
    removed = remove_stale_files(target)
    if removed:
        logger.info("Removed %d leftover temporary upload(s) from %s.", removed, target)
    return tempfile.tempdir
