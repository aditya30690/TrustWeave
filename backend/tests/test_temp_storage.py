import os
import tempfile
import time

from app.core import temp_storage


def test_configured_folder_is_used_and_only_own_stale_items_are_removed(tmp_path, monkeypatch):
    monkeypatch.setattr(tempfile, "tempdir", None)
    old = time.time() - temp_storage.STALE_AFTER_SECONDS - 60
    stale = tmp_path / "trustweave_video_old.mp4"
    stale.write_bytes(b"x")
    os.utime(stale, (old, old))
    stale_dir = tmp_path / "trustweave_voice_old"
    stale_dir.mkdir()
    os.utime(stale_dir, (old, old))
    fresh = tmp_path / "trustweave_video_new.mp4"
    fresh.write_bytes(b"x")
    foreign = tmp_path / "someone_else.tmp"
    foreign.write_bytes(b"x")
    os.utime(foreign, (old, old))

    chosen = temp_storage.configure_temp_dir({"TRUSTWEAVE_TEMP_DIR": str(tmp_path)})

    assert chosen == str(tmp_path)
    assert not stale.exists() and not stale_dir.exists()
    assert fresh.exists() and foreign.exists()
    monkeypatch.setattr(tempfile, "tempdir", None)


def test_unusable_folder_keeps_the_system_default(tmp_path, monkeypatch):
    monkeypatch.setattr(tempfile, "tempdir", None)
    blocker = tmp_path / "file"
    blocker.write_bytes(b"x")
    chosen = temp_storage.configure_temp_dir({"TRUSTWEAVE_TEMP_DIR": str(blocker / "sub")})
    assert chosen == tempfile.gettempdir()
