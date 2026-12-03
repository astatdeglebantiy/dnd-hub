from html import escape
import re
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
    if (current_session(request) or {}).get("provider") == "guest":
        raise HTTPException(status_code=403, detail="Для создания кампании войди через Discord.")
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
                  master="" if board["role"] == "gm" else "hidden", characters=f"{table_url(campaign)}/characters", workspace_account=board["account"])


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


@post("/tables/{campaign:uuid}/map", request_max_body_size=16 * 1024 * 1024)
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
    media_type = store.media_type(image)
    headers = {
        **HEADERS, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
    }
    status = 200
    if media_type.startswith("video/"):
        headers["Accept-Ranges"] = "bytes"
        requested = request.headers.get("range")
        if requested:
            size = len(image)
            match = re.fullmatch(r"bytes=([0-9]{0,12})-([0-9]{0,12})", requested)
            if match and any(match.groups()):
                first, last = match.groups()
                start = int(first) if first else max(0, size - int(last))
                end = min(size - 1, int(last)) if first and last else size - 1
                if 0 <= start <= end < size:
                    headers["Content-Range"] = f"bytes {start}-{end}/{size}"
                    image = image[start:end + 1]
                    status = 206
                else:
                    headers["Content-Range"] = f"bytes */{size}"
                    return Response(b"", status_code=416, headers=headers)
    return Response(image, status_code=status, media_type=media_type, headers=headers)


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


@get("/tables/{campaign:uuid}/workspace")
async def get_workspace(request: Request, campaign: FromPath[UUID]) -> Response:
    try:
        layout = request.app.state.campaigns.workspace_layout(campaign, identity(request))
    except PermissionError:
        raise HTTPException(status_code=404) from None
    return Response({"layout": layout}, headers=HEADERS)


@post("/tables/{campaign:uuid}/workspace", request_max_body_size=512 * 1024)
async def save_workspace(request: Request, campaign: FromPath[UUID], data: dict) -> Response:
    require_origin(request)
    try:
        request.app.state.campaigns.workspace_layout(campaign, identity(request), data)
    except PermissionError:
        raise HTTPException(status_code=404) from None
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from None
    return Response({"saved": True}, headers=HEADERS)


tables_router = Router(path="/", route_handlers=[create, join, table, invite, edit, live, map_image, upload_map, assistant_role, update_scene, get_workspace, save_workspace])
