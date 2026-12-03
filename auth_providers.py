import base64
import re
import smtplib
import ssl
from dataclasses import dataclass
from email.message import EmailMessage
from hashlib import sha256
from os import environ
from urllib.parse import urlencode, urlsplit

import httpx


@dataclass(frozen=True)
class OAuthProvider:
    authorize_url: str
    token_url: str
    identity_url: str
    scope: str
    subject_field: str
    pkce: bool = False


OAUTH = {
    "discord": OAuthProvider(
        "https://discord.com/oauth2/authorize", "https://discord.com/api/oauth2/token",
        "https://discord.com/api/v10/users/@me", "identify", "id",
    ),
    "google": OAuthProvider(
        "https://accounts.google.com/o/oauth2/v2/auth", "https://oauth2.googleapis.com/token",
        "https://openidconnect.googleapis.com/v1/userinfo", "openid", "sub", True,
    ),
}


def auth_origin() -> str:
    origin = environ.get("DND_HUB_ORIGIN", "http://127.0.0.1:8010").rstrip("/")
    parsed = urlsplit(origin)
    if (
        not parsed.hostname or parsed.username or parsed.path or parsed.query or parsed.fragment
        or parsed.scheme not in {"http", "https"}
        or (parsed.scheme == "http" and parsed.hostname not in {"127.0.0.1", "localhost", "::1"})
    ):
        raise ValueError("DND_HUB_ORIGIN must be an HTTPS origin or an HTTP loopback origin")
    return origin


def oauth_credentials(provider: str) -> tuple[str, str] | None:
    prefix = f"DND_HUB_{provider.upper()}"
    client_id = environ.get(f"{prefix}_CLIENT_ID", "").strip()
    secret = environ.get(f"{prefix}_CLIENT_SECRET", "").strip()
    if client_id and secret:
        return client_id, secret
    return None


def authorization_url(provider: str, origin: str, state: str, verifier: str, client_id: str) -> str:
    config = OAUTH[provider]
    params = {
        "client_id": client_id,
        "response_type": "code",
        "redirect_uri": f"{origin}/auth/{provider}/callback",
        "scope": config.scope,
        "state": state,
    }
    if config.pkce:
        digest = sha256(verifier.encode("ascii")).digest()
        params.update(code_challenge=base64.urlsafe_b64encode(digest).decode().rstrip("="),
                      code_challenge_method="S256")
    return f"{config.authorize_url}?{urlencode(params)}"


async def oauth_subject(
    provider: str, origin: str, code: str, verifier: str, credentials: tuple[str, str],
) -> str:
    config = OAUTH[provider]
    client_id, client_secret = credentials
    data = {
        "client_id": client_id, "client_secret": client_secret,
        "grant_type": "authorization_code", "code": code,
        "redirect_uri": f"{origin}/auth/{provider}/callback",
    }
    if config.pkce:
        data["code_verifier"] = verifier
    async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
        token = await client.post(config.token_url, data=data)
        token.raise_for_status()
        access_token = token.json()["access_token"]
        if not isinstance(access_token, str) or not access_token:
            raise ValueError("Missing access token")
        identity = await client.get(config.identity_url, headers={"Authorization": f"Bearer {access_token}"})
        identity.raise_for_status()
        subject = identity.json()[config.subject_field]
        if not isinstance(subject, str) or not subject:
            raise ValueError("Missing provider identity")
        return subject


def email_enabled() -> bool:
    return bool(environ.get("DND_HUB_SMTP_HOST") and environ.get("DND_HUB_SMTP_FROM"))


def email_identity(value: str) -> str:
    value = value.strip()
    if len(value) > 254 or not re.fullmatch(
        r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
        r"@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", value,
    ):
        raise ValueError("Invalid email address")
    local, domain = value.rsplit("@", 1)
    return f"{local}@{domain.lower()}"


def send_login_email(recipient: str, link: str) -> None:
    message = EmailMessage()
    message["Subject"] = "Вход в Salt Dice"
    message["From"] = environ["DND_HUB_SMTP_FROM"]
    message["To"] = recipient
    message.set_content(
        f"Открой эту ссылку в том же браузере, где запросил вход:\n\n{link}\n\n"
        "Она действует 10 минут и только один раз. Если ты не запрашивал вход, проигнорируй письмо."
    )
    host = environ["DND_HUB_SMTP_HOST"]
    port = int(environ.get("DND_HUB_SMTP_PORT", "587"))
    username = environ.get("DND_HUB_SMTP_USER")
    with smtplib.SMTP(host, port, timeout=8) as smtp:
        smtp.starttls(context=ssl.create_default_context())
        if username:
            smtp.login(username, environ["DND_HUB_SMTP_PASSWORD"])
        smtp.send_message(message)
