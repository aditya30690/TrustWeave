"""Origin gate: only the Vercel front end may call the API.

Used when the API is reached through a tunnel (for example a Cloudflare Tunnel to this machine) instead of the Oracle
server, where Caddy does the same check. Vercel adds the shared secret to every proxied /api request (vercel.json,
taken from the ORIGIN_SECRET environment variable on Vercel, never from the repository). Requests without it are
refused before any route, CORS or database code runs. Only the bare liveness check /health stays public.

Because only Vercel knows the secret, the X-Forwarded-For header of an accepted request is trustworthy: Vercel
overwrites it with the visitor's address (later proxies such as Cloudflare only append), so its first entry is used as
the client IP for rate limiting. Requests without the secret never get that far, so a client cannot fake its IP.
"""
from __future__ import annotations

import hmac
import ipaddress
import json

PUBLIC_PATHS = {"/health"}
HEADER = b"x-origin-secret"
MIN_SECRET_LENGTH = 32


def first_forwarded_ip(value: str | None) -> str | None:
    """The first valid IP in an X-Forwarded-For value, or None."""
    if not value:
        return None
    candidate = value.split(",")[0].strip()
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return None


class OriginGateMiddleware:
    """Pure ASGI middleware (no response buffering, so uploads and streaming are unaffected)."""

    def __init__(self, app, secret: str):
        if len(secret) < MIN_SECRET_LENGTH:
            raise ValueError(f"ORIGIN_SECRET must be at least {MIN_SECRET_LENGTH} characters.")
        self.app = app
        self.secret = secret.encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        headers = dict(scope.get("headers") or [])
        supplied = headers.get(HEADER, b"")
        if hmac.compare_digest(supplied, self.secret):
            client_ip = first_forwarded_ip(headers.get(b"x-forwarded-for", b"").decode("latin-1"))
            if client_ip:
                scope.setdefault("state", {})["client_ip"] = client_ip
            # The secret is not passed on to the application (it never appears in request logs or handlers).
            scope = dict(scope)
            scope["headers"] = [(k, v) for k, v in scope["headers"] if k != HEADER]
            return await self.app(scope, receive, send)

        if scope.get("path") in PUBLIC_PATHS and scope.get("method") in ("GET", "HEAD"):
            return await self.app(scope, receive, send)

        body = json.dumps({"detail": "Forbidden"}).encode()
        await send({
            "type": "http.response.start",
            "status": 403,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
        })
        await send({"type": "http.response.body", "body": body})
