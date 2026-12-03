from html import escape
from uuid import UUID

from litestar import Request, get, post
from litestar.exceptions import HTTPException
from litestar.response import Redirect, Response

from auth import HEADERS, render, require_origin
from tables import identity

ABILITIES = (("str", "Сила"), ("dex", "Ловкость"), ("con", "Телосложение"),
             ("int", "Интеллект"), ("wis", "Мудрость"), ("cha", "Харизма"))
TEXT = (("name", "Имя"), ("ancestry", "Раса"), ("class", "Класс"), ("background", "Предыстория"))
NUMBERS = (("level", "Уровень", 1, 20, 1), ("ac", "Класс доспеха", 0, 99, 10),
           ("hp", "Текущие HP", 0, 9999, 1), ("max_hp", "Максимум HP", 1, 9999, 1))
NOTES = (("skills", "Навыки и владения"), ("attacks", "Атаки"), ("inventory", "Инвентарь"),
         ("spells", "Заклинания"), ("notes", "Заметки"))


def sheet_url(campaign, sheet=None):
    path = f"/tables/{campaign}/characters"
    return f"{path}/{sheet}" if sheet else path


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
    return data


def form_fields(sheet):
    fields = []
    for key, label in TEXT:
        value = escape(sheet.get(key, ""), quote=True)
        required = " required" if key == "name" else ""
        fields.append(f'<label>{label}<input name="{key}" value="{value}" maxlength="100"{required}></label>')
    for key, label, low, high, default in NUMBERS + tuple(
            (key, name, 1, 30, 10) for key, name in ABILITIES):
        value = sheet.get(key, default)
        modifier = f" · {(value - 10) // 2:+d}" if (key, label) in ABILITIES else ""
        fields.append(f'<label>{label}{modifier}<input type="number" name="{key}" '
                      f'min="{low}" max="{high}" value="{value}" required></label>')
    for key, label in NOTES:
        value = escape(sheet.get(key, ""))
        fields.append(f'<label class="sheet-notes">{label}<textarea name="{key}" maxlength="2000">{value}</textarea></label>')
    return "".join(fields)


@get("/tables/{campaign:uuid}/characters")
async def character_list(request: Request, campaign: UUID) -> Response:
    account = identity(request)
    try:
        sheets = request.app.state.campaigns.characters(campaign, account)
    except PermissionError:
        raise HTTPException(status_code=404) from None
    links = "".join(f'<li><a class="campaign-link" href="{sheet_url(campaign, item["id"])}">'
                    f'{escape(item["name"])}</a></li>' for item in sheets)
    return render("characters", table=f"/tables/{campaign}", links=links,
                  create=sheet_url(campaign, "new"))


@get("/tables/{campaign:uuid}/characters/{sheet:str}")
async def character_sheet(request: Request, campaign: UUID, sheet: str) -> Response:
    account = identity(request)
    store = request.app.state.campaigns
    try:
        data = store.characters(campaign, account, sheet=sheet)
    except (PermissionError, KeyError):
        raise HTTPException(status_code=404) from None
    return render("character", back=sheet_url(campaign), action=sheet_url(campaign, sheet),
                  title=escape(data.get("name", "Новый персонаж")), fields=form_fields(data))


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
    return Redirect(sheet_url(campaign, saved["id"]), status_code=303, headers=HEADERS)
