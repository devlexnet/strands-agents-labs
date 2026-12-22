"""The Lambda that plans a trip. The api function starts it, and never waits for it."""

import json
import os
import shutil
import subprocess
import sys
import time
from decimal import Decimal
from pathlib import Path

import boto3

# Only /tmp can be written to in Lambda.
os.environ.setdefault("PRICES_CACHE", "/tmp/prices.json")

from strands.telemetry import StrandsTelemetry  # noqa: E402

from costs import load_prices  # noqa: E402
from trace_tree import TraceTree  # noqa: E402

TABLE = os.environ["TRIPS_TABLE"]
BUCKET = os.environ["TRIPS_BUCKET"]

s3 = boto3.client("s3")
trips = boto3.resource("dynamodb").Table(TABLE)

# The SerpApi key is in Secrets Manager, and the function's settings only say where. We read it once per container,
# before the team starts the travel server, which gets it from our environment like on our machine.
os.environ["SERPAPI_API_KEY"] = boto3.client("secretsmanager").get_secret_value(SecretId=os.environ["SERPAPI_SECRET_ARN"])["SecretString"]

# Set up once per Lambda container, before any agent exists. The same tracing as on our machine.
tree = TraceTree(load_prices())
telemetry = StrandsTelemetry()
telemetry.tracer_provider.add_span_processor(tree)
if os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
    telemetry.setup_otlp_exporter()

from team import build_team  # noqa: E402


def handler(event: dict, context: object) -> None:
    trip_id = event["trip_id"]
    trip = trips.get_item(Key={"trip_id": trip_id})["Item"]
    # A warm container keeps the spans of the last trip. Start from nothing.
    tree.spans.clear()
    work = Path(f"/tmp/{trip_id}")
    team = build_team()

    try:
        result = team(trip["request"])
        plan = result.results["planner"].result.structured_output.model_dump()

        # A script the sandbox agent wrote in an earlier run of lab 21, for the team's plan. Here it's just code we run, no agent and no sandbox.
        work.mkdir(exist_ok=True)
        (work / "trip-plan.json").write_text(json.dumps(plan))
        script = Path(__file__).parent / "make_document.py"
        subprocess.run(
            [sys.executable, str(script)],
            env={**os.environ, "WORK_DIR": str(work)},
            check=True,
            timeout=60,
        )

        s3.put_object(
            Bucket=BUCKET,
            Key=f"trips/{trip_id}/trip-plan.json",
            Body=json.dumps(plan, indent=2),
            ContentType="application/json",
        )
        s3.put_object(
            Bucket=BUCKET,
            Key=f"trips/{trip_id}/travel-document.html",
            Body=(work / "travel-document.html").read_bytes(),
            ContentType="text/html; charset=utf-8",
        )

        totals = tree.totals()
        trips.update_item(
            Key={"trip_id": trip_id},
            UpdateExpression="SET #s = :s, document_key = :d, cost_usd = :c, usage_by_model = :u, within_budget = :w, finished_at = :f",
            ExpressionAttributeNames={"#s": "status"},
            ExpressionAttributeValues={
                ":s": "done",
                ":d": f"trips/{trip_id}/travel-document.html",
                # DynamoDB wants Decimal, not float.
                ":c": Decimal(
                    str(round(sum(row["cost"] for row in totals.values()), 4))
                ),
                ":u": json.loads(
                    json.dumps(totals),
                    parse_float=lambda x: Decimal(str(round(float(x), 4))),
                ),
                ":w": bool(plan["within_budget"]),
                ":f": int(time.time()),
            },
        )
    except Exception as error:
        trips.update_item(
            Key={"trip_id": trip_id},
            UpdateExpression="SET #s = :s, #e = :e",
            ExpressionAttributeNames={"#s": "status", "#e": "error"},
            ExpressionAttributeValues={":s": "failed", ":e": str(error)[:500]},
        )
        raise
    finally:
        # A warm container lives on after the trip. Stop the MCP clients, the hotel server
        # with them, and empty /tmp, or each trip leaves something behind.
        for node in team.nodes.values():
            node.executor.cleanup()
        shutil.rmtree(work, ignore_errors=True)
        # Lambda freezes the process when the handler returns. Send the spans before that.
        telemetry.tracer_provider.force_flush()
