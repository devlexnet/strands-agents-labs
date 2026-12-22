"""Two Lambda functions: one takes trip requests, the other plans them.

POST /trips  {"request": "Plan a weekend in Vienna ..."}  ->  202 {"trip_id": "..."}
GET  /trips/<trip_id>                                     ->  the status, the cost, and a link to the document

Planning takes a minute or more, so the first function only writes the request to DynamoDB and starts
the second one, which runs the team, writes the plan and the document to S3, and the cost to DynamoDB.
"""

import json
import os
import time
import uuid
from decimal import Decimal

import boto3

TABLE = os.environ["TRIPS_TABLE"]
BUCKET = os.environ["TRIPS_BUCKET"]
WORKER = os.environ["WORKER_FUNCTION"]
DAYS_TO_KEEP = 30

s3 = boto3.client("s3")
lambda_client = boto3.client("lambda")
trips = boto3.resource("dynamodb").Table(TABLE)


def answer(status: int, body: dict) -> dict:
    # DynamoDB gives numbers back as Decimal, which json can't write.
    as_json = json.dumps(body, default=lambda value: float(value) if isinstance(value, Decimal) else str(value))
    return {"statusCode": status, "headers": {"content-type": "application/json"}, "body": as_json}


def handler(event: dict, context: object) -> dict:
    """The Lambda behind the function URL."""
    method = event["requestContext"]["http"]["method"]
    path = event["rawPath"].rstrip("/")

    if method == "POST" and path == "/trips":
        request = json.loads(event.get("body") or "{}").get("request", "").strip()
        if not request or len(request) > 1000:
            return answer(
                400, {"error": 'Send {"request": "..."}, up to 1000 characters.'}
            )
        trip_id = uuid.uuid4().hex
        now = int(time.time())
        trips.put_item(
            Item={
                "trip_id": trip_id,
                "status": "planning",
                "request": request,
                "created_at": now,
                "expires_at": now + DAYS_TO_KEEP * 86400,
            }
        )
        # Event means: start the worker and don't wait for it.
        lambda_client.invoke(
            FunctionName=WORKER,
            InvocationType="Event",
            Payload=json.dumps({"trip_id": trip_id}),
        )
        return answer(202, {"trip_id": trip_id, "status": "planning"})

    if method == "GET" and path.startswith("/trips/"):
        trip = trips.get_item(Key={"trip_id": path.removeprefix("/trips/")}).get("Item")
        if not trip:
            return answer(404, {"error": "No such trip."})
        if trip["status"] == "done":
            # The bucket is private. A link that works for an hour is all anyone gets.
            trip["document_url"] = s3.generate_presigned_url(
                "get_object",
                Params={"Bucket": BUCKET, "Key": trip["document_key"]},
                ExpiresIn=3600,
            )
        return answer(200, trip)

    return answer(404, {"error": "POST /trips or GET /trips/<trip_id>"})
