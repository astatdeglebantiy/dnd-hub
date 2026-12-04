from json import loads
import re

DAMAGE = re.compile(r"[1-9][0-9]?d(?:[1-9][0-9]{0,2}|1000)")


def read_equipment(raw):
    def integer(value, low, high):
        if type(value) is not int or not low <= value <= high:
            raise ValueError
        return value

    def label(value):
        if not isinstance(value, str) or not 1 <= len(value.strip()) <= 100:
            raise ValueError
        return value.strip()

    try:
        data = loads(raw)
        coins = integer(data["coins"], 0, 99999999)
        items, attacks = data["items"], data["attacks"]
        if not isinstance(items, list) or not isinstance(attacks, list) or len(items) > 100 or len(attacks) > 50:
            raise ValueError
        casting = data.get("casting", "")
        if casting not in ("", "str", "dex", "con", "int", "wis", "cha"):
            raise ValueError
        return {
            "coins": coins,
            "casting": casting,
            "items": [{"name": label(row["name"]), "quantity": integer(row["quantity"], 1, 999),
                       "weight": integer(row["weight"], 0, 99999)} for row in items],
            "attacks": [{"name": label(row["name"]), "damage": row["damage"], "kind": label(row["kind"]),
                         "ability": row["ability"], "training": integer(row["training"], 0, 1),
                         "bonus": integer(row["bonus"], -99, 99),
                         "damage_bonus": integer(row["damage_bonus"], -99, 99)}
                        for row in attacks if valid_attack(row)],
        }
    except (ValueError, KeyError, TypeError, RecursionError) as error:
        raise ValueError("Проверь кошелёк, снаряжение и формулы атак.") from error


def valid_attack(row):
    if not DAMAGE.fullmatch(row["damage"]) or row["ability"] not in ("", "str", "dex", "con", "int", "wis", "cha"):
        raise ValueError
    return True
