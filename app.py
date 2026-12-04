from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, closing
from os import environ
import logging
from traceback import extract_tb
from uuid import uuid4
from pathlib import Path

from dotenv import dotenv_values, load_dotenv
from litestar import Litestar, Request, get
from litestar.exceptions import HTTPException
from litestar.datastructures import CacheControlHeader
from litestar.response import Response
from litestar.static_files import create_static_files_router

from accounts import AccountStore
from auth import auth_router, render
from auth_providers import auth_origin
from auth_store import AuthStore
from campaign_store import CampaignStore
from tables import tables_router
from characters import character_list, character_sheet, import_spells, list_spells, save_character
from web_views import WEB, ui_asset


ROOT = Path(__file__).resolve().parent
ENV_FILE = ROOT / ".env"
load_dotenv(ENV_FILE, override=False)
for name, value in dotenv_values(ENV_FILE).items():
    if name in {"DND_HUB_DISCORD_CLIENT_ID", "DND_HUB_DISCORD_CLIENT_SECRET"} and value and not environ.get(name, "").strip():
        environ[name] = value


def report_error(request: Request, error: Exception) -> Response:
    if isinstance(error, HTTPException):
        return Response({"status_code": error.status_code, "detail": error.detail},
                        status_code=error.status_code, headers=error.headers)
    reference = uuid4().hex[:10]
    frames = " → ".join(f"{Path(frame.filename).name}:{frame.lineno}:{frame.name}"
                        for frame in extract_tb(error.__traceback__))
    logging.getLogger("salt_dice").error("Request %s failed: %s [%s]",
                                        reference, type(error).__name__, frames)
    return Response({"status_code": 500, "detail": f"Ошибка сервера. Код: {reference}"},
                    status_code=500, headers={"Cache-Control": "no-store"})


@get("/", include_in_schema=False)
async def home() -> Response:
    return render("index")


@get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


def create_app(data_dir: Path | None = None) -> Litestar:
    if data_dir is None:
        data_dir = Path(environ.get("DND_HUB_DATA_DIR", "data"))

    @asynccontextmanager
    async def lifespan(app: Litestar) -> AsyncIterator[None]:
        with (
            closing(CampaignStore(data_dir)) as campaigns,
            closing(AccountStore(data_dir)) as accounts,
            closing(AuthStore(data_dir)) as auth,
        ):
            app.state.campaigns = campaigns
            app.state.accounts = accounts
            app.state.auth = auth
            app.state.auth_origin = auth_origin()
            yield

    assets = create_static_files_router(
        path="/assets", directories=[WEB / "assets"],
        cache_control=CacheControlHeader(no_cache=True),
    )
    return Litestar(route_handlers=[home, health, auth_router, tables_router, character_list, character_sheet, save_character, list_spells, import_spells, ui_asset, assets], lifespan=[lifespan],
                    exception_handlers={500: report_error})


app = create_app()
