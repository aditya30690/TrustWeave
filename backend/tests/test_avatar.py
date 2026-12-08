"""Profile picture endpoints: GET / PUT / DELETE /api/auth/me/avatar (no real database)."""

import io
import uuid
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import OperationalError
from sqlalchemy.sql.dml import Delete, Insert

from app.api.auth import current_user
from app.core.database import get_session
from app.main import app

USER_A = uuid.UUID("aaaaaaaa-0000-0000-0000-000000000001")
USER_B = uuid.UUID("bbbbbbbb-0000-0000-0000-000000000002")
ORIGIN = {"Origin": "http://localhost:5173"}


def image_bytes(fmt: str, color=(200, 30, 30), size=(40, 40)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color).save(buffer, format=fmt)
    return buffer.getvalue()


class AvatarStore:
    """Stands in for the database: applies the real compiled statements to a dict keyed by user id."""

    def __init__(self, error: Exception | None = None):
        self.rows: dict = {}
        self.sql: list[str] = []
        self.error = error

    async def get(self, model, key):
        if self.error:
            raise self.error
        row = self.rows.get(key)
        return SimpleNamespace(**row) if row else None

    async def execute(self, statement, params=None):
        if self.error:
            raise self.error
        compiled = statement.compile(dialect=postgresql.dialect())
        self.sql.append(str(compiled))
        values = compiled.params
        if isinstance(statement, Insert):
            self.rows[values["user_id"]] = {"content_type": values["content_type"], "image": values["image"]}
        elif isinstance(statement, Delete):
            self.rows.pop(values["user_id_1"], None)

    async def commit(self):
        pass

    async def rollback(self):
        pass


@pytest.fixture
def store():
    store = AvatarStore()
    app.dependency_overrides[get_session] = lambda: store
    yield store
    app.dependency_overrides.clear()


@pytest.fixture
def as_user():
    """as_user(USER_A) makes the next requests run as that logged-in user."""

    def switch(user_id):
        app.dependency_overrides[current_user] = lambda: SimpleNamespace(id=user_id)

    return switch


@pytest.fixture
def client():
    return TestClient(app, raise_server_exceptions=False)


def upload(client, data: bytes, name="photo.png", content_type="image/png"):
    return client.put("/api/auth/me/avatar", files={"file": (name, data, content_type)}, headers=ORIGIN)


def test_no_photo_saved_gives_404(client, store, as_user):
    as_user(USER_A)
    assert client.get("/api/auth/me/avatar").status_code == 404


def test_upload_then_read_back_the_same_image(client, store, as_user):
    as_user(USER_A)
    png = image_bytes("PNG")
    assert upload(client, png).status_code == 204

    response = client.get("/api/auth/me/avatar", headers=ORIGIN)
    assert response.status_code == 200
    assert response.content == png
    assert response.headers["content-type"] == "image/png"
    assert "no-store" in response.headers["cache-control"]
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"


def test_the_save_is_a_single_insert_or_replace(client, store, as_user):
    as_user(USER_A)
    upload(client, image_bytes("PNG"))
    assert "ON CONFLICT (user_id) DO UPDATE" in store.sql[-1]


def test_replacing_the_photo_keeps_only_the_new_one(client, store, as_user):
    as_user(USER_A)
    upload(client, image_bytes("PNG"))
    jpeg = image_bytes("JPEG", color=(10, 120, 240))
    assert upload(client, jpeg, "new.jpg", "image/jpeg").status_code == 204

    response = client.get("/api/auth/me/avatar")
    assert response.content == jpeg and response.headers["content-type"] == "image/jpeg"
    assert len(store.rows) == 1


def test_removing_the_photo_restores_no_photo(client, store, as_user):
    as_user(USER_A)
    upload(client, image_bytes("WEBP"), "a.webp", "image/webp")
    assert client.delete("/api/auth/me/avatar").status_code == 204
    assert client.get("/api/auth/me/avatar").status_code == 404
    assert "WHERE user_avatars.user_id =" in store.sql[-1]
    # Removing again is harmless.
    assert client.delete("/api/auth/me/avatar").status_code == 204


def test_each_user_sees_and_removes_only_their_own_photo(client, store, as_user):
    a_png = image_bytes("PNG", color=(1, 2, 3))
    as_user(USER_A)
    upload(client, a_png)

    as_user(USER_B)
    assert client.get("/api/auth/me/avatar").status_code == 404
    assert client.delete("/api/auth/me/avatar").status_code == 204
    b_jpeg = image_bytes("JPEG", color=(9, 9, 9))
    upload(client, b_jpeg, "b.jpg", "image/jpeg")

    as_user(USER_A)
    assert client.get("/api/auth/me/avatar").content == a_png
    as_user(USER_B)
    assert client.get("/api/auth/me/avatar").content == b_jpeg


@pytest.mark.parametrize("method", ["get", "put", "delete"])
def test_not_logged_in_is_refused(client, store, method):
    kwargs = {"files": {"file": ("p.png", image_bytes("PNG"), "image/png")}} if method == "put" else {}
    response = getattr(client, method)("/api/auth/me/avatar", headers=ORIGIN, **kwargs)
    assert response.status_code == 401
    assert store.rows == {}


@pytest.mark.parametrize("data, name, content_type", [
    (b"not an image at all", "fake.png", "image/png"),        # the label says PNG, the bytes do not
    (image_bytes("GIF"), "anim.gif", "image/gif"),             # a real image, but not an allowed type
    (image_bytes("PNG")[:40], "cut.png", "image/png"),         # a truncated PNG
])
def test_only_real_jpeg_png_or_webp_images_are_saved(client, store, as_user, data, name, content_type):
    as_user(USER_A)
    assert upload(client, data, name, content_type).status_code == 400
    assert store.rows == {}


def test_the_type_comes_from_the_bytes_not_the_label(client, store, as_user):
    as_user(USER_A)
    upload(client, image_bytes("JPEG"), "photo.png", "image/png")
    assert client.get("/api/auth/me/avatar").headers["content-type"] == "image/jpeg"


def test_empty_and_oversized_files_are_refused(client, store, as_user, monkeypatch):
    as_user(USER_A)
    assert upload(client, b"").status_code == 400
    monkeypatch.setattr("app.api.avatar.MAX_AVATAR_BYTES", 100)
    response = upload(client, image_bytes("PNG", size=(200, 200)))
    assert response.status_code == 413 and "5 MB" in response.json()["detail"]
    assert store.rows == {}


@pytest.mark.parametrize("method", ["get", "put", "delete"])
def test_a_database_failure_is_a_503_that_the_browser_can_read(client, as_user, method):
    failing = AvatarStore(error=OperationalError("SELECT", {}, Exception("db down")))
    app.dependency_overrides[get_session] = lambda: failing
    as_user(USER_A)
    try:
        kwargs = {"files": {"file": ("p.png", image_bytes("PNG"), "image/png")}} if method == "put" else {}
        response = getattr(client, method)("/api/auth/me/avatar", headers=ORIGIN, **kwargs)
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 503
    assert response.headers["access-control-allow-origin"] == "http://localhost:5173"
