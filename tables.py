from html import escape
from uuid import UUID

from litestar import Request, WebSocket, get, post, websocket
from litestar.exceptions import HTTPException, WebSocketDisconnect
from litestar.params import FromPath
from litestar.response import Redirect, Response
from litestar.router import Router

from auth import HEADERS, SESSION_COOKIE, current_session, render, require_origin


def identity(request: Request) -> UUID:
    session = current_session(request)
    if not session:
        raise HTTPException(status_code=401, detail="Войди в аккаунт.")
    return UUID(session["account_id"])


def table_url(campaign: UUID) -> str:
    return f"/tables/{campaign}"


@post("/tables", request_max_body_size=4096)
async def create(request: Request) -> Response:
    require_origin(request)
    account = identity(request)
    form = await request.form()
    try:
        campaign = request.app.state.campaigns.create(str(form.get("name", "")), account)
    except ValueError as error:
        return render("table_message", message=str(error))
    return Redirect(table_url(campaign.id), status_code=303, headers=HEADERS)


@post("/tables/join", request_max_body_size=4096)
async def join(request: Request) -> Response:
    require_origin(request)
    account = identity(request)
    form = await request.form()
    try:
        campaign = request.app.state.campaigns.join(account, str(form.get("code", "")).strip())
    except ValueError as error:
        return render("table_message", message=str(error))
    return Redirect(table_url(campaign), status_code=303, headers=HEADERS)


@get("/tables/{campaign:uuid}")
async def table(request: Request, campaign: FromPath[UUID]) -> Response:
    if not current_session(request):
        return Redirect("/login", status_code=303, headers=HEADERS)
    store = request.app.state.campaigns
    try:
        board = store.board(campaign, identity(request))
    except PermissionError:
        raise HTTPException(status_code=404)
    return render("table", title=escape(store.get(campaign).name), gm="" if board["role"] in ("gm", "assistant") else "hidden",
                  master="" if board["role"] == "gm" else "hidden")


@post("/tables/{campaign:uuid}/invite")
async def invite(request: Request, campaign: FromPath[UUID]) -> Response:
    require_origin(request)
    try:
        code = request.app.state.campaigns.invite(campaign, identity(request))
    except PermissionError:
        raise HTTPException(status_code=403)
    return Response({"code": code}, headers=HEADERS)


@post("/tables/{campaign:uuid}/tokens", request_max_body_size=16384)
async def edit(request: Request, campaign: FromPath[UUID], data: dict) -> Response:
    require_origin(request)
    try:
        board = request.app.state.campaigns.board(campaign, identity(request), data, request.query_params.get("scene"))
    except PermissionError:
        raise HTTPException(status_code=403)
    except (TypeError, ValueError, AttributeError) as error:
        raise HTTPException(status_code=400, detail=str(error))
    return Response(board, headers=HEADERS)


@websocket("/tables/{campaign:uuid}/live")
async def live(socket: WebSocket, campaign: FromPath[UUID]) -> None:
    if socket.headers.get("origin") != socket.app.state.auth_origin:
        await socket.close(code=1008)
        return
    token = socket.cookies.get(SESSION_COOKIE, "")
    previous = None
    try:
        while True:
            session = socket.app.state.auth.get("session", token)
            if not session:
                await socket.close(code=1008)
                return
            try:
                store = socket.app.state.campaigns
                account = UUID(session["account_id"])
                try:
                    board = store.board(campaign, account, scene=socket.query_params.get("scene"))
                except PermissionError:
                    board = store.board(campaign, account)
            except PermissionError:
                await socket.close(code=1008)
                return
            if previous is None:
                await socket.accept()
            if board != previous:
                await socket.send_json(board)
                previous = board
            if await socket.receive_text() != "sync":
                await socket.close(code=1008)
                return
    except WebSocketDisconnect:
        pass


@post("/tables/{campaign:uuid}/map", request_max_body_size=4 * 1024 * 1024)
async def upload_map(request: Request, campaign: FromPath[UUID]) -> Response:
    require_origin(request)
    account = identity(request)
    try:
        request.app.state.campaigns.map_image(campaign, account, await request.body(), request.query_params.get("scene"), request.query_params.get("token"))
    except PermissionError:
        raise HTTPException(status_code=403)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error))
    return Response({"saved": True}, headers=HEADERS)


@get("/tables/{campaign:uuid}/map")
async def map_image(request: Request, campaign: FromPath[UUID]) -> Response:
    store = request.app.state.campaigns
    account = identity(request)
    try:
        scene = request.query_params.get("scene")
        if scene is None:
            scene = store.board(campaign, account)["scene"]
        image = store.map_image(campaign, account, scene=scene, token=request.query_params.get("token"))
    except (PermissionError, ValueError):
        raise HTTPException(status_code=404)
    if not image:
        raise HTTPException(status_code=404)
    media_type = {
        b"GIF8": "image/gif", b"\x89PNG": "image/png", b"RIFF": "image/webp",
    }.get(image[:4], "image/jpeg")
    return Response(image, media_type=media_type, headers={
        **HEADERS, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
    })


@post("/tables/{campaign:uuid}/assistant", request_max_body_size=4096)
async def assistant_role(request: Request, campaign: FromPath[UUID], data: dict) -> Response:
    require_origin(request)
    master = identity(request)
    try:
        member = UUID(data.get("account", ""))
        enabled = data.get("enabled")
        if type(enabled) is not bool:
            raise ValueError("Укажи действие с ролью.")
        request.app.state.campaigns.set_assistant(campaign, master, member, enabled)
    except PermissionError:
        raise HTTPException(status_code=403)
    except (ValueError, AttributeError, TypeError) as error:
        raise HTTPException(status_code=400, detail=str(error))
    return Response({"saved": True}, headers=HEADERS)


@post("/tables/{campaign:uuid}/scene", request_max_body_size=4096)
async def update_scene(request: Request, campaign: FromPath[UUID], data: dict) -> Response:
    require_origin(request)
    try:
        scene = request.app.state.campaigns.update_scene(campaign, identity(request), data)
    except PermissionError:
        raise HTTPException(status_code=403)
    except (ValueError, TypeError) as error:
        raise HTTPException(status_code=400, detail=str(error))
    return Response({"scene": scene}, headers=HEADERS)


tables_router = Router(path="/", route_handlers=[create, join, table, invite, edit, live, map_image, upload_map, assistant_role, update_scene])
