import json
import re
from pathlib import Path

MAX_CATALOG_BYTES = 2 * 1024 * 1024
MAX_SPELLS = 2000
SPELL_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")


def spell_key(campaign):
    return b"spells:v1:" + campaign.bytes


def prepared_ids(value):
    if (not isinstance(value, list) or len(value) > MAX_SPELLS
            or any(not isinstance(item, str) or not SPELL_ID.fullmatch(item) for item in value)):
        raise ValueError("Неверный список подготовленных заклинаний.")
    return list(dict.fromkeys(value))


def normalize_catalog(raw):
    if len(raw) > MAX_CATALOG_BYTES:
        raise ValueError("Размер файла превышает 2 МиБ.")
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (ValueError, RecursionError):
        raise ValueError("Нужен JSON-файл в кодировке UTF-8.") from None
    if not isinstance(data, dict) or type(data.get("version")) is not int or data["version"] != 1:
        raise ValueError("Укажи версию формата: version = 1.")
    spells = data.get("spells")
    if not isinstance(spells, list) or not 1 <= len(spells) <= MAX_SPELLS:
        raise ValueError("Поле spells должно содержать от 1 до 2000 записей.")

    def string(record, field, length):
        value = record.get(field, "")
        if not isinstance(value, str) or len(value) > length:
            raise ValueError(f"Поле {field} должно быть строкой длиной до {length} символов.")
        value = value.strip()
        try:
            value.encode()
        except UnicodeError:
            raise ValueError(f"Поле {field} содержит недопустимый символ.") from None
        return value

    result = {}
    for index, record in enumerate(spells, 1):
        try:
            if not isinstance(record, dict):
                raise ValueError("Ожидается объект.")
            key = string(record, "id", 64)
            name = string(record, "name", 120)
            level = record.get("level")
            classes = record.get("classes", [])
            if not SPELL_ID.fullmatch(key) or not name or type(level) is not int or not 0 <= level <= 9:
                raise ValueError("Проверь id, название и круг (0–9).")
            if key in result:
                raise ValueError(f"Повторяющийся ID {key}.")
            if (not isinstance(classes, list) or len(classes) > 30
                    or any(not isinstance(item, str) or not item.strip() or len(item) > 80 for item in classes)):
                raise ValueError("Поле classes должно быть списком названий классов.")
            classes = [string({"class": item}, "class", 80) for item in classes]
            result[key] = {"id": key, "name": name, "level": level, "classes": list(dict.fromkeys(classes)),
                           **{field: string(record, field, limit) for field, limit in
                              (("school", 80), ("description", 12000), ("source", 240),
                               ("license", 120), ("attribution", 1500),
                               ("casting_time", 120), ("range", 120),
                               ("components", 240), ("duration", 120))}}
        except ValueError as error:
            raise ValueError(f"Заклинание №{index}. {error}") from None
    return result


STARTER_SPELLS = normalize_catalog((Path(__file__).resolve().parent / "rules" / "srd51-spells-ru.json").read_bytes())
