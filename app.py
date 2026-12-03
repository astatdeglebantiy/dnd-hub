from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from os import environ
from pathlib import Path

from litestar import Litestar, get
from litestar.response import File
from litestar.static_files import create_static_files_router

from accounts import AccountStore
from campaign_store import CampaignStore


WEB_DIR = Path(__file__).resolve().parent / "web"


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
        store = CampaignStore(data_dir)
        app.state.campaigns = store
        try:
            accounts = AccountStore(data_dir)
            app.state.accounts = accounts
            try:
                yield
            finally:
                accounts.close()
        finally:
            store.close()

    assets = create_static_files_router(path="/assets", directories=[WEB_DIR / "assets"])
    return Litestar(route_handlers=[home, health, assets], lifespan=[lifespan])


app = create_app()
