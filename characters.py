from html import escape
from uuid import UUID

from litestar import Request, get, post
from litestar.exceptions import HTTPException
from litestar.response import Redirect, Response

from auth import HEADERS, render, require_origin
from character_catalog import ANCESTRIES, BACKGROUNDS, CLASSES, FEATS, character_guide
from tables import identity
from web_views import TEMPLATES

ABILITIES = (("str", "Сила"), ("dex", "Ловкость"), ("con", "Телосложение"),
             ("int", "Интеллект"), ("wis", "Мудрость"), ("cha", "Харизма"))
TEXT = (("name", "Имя"), ("ancestry", "Раса"), ("class", "Класс"), ("background", "Предыстория"), ("feat", "Черта"))
NUMBERS = (("level", "Уровень", 1, 20, 1), ("ac", "Класс доспеха", 0, 99, 10),
           ("hp", "Текущие HP", 0, 9999, 1), ("max_hp", "Максимум HP", 1, 9999, 1))
NOTES = (("skills", "Навыки и владения"), ("attacks", "Атаки"), ("inventory", "Инвентарь"),
         ("spells", "Заклинания"), ("notes", "Заметки"))


def sheet_url(campaign, sheet=None, fragment=False):
    path = f"/tables/{campaign}/characters"
    if sheet:
        path += f"/{sheet}"
    return path + ("?fragment=1" if fragment else "")


def render_character(page, fragment, *, title="", **values):
    content = TEMPLATES[f"{page}_content"].substitute(title=title, **values)
    if fragment:
        return Response(content, media_type="text/html", headers={**HEADERS, "X-Salt-Dice-Fragment": "character"})
    return render(page, title=title, content=content)


def read_sheet(form):
    data = {key: str(form.get(key, "")).strip() for key, _ in TEXT + NOTES}
    if not data["name"] or any(len(data[key]) > 100 for key, _ in TEXT):
        raise ValueError("Укажи имя. Короткие поля вмещают до 100 символов.")
    if any(len(data[key]) > 2000 for key, _ in NOTES):
        raise ValueError("Каждое поле заметок вмещает до 2000 символов.")
    limits = NUMBERS + tuple((key, name, 1, 30, 10) for key, name in ABILITIES)
    for key, name, low, high, default in limits:
        try:
            value = int(str(form.get(key, default)))
        except ValueError:
            value = low - 1
        if not low <= value <= high:
            raise ValueError(f"{name} — от {low} до {high}.")
        data[key] = value
    if data["hp"] > data["max_hp"]:
        raise ValueError("Текущие HP превышают максимум.")
    data["guide"] = character_guide(data)
    return data


def text_field(sheet, key, label):
    value = escape(sheet.get(key, ""), quote=True)
    required = " required" if key == "name" else ""
    entries = {"ancestry": ANCESTRIES, "background": BACKGROUNDS,
               "class": tuple(name for name, _ in CLASSES), "feat": FEATS}.get(key)
    source = f' list="choice-{key}"' if entries else ""
    catalog = ""
    if entries:
        hit_dice = dict(CLASSES) if key == "class" else {}
        options = "".join(f'<option value="{escape(entry, quote=True)}" data-die="{hit_dice.get(entry, "")}"></option>'
                          for entry in entries)
        catalog = f'<datalist id="choice-{key}">{options}</datalist>'
    return (f'<label>{label}<input name="{key}" value="{value}" maxlength="100"'
            f'{required}{source}></label>{catalog}')


def number_field(sheet, key, label, low, high, default):
    value = sheet.get(key, default)
    modifier = ((value - 10) // 2) if (key, label) in ABILITIES else None
    output = f'<output data-ability="{key}">{modifier:+d}</output>' if modifier is not None else ""
    return (f'<label><span>{label} {output}</span><input type="number" name="{key}" '
            f'min="{low}" max="{high}" value="{value}" required></label>')


def form_sections(sheet):
    basics = "".join(text_field(sheet, key, label) for key, label in TEXT)
    level, *combat = NUMBERS
    basics += number_field(sheet, *level)
    stats = "".join(number_field(sheet, key, label, 1, 30, 10) for key, label in ABILITIES)
    stats += "".join(number_field(sheet, *field) for field in combat)
    notes = "".join(f'<label class="sheet-notes">{label}<textarea name="{key}" maxlength="2000">'
                    f'{escape(sheet.get(key, ""))}</textarea></label>' for key, label in NOTES)
    return basics, stats, notes


@get("/tables/{campaign:uuid}/characters")
async def character_list(request: Request, campaign: UUID) -> Response:
    account = identity(request)
    try:
        sheets = request.app.state.campaigns.characters(campaign, account)
    except PermissionError:
        raise HTTPException(status_code=404) from None
    fragment = request.query_params.get("fragment") == "1"
    links = "".join(f'<li><a class="campaign-link" href="{sheet_url(campaign, item["id"], fragment)}">'
                    f'{escape(item["name"])}</a></li>' for item in sheets)
    return render_character("characters", fragment, table=f"/tables/{campaign}", links=links,
                            create=sheet_url(campaign, "new", fragment))


@get("/tables/{campaign:uuid}/characters/{sheet:str}")
async def character_sheet(request: Request, campaign: UUID, sheet: str) -> Response:
    account = identity(request)
    store = request.app.state.campaigns
    try:
        data = store.characters(campaign, account, sheet=sheet)
    except (PermissionError, KeyError):
        raise HTTPException(status_code=404) from None
    fragment = request.query_params.get("fragment") == "1"
    basics, stats, notes = form_sections(data)
    return render_character("character", fragment, back=sheet_url(campaign, fragment=fragment),
                            action=sheet_url(campaign, sheet, fragment), title=escape(data.get("name", "Новый персонаж")),
                            wizard="true" if sheet == "new" else "false", basics=basics, stats=stats, notes=notes,
                            sheet_id=escape(data.get("id", ""), quote=True),
                            actor=escape(data.get("name", ""), quote=True),
                            guide=escape(data.get("guide") or character_guide(data)))


@post("/tables/{campaign:uuid}/characters/{sheet:str}", request_max_body_size=131072)
async def save_character(request: Request, campaign: UUID, sheet: str) -> Response:
    require_origin(request)
    account = identity(request)
    try:
        data = read_sheet(await request.form())
        saved = request.app.state.campaigns.characters(campaign, account, sheet=sheet, data=data)
    except (PermissionError, KeyError):
        raise HTTPException(status_code=404) from None
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from None
    return Redirect(sheet_url(campaign, saved["id"], request.query_params.get("fragment") == "1"), status_code=303, headers=HEADERS)
