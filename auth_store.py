import json
import secrets
import time
from hashlib import sha256
from pathlib import Path

import lmdb

FLOW_TTL = 10 * 60
SESSION_TTL = 7 * 24 * 60 * 60


def new_token() -> str:
    return secrets.token_urlsafe(32)


class AuthStore:
    def __init__(self, data_dir: Path) -> None:
        directory = data_dir / "auth"
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self._environment = lmdb.open(str(directory), map_size=64 * 1024**2, mode=0o600)

    def close(self) -> None:
        self._environment.close()

    @staticmethod
    def _key(category: str, value: str) -> bytes:
        return category.encode("ascii") + b":" + sha256(value.encode("utf-8")).digest()

    @staticmethod
    def _expiry_key(key: bytes, expires: int) -> bytes:
        return b"expiry:" + expires.to_bytes(8) + key

    @staticmethod
    def _prune(tx: lmdb.Transaction, now: int) -> None:
        prefix = b"expiry:"
        cutoff = prefix + (now + 1).to_bytes(8)
        with tx.cursor() as cursor:
            while cursor.set_range(prefix):
                expired = cursor.key()
                if not expired.startswith(prefix) or expired >= cutoff:
                    break
                tx.delete(cursor.value())
                tx.delete(expired)

    def create(self, category: str, value: dict[str, str], ttl: int, binding: str = "") -> str:
        token = new_token()
        key = self._key(category, token + binding)
        with self._environment.begin(write=True) as tx:
            now = int(time.time())
            self._prune(tx, now)
            expires = now + ttl
            tx.put(key, json.dumps({"expires": expires, "data": value}).encode())
            tx.put(self._expiry_key(key, expires), key)
        return token

    def get(
        self, category: str, token: str, *, binding: str = "", consume: bool = False,
    ) -> dict[str, str] | None:
        if len(token) != 43:
            return None
        key = self._key(category, token + binding)
        with self._environment.begin(write=consume) as tx:
            raw = tx.pop(key) if consume else tx.get(key)
            if raw is None:
                return None
            record = json.loads(raw)
            expires = record["expires"]
            if consume:
                tx.delete(self._expiry_key(key, expires))
            if time.time() >= expires:
                return None
            return record["data"]

    @staticmethod
    def _take_slot(tx: lmdb.Transaction, key: bytes, window: int, limit: int) -> bool:
        previous_window, count = json.loads(tx.get(key) or b"[0, 0]")
        if window != previous_window:
            count = 0
        if count >= limit:
            return False
        tx.put(key, json.dumps([window, count + 1]).encode())
        return True

    def permit_oauth(self) -> bool:
        with self._environment.begin(write=True) as tx:
            return self._take_slot(tx, b"oauth-minute", int(time.time()) // 60, 120)

    def permit_email(self, recipient: str) -> bool:
        email_key = self._key("email-rate", recipient)
        with self._environment.begin(write=True) as tx:
            now = int(time.time())
            if int(tx.get(email_key) or b"0") > now:
                return False
            if not self._take_slot(tx, b"email-hour", now // 3600, 30):
                return False
            expires = now + 60
            self._prune(tx, now)
            tx.put(email_key, str(expires).encode())
            tx.put(self._expiry_key(email_key, expires), email_key)
            return True
