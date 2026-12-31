"""Per-IP limits on the public analysis endpoints (security audit finding 3).

The analysis endpoints are open to visitors who are not logged in. Without a limit one visitor could keep the
detectors loaded and busy (the memory guard prevents a crash, but everyone else then gets "unavailable"). Two
budgets, counted per client IP over 10 minutes with the same in-memory limiter as sign-in (reset on restart):

  * model endpoints, which load neural networks: AI image, AI video, voice, and the image metadata and comparison
    endpoints (they also run Detectra and Smaug / all three detectors): 20 requests;
  * light endpoints (payment screenshot OCR, email and risk checks): 60 requests.

A refused request gets 429 with Retry-After. The client IP comes from _client_ip, which trusts X-Forwarded-For only
for requests that passed the Vercel origin gate, so a visitor cannot reset their count by faking the header.
"""
from __future__ import annotations

from fastapi import Depends, HTTPException, Request, status

from app.api.auth import LoginRateLimiter, _client_ip

WINDOW_SECONDS = 10 * 60
MODEL_MAX_PER_IP = 20
LIGHT_MAX_PER_IP = 60


def _limiter(limit: int) -> LoginRateLimiter:
    # The "account" key is (ip, budget name), so both counts are per IP and use the same limit.
    return LoginRateLimiter(window_seconds=WINDOW_SECONDS, max_per_account=limit, max_per_ip=limit)


model_limiter = _limiter(MODEL_MAX_PER_IP)
light_limiter = _limiter(LIGHT_MAX_PER_IP)


def _guard(limiter: LoginRateLimiter, name: str):
    def check(request: Request) -> None:
        reservation, retry_after = limiter.start_attempt(_client_ip(request), name)
        if reservation is None:
            minutes = max(1, round(retry_after / 60))
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"Too many analyses from this network. Please try again in about {minutes} minute"
                       f"{'s' if minutes != 1 else ''}.",
                headers={"Retry-After": str(retry_after)},
            )

    return Depends(check)


model_rate_limit = _guard(model_limiter, "model")
light_rate_limit = _guard(light_limiter, "light")


def reset() -> None:
    model_limiter.reset()
    light_limiter.reset()
