import logging
import smtplib
from asyncio import to_thread
from html import escape
from uuid import UUID
from pathlib import Path
from string import Template
from typing import cast
from urllib.parse import urlencode

import httpx
from litestar import Request, Response, get, post
from litestar.exceptions import PermissionDeniedException
from litestar.params import FromPath, FromQuery
from litestar.response import Redirect
from litestar.router import Router

from accounts import AccountExists, InvalidInvitation, Provider, invitation_digest
from auth_providers import (
    OAUTH,
    authorization_url,
    email_enabled,
    email_identity,
    oauth_credentials,
    oauth_subject,
    send_login_email,
)
from auth_store import FLOW_TTL, SESSION_TTL, new_token

WEB = Path(__file__).resolve().parent / "web"
FLOW_COOKIE = "dnd_flow"
SESSION_COOKIE = "dnd_session"
LABELS = {"discord": "Discord", "google": "Google", "email": "Email"}
MESSAGES = {
    "invite": "Для нового аккаунта нужен действующий код приглашения.",
    "expired": "Ссылка или попытка входа устарела. Начни вход заново в этом браузере.",
    "failed": "Войти не удалось. Попробуй ещё раз.",
    "email": "Если письмо отправлено, открой ссылку в этом же браузере.",
    "address": "Проверь адрес email.",
    "limited": "Слишком много попыток входа. Попробуй через минуту.",
    "unavailable": "Этот способ входа пока не настроен.",
}
HEADERS = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"}
logger = logging.getLogger(__name__)


def render(page: str, **values: str) -> Response[str]:
    template = Template((WEB / f"{page}.html").read_text(encoding="utf-8"))
    return Response(
        template.substitute(values), media_type="text/html",
        headers={**HEADERS, "Referrer-Policy": "same-origin"},
    )


def login_status(status: str) -> Redirect:
    return Redirect(f"/login?{urlencode({'status': status})}", status_code=303, headers=HEADERS)


def require_origin(request: Request) -> None:
    if request.headers.get("origin") != request.app.state.auth_origin:
        raise PermissionDeniedException("Invalid request origin")


def set_cookie(response: Response, request: Request, name: str, value: str, age: int) -> None:
    response.set_cookie(
        name, value, max_age=age, path="/", httponly=True, samesite="lax",
        secure=request.app.state.auth_origin.startswith("https://"),
    )


def current_session(request: Request) -> dict[str, str] | None:
    return request.app.state.auth.get("session", request.cookies.get(SESSION_COOKIE, ""))


@get("/login", include_in_schema=False)
async def login(request: Request, status: FromQuery[str] = "") -> Response:
    if current_session(request):
        return Redirect("/account", status_code=303, headers=HEADERS)

    options = [
        f'<button name="provider" value="{provider}" type="submit" formnovalidate>Войти через {LABELS[provider]}</button>'
        for provider in OAUTH if oauth_credentials(provider)
    ]
    if email_enabled():
        options.append(
            '<label for="email">Email</label><input id="email" name="email" type="email" '
            'autocomplete="email" maxlength="254">'
            '<button name="provider" value="email" type="submit">Прислать ссылку</button>'
        )
    if options:
        form = (
            '<form method="post" action="/auth/start">'
            '<label for="invite">Код приглашения для нового аккаунта</label>'
            '<input id="invite" name="invite" maxlength="43" autocomplete="off" spellcheck="false">'
            + "".join(options) + "</form>"
        )
    else:
        form = '<p>Вход пока не настроен. Обратись к владельцу Salt Dice.</p>'

    message = f'<p class="auth-status" role="status">{MESSAGES[status]}</p>' if status in MESSAGES else ""
    return render("login", message=message, form=form)


@post("/auth/start", status_code=303, request_max_body_size=4096, include_in_schema=False)
async def start(request: Request) -> Redirect:
    require_origin(request)
    form = await request.form()
    provider = str(form.get("provider", ""))
    invite = str(form.get("invite", "")).strip()
    if invite and len(invite) != 43:
        return login_status("invite")
    invite_hash = invitation_digest(invite)
    origin = request.app.state.auth_origin
    browser = request.cookies.get(FLOW_COOKIE) or new_token()
    if len(browser) != 43:
        browser = new_token()
    store = request.app.state.auth

    if provider == "email" and email_enabled():
        try:
            email = email_identity(str(form.get("email", "")))
        except ValueError:
            return login_status("address")
        if store.permit_email(email):
            token = store.create("email", {"subject": email, "invite": invite_hash}, FLOW_TTL, browser)
            link = f"{origin}/auth/email/callback?{urlencode({'token': token})}"
            try:
                await to_thread(send_login_email, email, link)
            except (OSError, smtplib.SMTPException, KeyError, ValueError):
                store.get("email", token, binding=browser, consume=True)
                logger.warning("Salt Dice could not send a sign-in email")
        response = login_status("email")
    elif provider in OAUTH and (credentials := oauth_credentials(provider)):
        if not store.permit_oauth():
            return login_status("limited")
        verifier = new_token()
        state = store.create(f"oauth-{provider}", {"verifier": verifier, "invite": invite_hash}, FLOW_TTL, browser)
        response = Redirect(
            authorization_url(provider, origin, state, verifier, credentials[0]),
            status_code=303, headers=HEADERS,
        )
    else:
        return login_status("unavailable")

    set_cookie(response, request, FLOW_COOKIE, browser, FLOW_TTL)
    return response


def finish(request: Request, provider: Provider, subject: str, invite: str) -> Redirect:
    accounts = request.app.state.accounts
    account = accounts.find(provider, subject)
    if account is None:
        try:
            account = accounts.register_verified_identity_with_digest(invite, provider, subject)
        except InvalidInvitation:
            return login_status("invite")
        except AccountExists:
            account = accounts.find(provider, subject)
    assert account is not None

    store = request.app.state.auth
    session = store.create("session", {"account_id": str(account.id), "provider": provider}, SESSION_TTL)
    store.get("session", request.cookies.get(SESSION_COOKIE, ""), consume=True)
    response = Redirect("/account", status_code=303, headers=HEADERS)
    set_cookie(response, request, SESSION_COOKIE, session, SESSION_TTL)
    return response


@get("/auth/{provider:str}/callback", include_in_schema=False)
async def callback(request: Request, provider: FromPath[str]) -> Redirect:
    state = request.query_params.get("state", "")
    code = request.query_params.get("code", "")
    token = request.query_params.get("token", "")
    browser = request.cookies.get(FLOW_COOKIE)
    if not browser or len(browser) != 43:
        return login_status("expired")

    store = request.app.state.auth
    if provider == "email" and email_enabled():
        flow = store.get("email", token, binding=browser, consume=True)
        if flow is None:
            return login_status("expired")
        return finish(request, "email", flow["subject"], flow["invite"])

    if provider not in OAUTH or not (credentials := oauth_credentials(provider)):
        return login_status("unavailable")

    flow = store.get(f"oauth-{provider}", state, binding=browser, consume=True)
    if flow is None:
        return login_status("expired")
    if not code or len(code) > 2048:
        return login_status("failed")
    try:
        subject = await oauth_subject(
            provider, request.app.state.auth_origin, code, flow["verifier"], credentials,
        )
    except (httpx.HTTPError, KeyError, ValueError, TypeError):
        return login_status("failed")
    return finish(request, cast(Provider, provider), subject, flow["invite"])


@get("/account", include_in_schema=False)
async def account_page(request: Request) -> Response:
    session = current_session(request)
    if not session:
        return Redirect("/login", status_code=303, headers=HEADERS)
    account_id = UUID(session["account_id"])
    store = request.app.state.campaigns
    campaigns = store.memberships(account_id)
    links = "".join(f'<li><a href="/tables/{c.id}">{escape(c.name)}</a></li>' for c in campaigns)
    return render("account", provider=LABELS[session["provider"]], campaigns=links, account_id=str(account_id),
                  community_role="Модератор" if store.is_moderator(account_id) else "Игрок")


@post("/auth/logout", status_code=303, include_in_schema=False)
async def logout(request: Request) -> Redirect:
    require_origin(request)
    request.app.state.auth.get("session", request.cookies.get(SESSION_COOKIE, ""), consume=True)
    response = Redirect("/", status_code=303, headers=HEADERS)
    set_cookie(response, request, SESSION_COOKIE, "", 0)
    return response


auth_router = Router(path="/", route_handlers=[login, start, callback, account_page, logout])
