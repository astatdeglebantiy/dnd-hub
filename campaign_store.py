import json
from io import BytesIO
from math import ceil, floor
import re
import secrets
import time
from hashlib import sha256
from dataclasses import asdict, dataclass
from pathlib import Path
from uuid import UUID, uuid4

import lmdb
from PIL import Image

from spell_catalog import MAX_CATALOG_BYTES, MAX_SPELLS, STARTER_SPELLS, spell_key


@dataclass(frozen=True)
class Campaign:
    id: UUID
    name: str
    ruleset: str = "dnd-5e-2014"


class CampaignStore:
    def __init__(self, directory: Path) -> None:
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self._environment = lmdb.open(str(directory), map_size=256 * 1024**2)

    def close(self) -> None:
        self._environment.close()

    def create(self, name: str, owner: UUID | None = None) -> Campaign:
        name = name.strip()
        if not 1 <= len(name) <= 100:
            raise ValueError("Название должно содержать от 1 до 100 символов.")

        campaign = Campaign(id=uuid4(), name=name)
        record = asdict(campaign)
        record["id"] = str(campaign.id)
        payload = json.dumps(record, ensure_ascii=False).encode("utf-8")

        with self._environment.begin(write=True) as transaction:
            if not transaction.put(self._key(campaign.id), payload, overwrite=False):
                raise RuntimeError("Campaign ID already exists")
            if owner is not None:
                transaction.put(self.member_key(owner, campaign.id), b"gm")
        return campaign

    def get(self, campaign_id: UUID) -> Campaign | None:
        with self._environment.begin() as transaction:
            payload = transaction.get(self._key(campaign_id))
        if payload is None:
            return None

        record = json.loads(payload)
        return Campaign(id=UUID(record["id"]), name=record["name"], ruleset=record["ruleset"])

    @staticmethod
    def _key(campaign_id: UUID) -> bytes:
        return b"campaign:v1:" + campaign_id.bytes

    @staticmethod
    def member_key(account: UUID, campaign: UUID) -> bytes:
        return b"member:" + account.bytes + campaign.bytes

    def memberships(self, account: UUID) -> list[Campaign]:
        prefix = b"member:" + account.bytes
        with self._environment.begin() as tx, tx.cursor() as cursor:
            result = []
            if cursor.set_range(prefix):
                for key, _ in cursor:
                    if not key.startswith(prefix):
                        break
                    record = json.loads(tx.get(self._key(UUID(bytes=key[-16:]))))
                    result.append(Campaign(UUID(record["id"]), record["name"], record["ruleset"]))
            return sorted(result, key=lambda campaign: campaign.name.casefold())

    @staticmethod
    def invite_key(code: str) -> bytes:
        return b"table-invite:" + sha256(code.encode()).digest()

    def invite(self, campaign: UUID, account: UUID) -> str:
        code = secrets.token_urlsafe(24)
        with self._environment.begin(write=True) as tx:
            if tx.get(self.member_key(account, campaign)) != b"gm":
                raise PermissionError
            tx.put(self.invite_key(code), campaign.bytes + int(time.time() + 86400).to_bytes(8))
        return code

    def join(self, account: UUID, code: str) -> UUID:
        with self._environment.begin(write=True) as tx:
            key = self.invite_key(code)
            raw = tx.get(key)
            if not raw or int.from_bytes(raw[16:]) <= time.time():
                raise ValueError("Код стола недействителен или уже использован.")
            campaign = UUID(bytes=raw[:16])
            if tx.put(self.member_key(account, campaign), b"player", overwrite=False):
                tx.delete(key)
        return campaign

    @staticmethod
    def moderator_key(account: UUID) -> bytes:
        return b"moderator:" + account.bytes

    def set_moderator(self, account: UUID, enabled: bool) -> None:
        with self._environment.begin(write=True) as tx:
            self.revision(tx, advance=True)
            if enabled:
                tx.put(self.moderator_key(account), b"1")
            else:
                tx.delete(self.moderator_key(account))
                prefix = b"member:" + account.bytes
                with tx.cursor() as cursor:
                    if cursor.set_range(prefix):
                        keys = []
                        for key, role in cursor:
                            if not key.startswith(prefix):
                                break
                            if role == b"assistant":
                                keys.append(key)
                        for key in keys:
                            tx.put(key, b"player")

    def is_moderator(self, account: UUID) -> bool:
        with self._environment.begin() as tx:
            return tx.get(self.moderator_key(account)) is not None

    def set_assistant(self, campaign: UUID, master: UUID, account: UUID, enabled: bool) -> None:
        with self._environment.begin(write=True) as tx:
            if tx.get(self.member_key(master, campaign)) != b"gm":
                raise PermissionError
            key = self.member_key(account, campaign)
            if tx.get(key) not in (b"player", b"assistant"):
                raise ValueError("Укажи ID игрока этой кампании.")
            if enabled and not tx.get(self.moderator_key(account)):
                raise ValueError("Помощником можно назначить только модератора.")
            tx.put(key, b"assistant" if enabled else b"player")
            self.revision(tx, advance=True)

    def scene_index(self, tx, campaign, role):
        key = b"scenes:" + campaign.bytes
        scenes = json.loads(tx.get(key) or '{"main":{"name":"Основная сцена","access":"all"}}')
        allowed = {"gm": {"all", "team", "master"}, "assistant": {"all", "team"}, "player": {"all"}}
        return key, scenes, allowed[role.decode()]

    def scene_scope(self, tx, campaign, role, scene):
        _, scenes, allowed = self.scene_index(tx, campaign, role)
        if scene not in scenes or scenes[scene]["access"] not in allowed:
            raise PermissionError
        return campaign.bytes if scene == "main" else campaign.bytes + UUID(scene).bytes

    def update_scene(self, campaign, account, action):
        with self._environment.begin(write=True) as tx:
            role = tx.get(self.member_key(account, campaign))
            if role != b"gm":
                raise PermissionError
            key, scenes, _ = self.scene_index(tx, campaign, role)
            name, access = action.get("name"), action.get("access")
            if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
                raise ValueError("Укажи название сцены длиной до 80 символов.")
            if access not in ("all", "team", "master"):
                raise ValueError("Выбери доступ к сцене.")
            scene = action.get("id")
            if scene is None and len(scenes) < 32:
                scene = str(uuid4())
            elif scene not in scenes:
                raise ValueError("Сцена не найдена или достигнут предел в 32 сцены.")
            self.revision(tx, advance=True)
            scenes[scene] = {"name": name.strip(), "access": access}
            tx.put(key, json.dumps(scenes, ensure_ascii=False).encode())
            return scene

    @staticmethod
    def position(x, y, grid, snap=False):
        values = []
        for coordinate, bound in ((x, grid["columns"]), (y, grid["rows"])):
            if type(coordinate) not in (int, float) or not 0 <= coordinate < bound:
                raise ValueError("Выбери точку внутри карты.")
            divisions = grid.get("divisions", 1)
            if snap:
                coordinate = min(round(coordinate * divisions), bound * divisions - 1) / divisions
            values.append(round(min(coordinate, bound - 0.0001), 4))
        return values

    @staticmethod
    def color(value):
        if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value):
            return value
        raise ValueError("Выбери цвет.")

    @staticmethod
    def fog_cells(tx, scope):
        return {tuple(cell) for cell in json.loads(tx.get(b"fog:" + scope) or b"[]")}

    @staticmethod
    def crosses_fog(fog, x, y, right, bottom):
        return any((column, row) in fog for column in range(floor(x), max(floor(x) + 1, ceil(right)))
                   for row in range(floor(y), max(floor(y) + 1, ceil(bottom))))

    def token_in_fog(self, fog, token):
        x, y = token["x"], token["y"]
        size = token.get("size", 1)
        return self.crosses_fog(fog, x, y, x + size, y + size)

    @staticmethod
    def masked_image(raw, fog, columns, rows):
        # Render only the visible cells. Never return the original to a player under fog.
        with Image.open(BytesIO(raw)) as source:
            source.thumbnail((2048, 2048))
            source = source.convert("RGBA")
        result = Image.new("RGBA", source.size, "#16141a")
        for y in range(rows):
            for x in range(columns):
                if (x, y) in fog:
                    continue
                box = (x * source.width // columns, y * source.height // rows,
                       (x + 1) * source.width // columns, (y + 1) * source.height // rows)
                result.paste(source.crop(box), box[:2])
        output = BytesIO()
        result.save(output, format="PNG")
        return output.getvalue()

    @staticmethod
    def revision(tx, advance=False):
        key = b"board-revision"
        value = int(tx.get(key) or b"0")
        if advance:
            value += 1
            tx.put(key, str(value).encode())
        return value

    @staticmethod
    def roll_dice(tx, campaign, account, role, action):
        expression = action.get("expression")
        match = re.fullmatch(r"(\d{0,2})[dD](\d{1,4})([+-]\d{1,3})?", expression) if isinstance(expression, str) else None
        if not match:
            raise ValueError("Введи бросок в формате 1d20 или 2d6+3.")
        count, sides, adjustment = match.groups()
        count, sides, adjustment = int(count or 1), int(sides), int(adjustment or 0)
        if not 1 <= count <= 50 or not 2 <= sides <= 1000:
            raise ValueError("От 1 до 50 кубиков, от 2 до 1000 граней.")
        character = None
        sheet_id = action.get("character")
        if sheet_id:
            sheets = json.loads(tx.get(b"characters:" + campaign.bytes) or b"{}")
            sheet = sheets.get(sheet_id) if isinstance(sheet_id, str) else None
            if not sheet or (role != b"gm" and sheet["owner"] != str(account)):
                raise PermissionError
            character = sheet["name"]
        values = [secrets.randbelow(sides) + 1 for _ in range(count)]
        return {"id": str(uuid4()), "account": str(account), "character": character,
                "expression": expression, "values": values, "total": sum(values) + adjustment}

    def board(self, campaign: UUID, account: UUID, action: dict | None = None, scene: str | None = None) -> dict:
        with self._environment.begin(write=action is not None) as tx:
            role = tx.get(self.member_key(account, campaign))
            if role is None:
                raise PermissionError
            _, scenes, allowed = self.scene_index(tx, campaign, role)
            visible = {id: item for id, item in scenes.items() if item["access"] in allowed}
            roll_key = b"rolls:" + campaign.bytes
            rolls = json.loads(tx.get(roll_key) or b"[]")
            rolling = action is not None and action.get("kind") == "roll"
            if rolling:
                rolls = (rolls + [self.roll_dice(tx, campaign, account, role, action)])[-30:]
                tx.put(roll_key, json.dumps(rolls, ensure_ascii=False).encode())
            if scene is None:
                scene = next(iter(visible), None)
            if scene is None:
                if action is not None and not rolling:
                    raise PermissionError
                return {"role": role.decode(), "account": str(account), "scenes": {}, "scene": None,
                        "rolls": rolls, "revision": self.revision(tx, advance=rolling)}
            scope = self.scene_scope(tx, campaign, role, scene)
            key = b"board:" + scope
            tokens = json.loads(tx.get(key) or b"{}")
            settings_key = b"grid:" + scope
            grid = json.loads(tx.get(settings_key) or b'{"columns":24,"rows":16,"image":""}')
            fog = self.fog_cells(tx, scope)
            ink_key = b"ink:" + scope
            strokes = json.loads(tx.get(ink_key) or b"{}")
            if action is not None and not rolling:
                kind = action.get("kind")
                if kind == "place":
                    if role not in (b"gm", b"assistant"):
                        raise PermissionError
                    name = action.get("name")
                    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 50:
                        raise ValueError("Укажи название фишки длиной до 50 символов.")
                    owner = UUID(action["owner"]) if action.get("owner") else account
                    if not tx.get(self.member_key(owner, campaign)):
                        raise ValueError("Владелец должен состоять в кампании.")
                    if len(tokens) >= 200:
                        raise ValueError("На столе уже 200 фишек.")
                    token_id = str(uuid4())
                    size = action.get("size", 1)
                    if type(size) not in (int, float) or not 0.125 <= size <= 8:
                        raise ValueError("Размер от 1/8 до 8 клеток.")
                    tokens[token_id] = {
                        "name": name.strip(), "owner": str(owner), "hidden": action.get("hidden") is True,
                        "size": size, "sticker": action.get("sticker") is True,
                        "color": self.color(action.get("color", "#aa704e")),
                    }
                elif kind == "move":
                    token_id = action.get("id")
                    if token_id not in tokens:
                        raise ValueError("Фишка отсутствует.")
                    if tokens[token_id].get("locked"):
                        raise ValueError("Сначала разблокируй фишку.")
                    if role == b"player" and (tokens[token_id]["owner"] != str(account)
                                               or tokens[token_id].get("hidden")
                                               or self.token_in_fog(fog, tokens[token_id])):
                        raise PermissionError
                elif kind == "fog":
                    if role not in (b"gm", b"assistant"):
                        raise PermissionError
                    mode = action.get("mode")
                    if mode == "all":
                        fog = {(x, y) for x in range(grid["columns"]) for y in range(grid["rows"])}
                    elif mode == "clear":
                        fog.clear()
                    elif mode in ("hide", "reveal"):
                        x, y = action.get("x"), action.get("y")
                        if not (type(x) is int and type(y) is int and
                                0 <= x < grid["columns"] and 0 <= y < grid["rows"]):
                            raise ValueError("Выбери клетку внутри карты.")
                        if mode == "hide":
                            fog.add((x, y))
                        else:
                            fog.discard((x, y))
                    else:
                        raise ValueError("Выбери режим тумана.")
                    tx.put(b"fog:" + scope, json.dumps(sorted(fog)).encode())
                elif kind == "draw":
                    points = action.get("points")
                    if not isinstance(points, list) or not 2 <= len(points) <= 256 or len(strokes) >= 300:
                        raise ValueError("Штрих должен содержать от 2 до 256 точек. Лимит сцены — 300 штрихов.")
                    strokes[str(uuid4())] = {
                        "owner": str(account), "color": self.color(action.get("color")),
                        "points": [self.position(*point, grid) for point in points],
                    }
                    tx.put(ink_key, json.dumps(strokes).encode())
                elif kind == "undo":
                    last = next((id for id in reversed(strokes) if strokes[id]["owner"] == str(account)), None)
                    if last:
                        del strokes[last]
                        tx.put(ink_key, json.dumps(strokes).encode())
                elif kind in {"grid", "hide", "remove", "lock"}:
                    if role not in (b"gm", b"assistant"):
                        raise PermissionError
                    if kind == "grid":
                        for field, axis in (("columns", "x"), ("rows", "y")):
                            size = action.get(field)
                            if type(size) is not int or not 1 <= size <= 64:
                                raise ValueError("Размер сетки — от 1 до 64 клеток.")
                            if any(t[axis] >= size for t in tokens.values()):
                                raise ValueError("Сначала перемести фишки внутрь новой сетки.")
                            grid[field] = size
                        divisions = action.get("divisions", grid.get("divisions", 1))
                        if divisions not in (1, 2, 3, 4, 8) or type(divisions) is not int:
                            raise ValueError("Выбери деление клетки.")
                        grid["divisions"] = divisions
                        fog = {(x, y) for x, y in fog if x < grid["columns"] and y < grid["rows"]}
                        tx.put(b"fog:" + scope, json.dumps(sorted(fog)).encode())
                        tx.put(settings_key, json.dumps(grid).encode())
                    else:
                        token_id = action.get("id")
                        if token_id not in tokens:
                            raise ValueError("Выбери фишку.")
                        if kind == "remove":
                            del tokens[token_id]
                            tx.delete(b"sprite:" + scope + UUID(token_id).bytes)
                        else:
                            field = "locked" if kind == "lock" else "hidden"
                            tokens[token_id][field] = not tokens[token_id].get(field, False)
                else:
                    raise ValueError("Неизвестное действие.")
                if kind in ("place", "move"):
                    tokens[token_id]["x"], tokens[token_id]["y"] = self.position(
                        action.get("x"), action.get("y"), grid, action.get("snap") is True,
                    )
                if kind in ("place", "move", "hide", "remove", "lock"):
                    tx.put(key, json.dumps(tokens, ensure_ascii=False).encode())
            if fog:
                mask = [grid["columns"], grid["rows"], sorted(fog)]
                grid["fogVersion"] = sha256(json.dumps(mask).encode()).hexdigest()
            if role == b"player":
                tokens = {key: token for key, token in tokens.items()
                          if not token.get("hidden") and not self.token_in_fog(fog, token)}
                if fog:
                    strokes = {key: stroke for key, stroke in strokes.items()
                               if not self.crosses_fog(fog,
                                   min(p[0] for p in stroke["points"]), min(p[1] for p in stroke["points"]),
                                   max(p[0] for p in stroke["points"]) + 0.001,
                                   max(p[1] for p in stroke["points"]) + 0.001)}
            return {"role": role.decode(), "account": str(account), "tokens": tokens, "grid": grid,
                    "scenes": visible, "scene": scene, "strokes": strokes, "fog": sorted(fog), "rolls": rolls,
                    "revision": self.revision(tx, advance=action is not None)}

    @staticmethod
    def media_type(payload):
        if payload[4:8] == b"ftyp":
            return "video/mp4"
        if payload.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in payload[:4096]:
            return "video/webm"
        if payload[:6] in (b"GIF87a", b"GIF89a"):
            return "image/gif"
        if payload.startswith(b"\x89PNG\r\n\x1a\n"):
            return "image/png"
        if payload.startswith(b"\xff\xd8\xff"):
            return "image/jpeg"
        if payload.startswith(b"RIFF") and payload[8:12] == b"WEBP":
            return "image/webp"
        raise ValueError("Выбери PNG, JPEG, GIF, WebP, MP4 или WebM.")

    def workspace_layout(self, campaign: UUID, account: UUID, layout: dict | None = None) -> dict | None:
        key = b"workspace:v1:" + campaign.bytes + account.bytes
        with self._environment.begin(write=layout is not None) as tx:
            if tx.get(self.member_key(account, campaign)) is None:
                raise PermissionError
            if layout is None:
                raw = tx.get(key)
                return json.loads(raw) if raw else None
            if any(not isinstance(layout.get(field), dict) for field in ("windows", "notes", "camera")):
                raise ValueError("Неверный формат рабочего пространства.")
            payload = json.dumps(layout, ensure_ascii=False, allow_nan=False).encode()
            if len(payload) > 512 * 1024:
                raise ValueError("Рабочее пространство не помещается на сервере.")
            tx.put(key, payload)
            return layout

    def spell_catalog(self, campaign, account, imported=None):
        key = spell_key(campaign)
        with self._environment.begin(write=imported is not None) as tx:
            role = tx.get(self.member_key(account, campaign))
            if role is None or (imported is not None and role != b"gm"):
                raise PermissionError
            catalog = json.loads(tx.get(key) or b"{}")
            if imported is not None:
                if (imported.keys() - catalog.keys()) & STARTER_SPELLS.keys():
                    raise ValueError("ID встроенного заклинания занят. Для своей версии используй другой ID.")
                updated = {**catalog, **imported}
                payload = json.dumps(updated, ensure_ascii=False, separators=(",", ":")).encode()
                if len(updated) > MAX_SPELLS or len(payload) > MAX_CATALOG_BYTES:
                    raise ValueError("Достигнут лимит каталога кампании (2000 записей или 2 МиБ).")
                tx.put(key, payload)
                catalog = updated
            return {"spells": list({**STARTER_SPELLS, **catalog}.values()), "can_import": role == b"gm"}

    def characters(self, campaign, account, *, sheet=None, data=None, partial=False):
        with self._environment.begin(write=data is not None) as tx:
            role = tx.get(self.member_key(account, campaign))
            if role is None:
                raise PermissionError
            key = b"characters:" + campaign.bytes
            sheets = json.loads(tx.get(key) or b"{}")
            owner = str(account)
            allowed = {id: item for id, item in sheets.items()
                       if role == b"gm" or item["owner"] == owner}
            if sheet is None:
                return list(allowed.values())
            if sheet == "new":
                if data is None:
                    return {}
                if len(sheets) >= 200:
                    raise ValueError("Достигнут лимит листов кампании.")
                sheet = str(uuid4())
            else:
                owner = allowed[sheet]["owner"]
            if data is None:
                return allowed[sheet]
            if partial:
                data = {**allowed[sheet], **data}
            if "prepared_spells" in data:
                selected = data["prepared_spells"]
                if selected:
                    catalog = json.loads(tx.get(spell_key(campaign)) or b"{}")
                    if any(item not in catalog and item not in STARTER_SPELLS for item in selected):
                        raise ValueError("Подготовленное заклинание отсутствует в каталоге кампании.")
            else:
                data = {**data, "prepared_spells": sheets.get(sheet, {}).get("prepared_spells", [])}
            if "equipment" not in data and "equipment" in sheets.get(sheet, {}):
                data = {**data, "equipment": sheets[sheet]["equipment"]}
            record = {**data, "id": sheet, "owner": owner, "edition": "dnd-5e-2014"}
            sheets[sheet] = record
            tx.put(key, json.dumps(sheets, ensure_ascii=False).encode())
            return record

    def map_image(self, campaign, account, image=None, scene=None, token=None):
        with self._environment.begin(write=image is not None) as tx:
            role = tx.get(self.member_key(account, campaign))
            if role is None or (image is not None and role not in (b"gm", b"assistant")):
                raise PermissionError
            scope = self.scene_scope(tx, campaign, role, scene or "main")
            grid_key = b"grid:" + scope
            fog = self.fog_cells(tx, scope) if role == b"player" else set()
            if token is None:
                key = b"map:" + scope
            else:
                token = str(UUID(token))
                key = b"sprite:" + scope + UUID(token).bytes
                board_key = b"board:" + scope
                tokens = json.loads(tx.get(board_key) or b"{}")
                if token not in tokens or (role == b"player" and (tokens[token].get("hidden") or self.token_in_fog(fog, tokens[token]))):
                    raise PermissionError
            if image is not None:
                media_type = self.media_type(image)
                digest = sha256(image).hexdigest()
                if token is None:
                    grid = json.loads(tx.get(grid_key) or b'{"columns":24,"rows":16}')
                    grid["image"] = digest
                    grid["media_type"] = media_type
                    tx.put(grid_key, json.dumps(grid).encode())
                else:
                    tokens[token]["image"] = digest
                    tokens[token]["media_type"] = media_type
                    tx.put(board_key, json.dumps(tokens).encode())
                tx.put(key, image)
                self.revision(tx, advance=True)
            raw = tx.get(key)
            if token is None and fog and raw is not None:
                if self.media_type(raw).startswith("video/"):
                    return None
                grid = json.loads(tx.get(grid_key))
                try:
                    return self.masked_image(raw, fog, grid["columns"], grid["rows"])
                except (OSError, ValueError, Image.DecompressionBombError) as error:
                    raise ValueError("Не удалось открыть карту под туманом.") from error
            return raw


if __name__ == "__main__":
    import argparse
    from os import environ

    parser = argparse.ArgumentParser(description="Manage Salt Dice community moderators")
    parser.add_argument("action", choices=("grant", "revoke"))
    parser.add_argument("account", type=UUID)
    parser.add_argument("--data-dir", type=Path, default=environ.get("DND_HUB_DATA_DIR", "data"))
    args = parser.parse_args()
    store = CampaignStore(args.data_dir)
    try:
        store.set_moderator(args.account, args.action == "grant")
    finally:
        store.close()
