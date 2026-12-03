from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from os import environ
from pathlib import Path

from litestar import Litestar, get

from accounts import AccountStore
from campaign_store import CampaignStore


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

    return Litestar(route_handlers=[health], lifespan=[lifespan])


app = create_app()
