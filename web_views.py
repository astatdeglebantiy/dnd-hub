from hashlib import sha256
from pathlib import Path
from string import Template

from litestar import get
from litestar.exceptions import NotFoundException
from litestar.response import Response

WEB = Path(__file__).resolve().parent / "web"
UI_ASSETS = {}
for name in ("salt-dice.css", "ui.css", "table.css", "table.js", "character.js", "notes.js"):
    content = (WEB / "assets" / name).read_bytes()
    version = sha256(content).hexdigest()[:16]
    UI_ASSETS[name] = (version, content)

TEMPLATES = {}
for path in WEB.glob("*.html"):
    markup = path.read_text(encoding="utf-8")
    for name, (version, _) in UI_ASSETS.items():
        markup = markup.replace(f'"/assets/{name}"', f'"/ui/{version}/{name}"')
    TEMPLATES[path.stem] = Template(markup)


@get("/ui/{version:str}/{name:str}", include_in_schema=False)
async def ui_asset(version: str, name: str) -> Response:
    entry = UI_ASSETS.get(name)
    if entry is None or entry[0] != version:
        raise NotFoundException(headers={"Cache-Control": "no-store"})
    media_type = "text/css" if name.endswith(".css") else "text/javascript"
    return Response(entry[1], media_type=media_type, headers={
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
    })
