import json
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

    def create(self, name: str) -> Campaign:
        name = name.strip()
        if not name:
            raise ValueError("Campaign name cannot be empty")

        campaign = Campaign(id=uuid4(), name=name)
        record = asdict(campaign)
        record["id"] = str(campaign.id)
        payload = json.dumps(record, ensure_ascii=False).encode("utf-8")

        with self._environment.begin(write=True) as transaction:
            if not transaction.put(self._key(campaign.id), payload, overwrite=False):
                raise RuntimeError("Campaign ID already exists")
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
