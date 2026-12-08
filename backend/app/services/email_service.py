import re
import smtplib
import ssl
from email.message import EmailMessage
from html import unescape

from app.core.config import get_settings


def _plain_text(html: str) -> str:
    """A readable plain-text version of the HTML email, keeping link addresses (the links are the point)."""
    text = re.sub(r'(?is)<a\s[^>]*href="([^"]*)"[^>]*>(.*?)</a>', lambda m: f"{' '.join(re.sub('<[^>]+>', '', m.group(2)).split())}: {m.group(1)}", html)
    text = re.sub(r"(?i)<br\s*/?>|</p>|</h\d>|</div>", "\n", text)
    text = unescape(re.sub(r"<[^>]+>", "", text))
    return "\n".join(line.strip() for line in text.splitlines() if line.strip())


def send_email(to_email: str, subject: str, html: str) -> None:
    settings = get_settings()

    if not settings.smtp_username or not settings.smtp_password:
        raise RuntimeError("SMTP email is not configured.")

    sender = settings.smtp_from_email or settings.smtp_username

    message = EmailMessage()
    message["From"] = f"{settings.app_name} <{sender}>"
    message["To"] = to_email
    message["Subject"] = subject
    message.set_content(_plain_text(html))
    message.add_alternative(html, subtype="html")

    context = ssl.create_default_context()

    with smtplib.SMTP(
        settings.smtp_host,
        settings.smtp_port,
        timeout=settings.smtp_timeout_seconds,
    ) as server:
        server.ehlo()
        server.starttls(context=context)
        server.ehlo()
        server.login(
            settings.smtp_username.strip(),
            settings.smtp_password.get_secret_value().strip(),
        )
        server.send_message(message)
