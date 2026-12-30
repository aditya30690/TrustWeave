"""Security audit finding 1: uploads are opened by FFmpeg / OpenCV only when their first bytes are a supported media
container. Playlists and concat lists (which make FFmpeg open other files) are refused before any decoder runs."""

import subprocess

import pytest

from app.api import voice_analysis as va
from app.services import video_frame_extractor as vfe
from tests.test_media_history import FakeSession, _voice_client, _wav

PLAYLIST = b"#EXTM3U\n#EXTINF:1,\nC:/Windows/win.ini\n"
CONCAT = b"ffconcat version 1.0\nfile 'secret.wav'\n"


@pytest.mark.parametrize("head, demuxer", [
    (b"RIFF\x24\x00\x00\x00WAVEfmt ", "wav"),
    (b"fLaC\x00\x00\x00\x22", "flac"),
    (b"OggS\x00\x02", "ogg"),
    (b"\x00\x00\x00\x20ftypM4A ", "mov"),
    (b"\x1a\x45\xdf\xa3\x01\x00", "matroska"),
    (b"\x30\x26\xb2\x75\x8e\x66\xcf\x11", "asf"),
    (b"#!AMR\n", "amr"),
    (b"FORM\x00\x00\x00\x10AIFF", "aiff"),
    (b"ID3\x04\x00", "mp3"),
    (b"\xff\xfb\x90\x00", "mp3"),
    (b"\xff\xf1\x50\x80", "aac"),
])
def test_supported_recordings_get_an_explicit_demuxer(head, demuxer):
    assert va.detect_audio_demuxer(head) == demuxer


@pytest.mark.parametrize("head", [PLAYLIST, CONCAT, b"\xef\xbb\xbf#EXTM3U\n", b"  \n#EXT-X-VERSION:3\n",
                                  b"hello, plain text", b"", b"\x00\x01\x02\x03"])
def test_playlists_text_and_unknown_bytes_are_refused(head):
    assert va.detect_audio_demuxer(head) is None


def test_ffmpeg_is_never_started_for_a_playlist(tmp_path, monkeypatch):
    started = []
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: started.append(a))
    source = tmp_path / "clip.mp3"
    source.write_bytes(PLAYLIST)
    with pytest.raises(ValueError):
        va.convert_audio(source, tmp_path / "out.wav")
    with pytest.raises(ValueError):
        va.get_audio_duration(source)
    assert started == []


def test_ffmpeg_input_is_limited_to_the_detected_reader_and_local_files(tmp_path):
    source = tmp_path / "clip.m4a"
    source.write_bytes(b"\x00\x00\x00\x20ftypM4A " + b"\x00" * 40)
    assert va._input_args(source) == ["-protocol_whitelist", "file", "-f", "mov", "-i", str(source)]


def test_voice_endpoint_rejects_a_renamed_playlist_before_conversion(monkeypatch):
    monkeypatch.setattr(va, "convert_audio", lambda *a: pytest.fail("conversion must not run"))
    response = _voice_client(FakeSession(), monkeypatch, None).post(
        "/api/voice/analyze", files={"file": ("song.mp3", PLAYLIST, "audio/mpeg")})
    assert response.status_code == 400
    assert response.json()["detail"] == va.NOT_AUDIO_MESSAGE


def test_voice_endpoint_still_accepts_a_real_wav(monkeypatch):
    response = _voice_client(FakeSession(), monkeypatch, None).post(
        "/api/voice/analyze", files={"file": ("clip.wav", _wav(), "audio/wav")})
    assert response.status_code == 200


@pytest.mark.parametrize("content", [PLAYLIST, CONCAT, b"plain text pretending to be a video"])
def test_video_inspection_refuses_non_containers_before_opencv(tmp_path, monkeypatch, content):
    monkeypatch.setattr(vfe.cv2, "VideoCapture", lambda *a: pytest.fail("OpenCV must not open the file"))
    path = tmp_path / "clip.mp4"
    path.write_bytes(content)
    with pytest.raises(vfe.VideoError) as error:
        vfe.inspect_video(path)
    assert error.value.status_code == 400
