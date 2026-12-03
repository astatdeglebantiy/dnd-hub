from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, closing
from os import environ
from pathlib import Path

from dotenv import load_dotenv
from litestar import Litestar, get
from litestar.response import File
from litestar.static_files import create_static_files_router

from accounts import AccountStore
from auth import auth_router
from auth_providers import auth_origin
from auth_store import AuthStore
from campaign_store import CampaignStore
from tables import tables_router
from characters import character_list, character_sheet, save_character


ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
load_dotenv(ROOT / ".env", override=False)


@get("/", include_in_schema=False)
async def home() -> File:
    return File(path=WEB_DIR / "index.html", media_type="text/html", content_disposition_type="inline")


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

    assets = create_static_files_router(path="/assets", directories=[WEB_DIR / "assets"])
    return Litestar(route_handlers=[home, health, auth_router, tables_router, character_list, character_sheet, save_character, assets], lifespan=[lifespan])


app = create_app()
