import json
import secrets
import time
from hashlib import sha256
from dataclasses import asdict, dataclass
from pathlib import Path
from uuid import UUID, uuid4

import lmdb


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

    def board(self, campaign: UUID, account: UUID, action: dict | None = None) -> dict:
        with self._environment.begin(write=action is not None) as tx:
            role = tx.get(self.member_key(account, campaign))
            if role is None:
                raise PermissionError
            key = b"board:" + campaign.bytes
            tokens = json.loads(tx.get(key) or b"{}")
            settings_key = b"grid:" + campaign.bytes
            grid = json.loads(tx.get(settings_key) or b'{"columns":24,"rows":16,"image":""}')
            if action is not None:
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
                    tokens[token_id] = {"name": name.strip(), "owner": str(owner), "hidden": action.get("hidden") is True}
                elif kind == "move":
                    token_id = action.get("id")
                    if token_id not in tokens:
                        raise ValueError("Фишка отсутствует.")
                    if role not in (b"gm", b"assistant") and (tokens[token_id]["owner"] != str(account) or tokens[token_id].get("hidden")):
                        raise PermissionError
                elif kind in {"grid", "hide", "remove"}:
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
                        tx.put(settings_key, json.dumps(grid).encode())
                    else:
                        token_id = action.get("id")
                        if token_id not in tokens:
                            raise ValueError("Выбери фишку.")
                        if kind == "remove":
                            del tokens[token_id]
                        else:
                            tokens[token_id]["hidden"] = not tokens[token_id].get("hidden", False)
                else:
                    raise ValueError("Неизвестное действие.")
                for axis, limit in (("x", grid["columns"]), ("y", grid["rows"])):
                    if kind not in {"place", "move"}:
                        break
                    coordinate = action.get(axis)
                    if type(coordinate) is not int or not 0 <= coordinate < limit:
                        raise ValueError("Выбери клетку внутри карты.")
                    tokens[token_id][axis] = coordinate
                tx.put(key, json.dumps(tokens, ensure_ascii=False).encode())
            if role not in (b"gm", b"assistant"):
                tokens = {key: token for key, token in tokens.items() if not token.get("hidden")}
            return {"role": role.decode(), "account": str(account), "tokens": tokens, "grid": grid}

    def map_image(self, campaign: UUID, account: UUID, image: bytes | None = None) -> bytes | None:
        with self._environment.begin(write=image is not None) as tx:
            role = tx.get(self.member_key(account, campaign))
            key = b"map:" + campaign.bytes
            if role is None or (image is not None and role not in (b"gm", b"assistant")):
                raise PermissionError
            if image is not None:
                if not (image.startswith(b"RIFF") and image[8:12] == b"WEBP"):
                    raise ValueError("Ожидается карта WebP.")
                grid_key = b"grid:" + campaign.bytes
                grid = json.loads(tx.get(grid_key) or b'{"columns":24,"rows":16}')
                grid["image"] = sha256(image).hexdigest()
                tx.put(grid_key, json.dumps(grid).encode())
                tx.put(key, image)
            return tx.get(key)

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
