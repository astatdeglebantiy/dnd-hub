import logging
from html import escape
from uuid import UUID
from uuid import uuid4
from urllib.parse import urlencode

import httpx
from litestar import Request, Response, get, post
from litestar.exceptions import PermissionDeniedException
from litestar.params import FromPath, FromQuery
from litestar.response import Redirect
from litestar.router import Router

from accounts import AccountExists, InvalidInvitation, Provider, invitation_digest
from auth_providers import authorization_url, oauth_credentials, oauth_subject
from auth_store import FLOW_TTL, SESSION_TTL, new_token

from web_views import TEMPLATES
FLOW_COOKIE = "dnd_flow"
SESSION_COOKIE = "dnd_session"
LABELS = {"discord": "Discord", "google": "Google", "email": "Email", "guest": "гость"}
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


def render(page: str, **values: str) -> Response[str]:
    return Response(
        TEMPLATES[page].substitute(values), media_type="text/html",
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

    form = (
        '<form method="post" action="/auth/start">'
        '<button name="provider" value="guest">Войти гостем</button></form>'
    )
    if oauth_credentials("discord"):
        form = (
            '<form method="post" action="/auth/start">'
            '<label for="invite">Код приглашения <small>только при первом входе</small></label>'
            '<input id="invite" name="invite" maxlength="43" autocomplete="off" spellcheck="false">'
            '<button name="provider" value="discord">Войти через Discord</button></form>'
        ) + form
    else:
        form += '<p>Сейчас доступен гостевой вход.</p>'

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

    if provider == "guest":
        if current_session(request):
            return Redirect("/account", status_code=303, headers=HEADERS)
        if not store.permit_oauth():
            return login_status("limited")
        return open_session(request, uuid4(), "guest")
    if provider == "discord" and (credentials := oauth_credentials(provider)):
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

    return open_session(request, account.id, provider)


def open_session(request: Request, account_id: UUID, provider: str) -> Redirect:
    store = request.app.state.auth
    session = store.create("session", {"account_id": str(account_id), "provider": provider}, SESSION_TTL)
    store.get("session", request.cookies.get(SESSION_COOKIE, ""), consume=True)
    response = Redirect("/account", status_code=303, headers=HEADERS)
    set_cookie(response, request, SESSION_COOKIE, session, SESSION_TTL)
    return response


@get("/auth/{provider:str}/callback", include_in_schema=False)
async def callback(request: Request, provider: FromPath[str]) -> Redirect:
    state = request.query_params.get("state", "")
    code = request.query_params.get("code", "")
    browser = request.cookies.get(FLOW_COOKIE)
    if not browser or len(browser) != 43:
        return login_status("expired")

    store = request.app.state.auth
    if provider != "discord" or not (credentials := oauth_credentials(provider)):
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
    except (httpx.HTTPError, KeyError, ValueError, TypeError) as error:
        response_code = error.response.status_code if isinstance(error, httpx.HTTPStatusError) else "-"
        logging.getLogger("salt_dice").warning("Discord sign-in failed: %s (HTTP %s)",
                                              type(error).__name__, response_code)
        return login_status("failed")
    return finish(request, "discord", subject, flow["invite"])


@get("/account", include_in_schema=False)
async def account_page(request: Request) -> Response:
    session = current_session(request)
    if not session:
        return Redirect("/login", status_code=303, headers=HEADERS)
    account_id = UUID(session["account_id"])
    store = request.app.state.campaigns
    campaigns = store.memberships(account_id)
    links = "".join(f'<li><a class="campaign-link" href="/tables/{c.id}">{escape(c.name)}</a></li>' for c in campaigns)
    guest = session["provider"] == "guest"
    return render("account", provider="Гостевой вход" if guest else f"Вход через {LABELS[session['provider']]}",
                  create_hidden="hidden" if guest else "", campaigns=links or "<li>У тебя пока нет кампаний.</li>", account_id=str(account_id),
                  community_role="Модератор" if store.is_moderator(account_id) else "Игрок")


@post("/auth/logout", status_code=303, include_in_schema=False)
async def logout(request: Request) -> Redirect:
    require_origin(request)
    request.app.state.auth.get("session", request.cookies.get(SESSION_COOKIE, ""), consume=True)
    response = Redirect("/", status_code=303, headers=HEADERS)
    set_cookie(response, request, SESSION_COOKIE, "", 0)
    return response


auth_router = Router(path="/", route_handlers=[login, start, callback, account_page, logout])
