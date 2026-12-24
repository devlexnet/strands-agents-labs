"""Where the web app keeps its trips: what the page shows, who may change a trip, and the daily limits.

The agent's own session, conversation and state, lives in Strands' session storage. This store holds what the page
needs to draw a trip quickly: the chat, a progress line while the agent works, the latest trip file and the cards.

Two stores with the same methods: files on our machine for building the page, and DynamoDB on AWS.
"""

import json
import os
import threading
import time
from decimal import Decimal
from pathlib import Path


class Busy(Exception):
    """The agent is working on this trip already. One message at a time."""


# A turn takes at most 5 minutes, the worker's timeout. A trip that says working for longer lost its worker.
STUCK_AFTER = 6 * 60


class Store:
    def create(self, trip_id: str, item: dict) -> None: ...
    def get(self, trip_id: str) -> dict | None: ...
    def update(self, trip_id: str, **values) -> None: ...
    def start_work(self, trip_id: str) -> None:
        """idle -> working, or Busy. Without this, two tabs could load the same session, and the last to save wins."""

    def count(self, key: str, limit: int, ttl_days: int = 2) -> bool:
        """Add one to a counter, unless it has reached the limit. True if it was added."""


class LocalStore(Store):
    """One JSON file per trip in .trips/. A lock in the process does what DynamoDB's conditions do on AWS."""

    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.folder.mkdir(exist_ok=True)
        self.lock = threading.Lock()

    def _path(self, key: str) -> Path:
        return self.folder / f"{key.replace('/', '_').replace('#', '_')}.json"

    def _read(self, key: str) -> dict | None:
        path = self._path(key)
        return json.loads(path.read_text()) if path.exists() else None

    def _write(self, key: str, item: dict) -> None:
        self._path(key).write_text(json.dumps(item, ensure_ascii=False))

    def create(self, trip_id, item):
        with self.lock:
            self._write(trip_id, item)

    def get(self, trip_id):
        with self.lock:
            return self._read(trip_id)

    def update(self, trip_id, **values):
        with self.lock:
            item = self._read(trip_id) or {}
            item.update(values)
            self._write(trip_id, item)

    def start_work(self, trip_id):
        with self.lock:
            item = self._read(trip_id)
            if not item or (item.get("status") == "working" and time.time() - item.get("working_since", 0) < STUCK_AFTER):
                raise Busy()
            item["status"] = "working"
            item["working_since"] = int(time.time())
            self._write(trip_id, item)

    def count(self, key, limit, ttl_days=2):
        with self.lock:
            item = self._read(f"count#{key}") or {"n": 0}
            if item["n"] >= limit:
                return False
            item["n"] += 1
            self._write(f"count#{key}", item)
            return True


class DynamoStore(Store):
    """A DynamoDB table with the key trip_id. Counters live in the same table, as count#<what>#<day>."""

    def __init__(self, table_name: str) -> None:
        import boto3

        self.table = boto3.resource("dynamodb").Table(table_name)

    def create(self, trip_id, item):
        self.table.put_item(Item=to_dynamo({"trip_id": trip_id, **item}))

    def get(self, trip_id):
        item = self.table.get_item(Key={"trip_id": trip_id}).get("Item")
        return from_dynamo(item) if item else None

    def update(self, trip_id, **values):
        names = {f"#k{i}": key for i, key in enumerate(values)}
        self.table.update_item(
            Key={"trip_id": trip_id},
            UpdateExpression="SET " + ", ".join(f"#k{i} = :v{i}" for i in range(len(values))),
            ExpressionAttributeNames=names,
            ExpressionAttributeValues={f":v{i}": to_dynamo(value) for i, value in enumerate(values.values())},
        )

    def start_work(self, trip_id):
        from botocore.exceptions import ClientError

        try:
            self.table.update_item(
                Key={"trip_id": trip_id},
                UpdateExpression="SET #s = :working, working_since = :now",
                ConditionExpression="attribute_exists(trip_id) AND (#s <> :working OR working_since < :stuck)",
                ExpressionAttributeNames={"#s": "status"},
                ExpressionAttributeValues={":working": "working", ":now": int(time.time()), ":stuck": int(time.time()) - STUCK_AFTER},
            )
        except ClientError as error:
            if error.response["Error"]["Code"] == "ConditionalCheckFailedException":
                raise Busy() from None
            raise

    def count(self, key, limit, ttl_days=2):
        from botocore.exceptions import ClientError

        try:
            self.table.update_item(
                Key={"trip_id": f"count#{key}"},
                UpdateExpression="ADD n :one SET expires_at = :expires",
                ConditionExpression="attribute_not_exists(n) OR n < :limit",
                ExpressionAttributeValues={":one": 1, ":limit": limit, ":expires": int(time.time()) + ttl_days * 86_400},
            )
            return True
        except ClientError as error:
            if error.response["Error"]["Code"] == "ConditionalCheckFailedException":
                return False
            raise


def to_dynamo(value):
    """DynamoDB wants Decimal, not float."""
    return json.loads(json.dumps(value), parse_float=Decimal)


def from_dynamo(value):
    """And json wants float, not Decimal."""
    return json.loads(json.dumps(value, default=lambda d: int(d) if d == d.to_integral_value() else float(d)))


def open_store() -> Store:
    table = os.environ.get("TRIPS_TABLE")
    return DynamoStore(table) if table else LocalStore(Path(__file__).parent / ".trips")
