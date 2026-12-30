"""Request body cap: refuses oversized uploads before they are written to temporary storage.

FastAPI spools a multipart upload to a temporary file while parsing it, before an endpoint's own size check can run,
so without this a very large upload fills the disk first. The largest legitimate upload is a 50 MB video; the cap
leaves room for the multipart wrapping.

  * A declared Content-Length above the cap is refused with 413 at once; the body is never read.
  * A body without Content-Length (chunked) is counted as it arrives. When the count passes the cap, reading stops and
    whatever the application was about to answer (FastAPI reports a broken body as 400) is replaced by the 413.

Pure ASGI (no buffering), so normal uploads stream exactly as before.
"""
from __future__ import annotations

import json

MAX_BODY_BYTES = 60 * 1024 * 1024
DETAIL = "The upload is too large. The largest accepted file is 50 MB."


class BodyTooLarge(Exception):
    pass


def _response(detail: str) -> tuple[dict, dict]:
    body = json.dumps({"detail": detail, "code": "request_too_large"}).encode()
    start = {"type": "http.response.start", "status": 413,
             "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
                         (b"connection", b"close")]}
    return start, {"type": "http.response.body", "body": body}


class BodySizeLimitMiddleware:
    def __init__(self, app, max_bytes: int = MAX_BODY_BYTES):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        declared = dict(scope.get("headers") or []).get(b"content-length")
        if declared is not None:
            try:
                too_large = int(declared) > self.max_bytes
            except ValueError:
                too_large = False  # the server rejects a malformed length itself
            if too_large:
                start, body = _response(DETAIL)
                await send(start)
                await send(body)
                return

        received = 0
        exceeded = False
        started = False

        async def counting_receive():
            nonlocal received, exceeded
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    exceeded = True
                    raise BodyTooLarge()
            return message

        async def guarded_send(message):
            nonlocal started
            if exceeded:
                if message["type"] == "http.response.start" and not started:
                    started = True
                    start, body = _response(DETAIL)
                    await send(start)
                    await send(body)
                return  # the application's own answer to the broken body is dropped
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counting_receive, guarded_send)
        except BodyTooLarge:
            pass
        if exceeded and not started:
            start, body = _response(DETAIL)
            await send(start)
            await send(body)
