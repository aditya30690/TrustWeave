import logging

from app.core.config import Settings


def setup_logging(settings: Settings) -> None:
    """
    Configures Python's built-in logging module once, at application
    startup. Every module in the app can then just call
    logging.getLogger(__name__) and inherit this configuration — no
    per-module setup needed.
    """
    logging.basicConfig(
        level=settings.log_level.upper(),
        format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
    )