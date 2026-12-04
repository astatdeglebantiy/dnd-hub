import json
from html import escape
from uuid import UUID

from litestar import Request, get, post
from litestar.exceptions import HTTPException
from litestar.response import Redirect, Response

from auth import HEADERS, render, require_origin
from character_catalog import ANCESTRIES, BACKGROUNDS, CLASSES, FEATS, ANCESTRY_GUIDES, CLASS_GUIDES, FEAT_GUIDES
from sheet_equipment import read_equipment
from spell_catalog import MAX_CATALOG_BYTES, normalize_catalog, prepared_ids
from tables import identity
from web_views import TEMPLATES

ABILITIES = (("str", "Сила"), ("dex", "Ловкость"), ("con", "Телосложение"),
             ("int", "Интеллект"), ("wis", "Мудрость"), ("cha", "Харизма"))
TEXT = (("name", "Имя"), ("ancestry", "Раса"), ("class", "Класс"), ("background", "Предыстория"), ("feat", "Черта"))
NUMBERS = (("level", "Уровень", 1, 20, 1), ("ac", "Класс доспеха", 0, 99, 10),
           ("initiative", "Инициатива", -99, 99, 0), ("speed", "Скорость (фт)", 0, 999, 30),
           ("hp", "Текущие HP", 0, 9999, 1), ("max_hp", "Максимум HP", 1, 9999, 1),
           ("temp_hp", "Временные HP", 0, 9999, 0))
NOTES = (("saves", "Спасброски"), ("skills", "Навыки и владения"),
         ("attacks", "Атаки"), ("spells", "Заметки о магии"), ("inventory", "Инвентарь"),
         ("personality", "Личность, идеалы, привязанности и слабости"),
         ("features", "Особенности и черты"), ("notes", "Заметки"))


SHEET_SECTIONS = {
    "identity": ("Паспорт", "M3 4h18v16H3z M7 8h4v4H7z M7 16h10 M14 8h3 M14 12h3"),
    "abilities": ("Характеристики", "M12 2l9 5v10l-9 5-9-5V7z M12 2l6 15H6z M3 7l9 15 9-15"),
    "skills": ("Спасброски и навыки", "M12 21s7-4 7-11V5l-7-3-7 3v5c0 7 7 11 7 11z M9 11l2 2 4-4"),
    "combat": ("Бой и здоровье", "M12 20C3 15 2 10 5 7c2-2 5-2 7 1 2-3 5-3 7-1 3 3 2 8-7 13z M5 12h4l2-3 2 6 2-3h4"),
    "attacks": ("Атаки", "M4 20l5-5m-3-3l6 6m-3-3L20 4l-1 6-7 7 M4 4l6 1 5 5m1 6 4 4"),
    "spells": ("Заклинания", "M3 5c4-1 7 0 9 2 2-2 5-3 9-2v14c-4-1-7 0-9 2-2-2-5-3-9-2z M12 7v14 M7 9v5 M5 11h4 M15 10h3 M15 14h3"),
    "inventory": ("Снаряжение", "M3 8l3-4h12l3 4v12H3z M3 8h18 M9 8v5h6V8"),
    "personality": ("Личность", "M8 8a4 4 0 1 0 8 0 4 4 0 0 0-8 0z M4 20v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2z"),
    "features": ("Особенности", "M12 2l2.6 6.4 6.9.6-5.3 4.5 1.6 6.8-5.8-3.6-5.8 3.6 1.6-6.8L2.5 9l6.9-.6z"),
    "notes": ("Заметки", "M5 3h14v18H5z M8 8h8 M8 12h8 M8 16h5"),
}


def section_icons():
    markup = {}
    for key, (_, path) in SHEET_SECTIONS.items():
        icon = (f'<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" '
                f'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="{path}"/></svg>')
        markup[f"icon_{key}"] = icon
    return markup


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
    if not str(form.get("initiative", "")).strip():
        data["initiative"] = (data["dex"] - 10) // 2
    if data["hp"] > data["max_hp"]:
        raise ValueError("Текущие HP превышают максимум.")
    if "prepared_spells" in form:
        try:
            data["prepared_spells"] = prepared_ids(json.loads(form["prepared_spells"]))
        except (ValueError, RecursionError):
            raise ValueError("Неверный список подготовленных заклинаний.") from None
    if "equipment" in form:
        data["equipment"] = read_equipment(form["equipment"])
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


ABILITY_ICONS = {
    "str": "M4 20l5-5m-3-3l6 6m-3-3L20 4l-1 6-7 7",
    "dex": "M13 2L5 14h6l-1 8 9-12h-6z",
    "con": "M12 20C4 15 2 10 6 7c2-2 4-2 6 1 2-3 4-3 6-1 4 3 2 8-6 13z",
    "int": "M3 5c4-1 7 0 9 2 2-2 5-3 9-2v14c-4-1-7 0-9 2-2-2-5-3-9-2zM12 7v14",
    "wis": "M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12zM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0z",
    "cha": "M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3z",
}


def number_field(sheet, key, label, low, high, default):
    value = sheet.get(key, default)
    modifier = ((value - 10) // 2) if (key, label) in ABILITIES else None
    output = f'<output data-ability="{key}">{modifier:+d}</output>' if modifier is not None else ""
    icon = (
        f'<svg class="ability-icon" viewBox="0 0 24 24" aria-hidden="true">'
        f'<path d="{ABILITY_ICONS[key]}"/></svg>' if key in ABILITY_ICONS else ""
    )
    return (f'<label><span>{icon}{label} {output}</span><input type="number" name="{key}" '
            f'min="{low}" max="{high}" value="{value}" required></label>')


def form_sections(sheet):
    basics = "".join(text_field(sheet, key, label) for key, label in TEXT)
    level, *combat = NUMBERS
    abilities = "".join(number_field(sheet, key, label, 1, 30, 10) for key, label in ABILITIES)
    fields = {}
    for field in combat:
        key = field[0]
        if key == "initiative":
            field = (*field[:-1], (sheet.get("dex", 10) - 10) // 2)
        fields[key] = number_field(sheet, *field)
    prompts = {
        "saves": "Укажи, какими спасбросками владеешь и какие ситуационные бонусы к ним применяются.",
        "skills": "Запиши навыки, инструменты, языки и отметь навыки с компетентностью.",
        "attacks": "Запиши условия атак: дистанцию, боеприпасы и особые эффекты попадания.",
        "spells": "Запиши базовую характеристику магии, ячейки и условия восстановления.",
        "inventory": "Запиши, где лежат предметы, заряды магических вещей и кому принадлежит общая добыча.",
        "personality": "Опиши привычку, важный принцип, дорогого тебе человека или цель и слабость героя.",
        "features": "Запиши способности класса, народа и черт, число применений и когда они восстанавливаются.",
        "notes": "Запиши цели, обещания, имена знакомых или события, к которым хочешь вернуться.",
    }
    guides = []
    for key, source in (("class", CLASS_GUIDES), ("ancestry", ANCESTRY_GUIDES), ("feat", FEAT_GUIDES)):
        name = sheet.get(key)
        if name in source:
            guides.append(f'<details class="sheet-inline-guide"><summary>{escape(name)}</summary><p>{escape(source[name])}</p></details>')
    background = sheet.get("background")
    background_guide = ""
    if background in BACKGROUNDS:
        background_guide = (f'<details class="sheet-inline-guide"><summary>{escape(background)}</summary>'
                      '<p>Запиши полученные от предыстории владения, языки и особенность.</p></details>')
    for key, label in NOTES:
        guidance = "".join(guides) if key == "features" else background_guide if key == "skills" else ""
        fields[key] = (f'<div class="sheet-notes"><p class="sheet-field-title">{prompts[key]}</p>{guidance}'
                       f'<textarea aria-label="{label}" name="{key}" maxlength="2000">{escape(sheet.get(key, ""))}</textarea></div>')
    fields["equipment"] = escape(json.dumps(sheet.get("equipment", {"coins": 0, "items": [], "attacks": []}),
                                            ensure_ascii=False), quote=True)
    proficiency = 2 + (sheet.get("level", 1) - 1) // 4
    return {**fields, "basics": basics + number_field(sheet, *level),
            "abilities": abilities, "proficiency": f"+{proficiency}"}


@get("/tables/{campaign:uuid}/characters")
async def character_list(request: Request, campaign: UUID) -> Response:
    account = identity(request)
    try:
        sheets = request.app.state.campaigns.characters(campaign, account)
    except PermissionError:
        raise HTTPException(status_code=404) from None
    fragment = request.query_params.get("fragment") == "1"
    rows = []
    for item in sheets:
        facts = [item.get("class", ""), f'{item.get("level", 1)} ур.']
        if item["owner"] != str(account):
            facts.append("Лист игрока")
        meta = escape(" · ".join(value for value in facts if value))
        rows.append(
            f'<li><a class="character-roster-link" href="{sheet_url(campaign, item["id"], fragment)}">'
            '<span class="character-roster-icon" aria-hidden="true">◇</span>'
            f'<span class="character-roster-label"><strong>{escape(item["name"])}</strong><small>{meta}</small></span>'
            '<span class="character-roster-arrow" aria-hidden="true">›</span></a></li>'
        )
    roster = ('<ul class="character-roster-list" aria-label="Листы персонажей">' + "".join(rows) + "</ul>"
              if rows else '<p class="character-roster-empty">Пока нет персонажей.</p>')
    heading = ("" if fragment else
               f'<a class="auth-back" href="/tables/{campaign}">← К столу</a><h1>Персонажи</h1>')
    return render_character("characters", fragment, heading=heading, roster=roster,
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
    return render_character("character", fragment, back=sheet_url(campaign, fragment=fragment),
                            action=sheet_url(campaign, sheet, fragment), title=escape(data.get("name", "Новый персонаж")),
                            wizard="true" if sheet == "new" else "false",
                            sheet_id=escape(data.get("id", ""), quote=True),
                            actor=escape(data.get("name", ""), quote=True),
                            spell_url=f"/tables/{campaign}/spells",
                            prepared=escape(json.dumps(data.get("prepared_spells", [])), quote=True),
                            **section_icons(), **form_sections(data))


@post("/tables/{campaign:uuid}/characters/{sheet:str}", request_max_body_size=512 * 1024)
async def save_character(request: Request, campaign: UUID, sheet: str) -> Response:
    require_origin(request)
    account = identity(request)
    autosave = request.query_params.get("autosave") == "1"
    try:
        data = read_sheet(await request.form())
        if autosave:
            keys = set(request.query_params.get("fields", "").split(","))
            if sheet == "new" or not keys <= data.keys():
                raise ValueError("Неверные поля автосохранения.")
            data = {key: data[key] for key in keys}
        saved = request.app.state.campaigns.characters(campaign, account, sheet=sheet, data=data, partial=autosave)
    except (PermissionError, KeyError):
        raise HTTPException(status_code=404) from None
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from None
    if autosave:
        return Response({"name": saved["name"]}, status_code=200, headers=HEADERS)
    return Redirect(sheet_url(campaign, saved["id"], request.query_params.get("fragment") == "1"), status_code=303, headers=HEADERS)


@get("/tables/{campaign:uuid}/spells")
async def list_spells(request: Request, campaign: UUID) -> Response:
    account = identity(request)
    try:
        result = request.app.state.campaigns.spell_catalog(campaign, account)
    except PermissionError:
        raise HTTPException(status_code=404) from None
    return Response(result, headers=HEADERS)


@post("/tables/{campaign:uuid}/spells", request_max_body_size=MAX_CATALOG_BYTES, status_code=200)
async def import_spells(request: Request, campaign: UUID) -> Response:
    require_origin(request)
    account = identity(request)
    store = request.app.state.campaigns
    try:
        if not store.spell_catalog(campaign, account)["can_import"]:
            raise PermissionError
        result = store.spell_catalog(campaign, account, normalize_catalog(await request.body()))
    except PermissionError:
        raise HTTPException(status_code=403) from None
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from None
    return Response(result, headers=HEADERS)
