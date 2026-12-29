import asyncio
import logging
import socket
import time
from collections.abc import AsyncGenerator
from datetime import datetime, timezone

import asyncpg
from fastapi import HTTPException
from sqlalchemy import exc as sa_exc
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings

logger = logging.getLogger(__name__)

settings = get_settings()

_db_url = settings.supabase_db_url

if not _db_url.startswith("postgresql+asyncpg://"):
    # The value itself is deliberately not included in the message.
    raise RuntimeError(
        "SUPABASE_DB_URL must start with 'postgresql+asyncpg://' "
        "(the async driver is required)."
    )

# Connection behaviour (none of these change what is stored or how it is protected):
#   timeout          seconds asyncpg waits to open a connection, so an unreachable database fails in seconds
#                    instead of hanging every request
#   command_timeout  upper bound for one statement on a half-dead connection
_connect_args: dict = {"timeout": 10, "command_timeout": 60}

# Supabase's transaction pooler (port 6543) does not support asyncpg's
# prepared-statement cache, so it must be switched off for that port.
if ":6543/" in _db_url:
    _connect_args["statement_cache_size"] = 0

# create_async_engine does NOT open a connection immediately — SQLAlchemy connects lazily, on first use.
#   pool_pre_ping   tests a pooled connection before handing it out and silently replaces it if it went stale
#                   (for example after the laptop slept or the pooler dropped an idle connection)
#   pool_recycle    replace a connection after 30 minutes. A new connection to Supabase costs about 2.5 s (TLS and
#                   authentication across ~150 ms round trips), so recycling every 5 minutes made the first sign-in
#                   after a quiet spell slow. Stale connections are still caught by pool_pre_ping, and the keep-alive
#                   below stops the pooler from closing the connection that is in use as idle.
#   pool_use_lifo   hand out the most recently used (warm) connection first, so light traffic keeps reusing one
#                   live connection instead of rotating through colder ones
#   pool_timeout    a request waits at most 10 s for a free connection instead of the 30 s default
engine = create_async_engine(
    _db_url,
    pool_pre_ping=True,
    pool_recycle=1800,
    pool_use_lifo=True,
    pool_size=5,
    max_overflow=5,
    pool_timeout=10,
    connect_args=_connect_args,
)

KEEPALIVE_SECONDS = 120


async def keep_connection_warm(interval: float = KEEPALIVE_SECONDS) -> None:
    """Every `interval` seconds, run SELECT 1 on the warm pooled connection (one cheap query, no data touched), so
    the next real request does not pay for a new connection. Never raises; stops when cancelled at shutdown."""
    import asyncio

    from sqlalchemy import text

    while True:
        await asyncio.sleep(interval)
        try:
            async with engine.connect() as connection:
                await connection.execute(text("SELECT 1"))
        except asyncio.CancelledError:
            raise
        except Exception as error:  # noqa: BLE001 - availability is reported by the normal request path
            logger.debug("Database keep-alive failed (%s)", type(error).__name__)

# expire_on_commit=False: without this, SQLAlchemy would invalidate all
# loaded object attributes after every commit, forcing a fresh query to
# re-read them. It is the standard setting for async sessions.
async_session_factory = async_sessionmaker(engine, expire_on_commit=False)


# --------------------------------------------------------------------------- availability

# Messages for the operator (logs, /health/ready). They never contain the connection string, host or credentials.
REASON_MESSAGES = {
    "project_not_found": (
        "The Supabase connection pooler does not recognise this project (tenant/user not found). "
        "The project is most likely paused after a period of inactivity, or it was deleted. "
        "Restore it in the Supabase dashboard; the connection details in .env do not need to change unless "
        "Supabase shows different ones."
    ),
    "auth_failed": "The database rejected the username or password in SUPABASE_DB_URL.",
    "dns": "The database hostname could not be resolved (DNS). Check the internet connection and the host in SUPABASE_DB_URL.",
    "network": "The database server could not be reached (connection refused or reset).",
    "timeout": "The database did not answer in time.",
    "busy": "The database is refusing new connections right now (too many connections or starting up).",
    "connection_lost": "The connection to the database was lost.",
    "pool_timeout": "All database connections are busy; no connection became free in time.",
    "unknown": "The database is unavailable.",
}

# Message for users of the website (API responses). Deliberately general.
PUBLIC_MESSAGE = (
    "The TrustWeave database is temporarily unavailable, so this action cannot be completed right now. "
    "Please try again in a few minutes."
)


class DatabaseUnavailableError(Exception):
    """A request needed the database, but the database could not be reached. Answered as HTTP 503."""

    def __init__(self, reason: str = "unknown"):
        super().__init__(REASON_MESSAGES.get(reason, REASON_MESSAGES["unknown"]))
        self.reason = reason


_state: dict = {"available": None, "reason": None, "message": None, "checked_at": None}


def database_state() -> dict:
    """The last known database availability (None = not checked yet). Safe to return from an API."""
    return dict(_state)


def mark_available() -> None:
    if _state["available"] is False:
        logger.info("Database connection restored.")
    _state.update(available=True, reason=None, message=None, checked_at=datetime.now(timezone.utc).isoformat())


def mark_unavailable(reason: str) -> None:
    if _state["available"] is not False or _state["reason"] != reason:
        logger.error("Database unavailable (%s): %s", reason, REASON_MESSAGES.get(reason, ""))
    _state.update(
        available=False,
        reason=reason,
        message=REASON_MESSAGES.get(reason, REASON_MESSAGES["unknown"]),
        checked_at=datetime.now(timezone.utc).isoformat(),
    )


def _raised_by_db_driver(error: BaseException) -> bool:
    """True when the traceback passes through asyncpg or SQLAlchemy (so a bare OSError really came from the database)."""
    tb = error.__traceback__
    while tb is not None:
        name = tb.tb_frame.f_code.co_filename.replace("\\", "/")
        if "/asyncpg/" in name or "/sqlalchemy/" in name:
            return True
        tb = tb.tb_next
    return False


def classify_db_error(error: BaseException) -> str | None:
    """
    Returns a reason code when `error` means "the database cannot be reached", otherwise None.

    Errors that only concern one statement (constraint violations, bad SQL, missing rows) return None, so they are
    still handled by the code that caused them.
    """
    seen: set[int] = set()
    current: BaseException | None = error
    depth = 0
    while current is not None and id(current) not in seen and depth < 8:
        seen.add(id(current))
        depth += 1
        message = str(current)

        if isinstance(current, asyncpg.exceptions.InternalServerError) and (
            "tenant/user" in message or "ENOTFOUND" in message
        ):
            return "project_not_found"
        if isinstance(current, (asyncpg.exceptions.InvalidPasswordError,
                                asyncpg.exceptions.InvalidAuthorizationSpecificationError)):
            return "auth_failed"
        if isinstance(current, (asyncpg.exceptions.TooManyConnectionsError,
                                asyncpg.exceptions.CannotConnectNowError)):
            return "busy"
        if isinstance(current, (asyncpg.exceptions.ConnectionDoesNotExistError,
                                asyncpg.exceptions.ConnectionFailureError)):
            return "connection_lost"
        if isinstance(current, sa_exc.TimeoutError):
            return "pool_timeout"
        if isinstance(current, sa_exc.DBAPIError) and current.connection_invalidated:
            return "connection_lost"
        if isinstance(current, (socket.gaierror, OSError, TimeoutError)) and _raised_by_db_driver(current):
            if isinstance(current, socket.gaierror):
                return "dns"
            if isinstance(current, TimeoutError):
                return "timeout"
            return "network"

        current = getattr(current, "orig", None) or current.__cause__ or current.__context__
    return None


async def check_connection() -> None:
    """
    Opens one connection and runs SELECT 1. Raises if the database cannot be reached.
    """
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    mark_available()
    logger.info("Database connection verified (SELECT 1 succeeded).")


async def probe_database(timeout: float = 8.0) -> tuple[bool, str | None]:
    """One bounded availability check. Never raises. Updates the shared availability state."""
    try:
        await asyncio.wait_for(check_connection(), timeout=timeout)
        return True, None
    except Exception as error:  # noqa: BLE001 - every failure is classified and reported
        reason = classify_db_error(error) or ("timeout" if isinstance(error, TimeoutError) else "unknown")
        mark_unavailable(reason)
        return False, reason


# Reasons that will not fix themselves within a few seconds, so retrying at startup only delays it.
_NOT_TRANSIENT = {"project_not_found", "auth_failed"}


async def wait_for_database(attempts: int = 3, base_delay: float = 1.0) -> bool:
    """
    Startup check with a bounded number of attempts and exponential backoff (1 s, 2 s, ...).

    Returns False instead of raising, so the API can start in a degraded mode: endpoints that need the database
    answer 503 and recover by themselves once the database is reachable again (connections are opened lazily and
    checked with pool_pre_ping).
    """
    for attempt in range(1, attempts + 1):
        ok, reason = await probe_database()
        if ok:
            return True
        if reason in _NOT_TRANSIENT or attempt == attempts:
            break
        delay = base_delay * (2 ** (attempt - 1))
        logger.warning("Database check %d/%d failed (%s); retrying in %.0f s.", attempt, attempts, reason, delay)
        await asyncio.sleep(delay)
    logger.error(
        "Starting WITHOUT a database connection. Database features will answer 503 until it is reachable. %s",
        REASON_MESSAGES.get(_state.get("reason") or "unknown", ""),
    )
    return False


_ready_cache: dict = {"at": 0.0, "result": None}


async def readiness(max_age: float = 5.0) -> tuple[bool, dict]:
    """Cached availability check for /health/ready, so repeated polling does not open a connection every time."""
    now = time.monotonic()
    if _ready_cache["result"] is None or now - _ready_cache["at"] > max_age:
        ok, _ = await probe_database(timeout=5.0)
        _ready_cache.update(at=now, result=ok)
    return bool(_ready_cache["result"]), database_state()


async def close_engine() -> None:
    """Disposes the engine's connection pool. Called on app shutdown."""
    await engine.dispose()
    logger.info("Database engine disposed.")


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    """
    FastAPI dependency that yields one database session per request and
    guarantees it's closed afterward (the `async with` block handles
    that even if the request raises an exception). Use it via:

        async def some_endpoint(session: AsyncSession = Depends(get_session)):
            ...

    If the request fails because the database cannot be reached, the error is turned into
    DatabaseUnavailableError, which the app answers with HTTP 503 (inside the CORS middleware, so the browser can
    read it). Every other error is passed on unchanged.
    """
    async with async_session_factory() as session:
        try:
            yield session
        except (DatabaseUnavailableError, HTTPException):
            # An HTTPException is a deliberate answer from the endpoint (it may have been raised while handling a
            # database error, which then becomes its context); it is never rewritten here.
            raise
        except Exception as error:
            reason = classify_db_error(error)
            if reason is None:
                raise
            mark_unavailable(reason)
            raise DatabaseUnavailableError(reason) from error
