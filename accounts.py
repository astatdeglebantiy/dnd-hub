import argparse
import json
import secrets
import time
from dataclasses import dataclass
from hashlib import sha256
from os import environ
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

import lmdb

Provider = Literal["google", "discord", "email"]
INVITATION_TTL = 24 * 60 * 60


def invitation_digest(code: str) -> str:
    return sha256(code.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class Account:
    id: UUID
    provider: Provider
    subject: str


class InvalidInvitation(ValueError):
    pass


class AccountExists(ValueError):
    pass


class AccountStore:
    def __init__(self, data_dir: Path) -> None:
        directory = data_dir / "accounts"
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self._environment = lmdb.open(str(directory), map_size=64 * 1024**2, mode=0o600)

    def close(self) -> None:
        self._environment.close()

    def issue_invitation(self) -> str:
        code = secrets.token_urlsafe(32)
        key = self._invitation_key(invitation_digest(code))
        with self._environment.begin(write=True) as transaction:
            expires_at = int(time.time()) + INVITATION_TTL
            if not transaction.put(key, str(expires_at).encode("ascii"), overwrite=False):
                raise RuntimeError("Invitation code already exists")
        return code

    def register_verified_identity(self, code: str, provider: Provider, subject: str) -> Account:
        return self.register_verified_identity_with_digest(invitation_digest(code), provider, subject)

    def register_verified_identity_with_digest(self, digest: str, provider: Provider, subject: str) -> Account:
        """Create an account after the caller has verified the provider identity."""
        invitation_key = self._invitation_key(digest)
        identity_key = self._identity_key(provider, subject)
        account = Account(id=uuid4(), provider=provider, subject=subject)

        with self._environment.begin(write=True) as transaction:
            expires_at = transaction.get(invitation_key)
            if expires_at is None or time.time() >= int(expires_at):
                raise InvalidInvitation("Invitation is invalid or expired")
            if not transaction.put(identity_key, account.id.bytes, overwrite=False):
                raise AccountExists("Identity already has an account")
            transaction.delete(invitation_key)

        return account

    def find(self, provider: Provider, subject: str) -> Account | None:
        with self._environment.begin() as transaction:
            account_id = transaction.get(self._identity_key(provider, subject))
        if account_id is None:
            return None
        return Account(id=UUID(bytes=account_id), provider=provider, subject=subject)

    @staticmethod
    def _invitation_key(digest: str) -> bytes:
        return b"invitation:v1:" + bytes.fromhex(digest)

    @staticmethod
    def _identity_key(provider: Provider, subject: str) -> bytes:
        if provider not in ("google", "discord", "email") or not subject:
            raise ValueError("A valid provider and subject are required")
        identity = json.dumps([provider, subject], ensure_ascii=False).encode("utf-8")
        return b"identity:v1:" + sha256(identity).digest()


def main() -> None:
    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().with_name(".env"), override=False)
    parser = argparse.ArgumentParser(description="Issue a single-use registration code")
    parser.add_argument("--data-dir", type=Path, default=environ.get("DND_HUB_DATA_DIR", "data"))
    args = parser.parse_args()

    store = AccountStore(args.data_dir)
    try:
        print(store.issue_invitation())
    finally:
        store.close()


if __name__ == "__main__":
    main()
