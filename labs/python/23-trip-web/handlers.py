"""The two Lambda functions. The api answers the page, and the worker runs the agent, one turn per invoke."""

import base64
import json
import os

import boto3

import api
from store import open_store

store = open_store()
lambda_client = boto3.client("lambda")

if os.environ.get("VISITOR_SALT_SECRET_ARN"):
    # The salt for the visitor hashes is a secret too: with a known salt, an address could be found from its hash.
    os.environ["VISITOR_SALT"] = boto3.client("secretsmanager").get_secret_value(SecretId=os.environ["VISITOR_SALT_SECRET_ARN"])["SecretString"]


def send(trip_id: str, event: dict) -> None:
    lambda_client.invoke(
        FunctionName=os.environ["WORKER_FUNCTION"],
        InvocationType="Event",  # don't wait: a turn can take minutes, and the page asks for the trip until it's done
        Payload=json.dumps({"trip_id": trip_id, "event": event}).encode(),
    )


def api_handler(event, context):
    http = event["requestContext"]["http"]
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode()
    try:
        body = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        body = {}
    # CloudFront is in front, so the visitor's address comes in this header, as "ip:port".
    viewer = event.get("headers", {}).get("cloudfront-viewer-address", http.get("sourceIp", ""))
    ip = viewer.rsplit(":", 1)[0]
    status, payload = api.handle(store, send, http["method"], http["path"].removeprefix("/api"), body if isinstance(body, dict) else {}, ip)
    return {
        "statusCode": status,
        "headers": {"Content-Type": "application/json", "Cache-Control": "no-store"},
        "body": json.dumps(payload, ensure_ascii=False),
    }


_key_loaded = False


def worker_handler(event, context):
    global _key_loaded
    if not _key_loaded:
        # The keys stay in Secrets Manager. The worker reads them once per cold start, and only the worker can.
        secrets = boto3.client("secretsmanager")
        for arn, variable in (("SERPAPI_SECRET_ARN", "SERPAPI_API_KEY"), ("ANTHROPIC_SECRET_ARN", "ANTHROPIC_API_KEY")):
            if os.environ.get(arn):
                os.environ[variable] = secrets.get_secret_value(SecretId=os.environ[arn])["SecretString"]
        _key_loaded = True
    import planner  # after the keys are set, since the travel server and the Claude API client read them from the environment

    planner.run(store, event["trip_id"], event["event"])
