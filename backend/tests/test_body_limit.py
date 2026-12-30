"""Security audit finding 2: request bodies above the cap are refused before they reach temporary storage."""

from fastapi import FastAPI, File, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.testclient import TestClient

from app.core import body_limit
from app.core.body_limit import BodySizeLimitMiddleware

LIMIT = 1000


def _client(reached):
    app = FastAPI()

    @app.post("/upload")
    async def upload(file: UploadFile = File(...)):
        reached.append(len(await file.read()))
        return {"ok": True}

    app.add_middleware(BodySizeLimitMiddleware, max_bytes=LIMIT)
    app.add_middleware(CORSMiddleware, allow_origins=["https://site.example"], allow_credentials=True,
                       allow_methods=["*"], allow_headers=["*"])
    return TestClient(app)


def test_a_small_upload_passes_unchanged():
    reached = []
    response = _client(reached).post("/upload", files={"file": ("a.bin", b"x" * 100)})
    assert response.status_code == 200 and reached == [100]


def test_a_declared_length_above_the_cap_is_refused_without_reading_the_body():
    reached = []
    response = _client(reached).post("/upload", files={"file": ("a.bin", b"x" * (LIMIT * 2))},
                                     headers={"Origin": "https://site.example"})
    assert response.status_code == 413 and reached == []
    assert response.json()["code"] == "request_too_large"
    assert response.headers["access-control-allow-origin"] == "https://site.example"  # readable by the browser


def test_a_chunked_body_is_counted_and_stopped_at_the_cap():
    reached = []

    def chunks():
        yield b"--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.bin\"\r\n\r\n"
        for _ in range(10):
            yield b"x" * 300
        yield b"\r\n--b--\r\n"

    response = _client(reached).post("/upload", content=chunks(),
                                     headers={"content-type": "multipart/form-data; boundary=b"})
    assert response.status_code == 413 and reached == []
    assert response.json()["detail"] == body_limit.DETAIL


def test_the_production_app_uses_a_cap_that_fits_the_largest_upload():
    from app.main import app

    assert any(m.cls is BodySizeLimitMiddleware for m in app.user_middleware)
    assert 50 * 1024 * 1024 < body_limit.MAX_BODY_BYTES <= 64 * 1024 * 1024
