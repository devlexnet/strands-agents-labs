"""Send the same turns to both hosts, and print what each one took and what the host part of it costs.

python measure.py --function=<LambdaFunctionName> --runtime=<AgentRuntimeArn> --runs=3 [--stop]

With --stop, each AgentCore session is stopped after its last turn. Without it, AgentCore keeps the session's
microVM until it has been idle for 15 minutes, and bills its CPU and memory for that time too.

Each run starts a new trip: turn 1 in a new session, then turn 2 in the same one. That costs model tokens on every
turn, on both hosts. The model's cost is the same on both, so it isn't in the sums here. Only the host's is.
"""

import base64
import json
import re
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone

import boto3
from botocore.config import Config

from prices import load_prices

TURNS = [
    "Plan a trip from Oslo (OSL) to Vienna (VIE), 8 to 11 January 2027, for two, budget 12000 NOK. Start the trip and find the typical weather.",
    "Plan the days.",
]

args = dict(arg.lstrip("-").split("=", 1) for arg in sys.argv[1:] if "=" in arg)
function = args["function"]
runtime_arn = args["runtime"]
runs = int(args.get("runs", 3))
stop = "--stop" in sys.argv
region = args.get("region", runtime_arn.split(":")[3])

# A turn can take more than a minute. boto3 gives up after 60 seconds and sends the call again by default,
# which would run the turn twice in the same session. So: wait up to 15 minutes, and never retry.
once = Config(read_timeout=900, connect_timeout=10, retries={"total_max_attempts": 1})
lambda_client = boto3.client("lambda", region_name=region, config=once)
agentcore = boto3.client("bedrock-agentcore", region_name=region, config=once)
cloudwatch = boto3.client("cloudwatch", region_name=region)
prices = load_prices(region)
memory_mb = lambda_client.get_function_configuration(FunctionName=function)["MemorySize"]


def new_session() -> str:
    # AgentCore wants at least 33 characters. The same id works for the S3 session on both hosts.
    return f"trip-{uuid.uuid4().hex}"


def on_lambda(session_id: str, prompt: str) -> dict:
    started = time.perf_counter()
    response = lambda_client.invoke(
        FunctionName=function,
        Payload=json.dumps({"session_id": session_id, "prompt": prompt}),
        # The last 4 KB of the log, with the REPORT line: what Lambda measured and billed.
        LogType="Tail",
    )
    seconds = time.perf_counter() - started
    answer = json.loads(response["Payload"].read())
    if response.get("FunctionError"):
        raise RuntimeError(f"Lambda failed: {answer}")
    log = base64.b64decode(response["LogResult"]).decode()
    report = {key: float(value) for key, value in re.findall(r"(Duration|Billed Duration|Init Duration|Max Memory Used): ([\d.]+)", log.split("REPORT", 1)[-1])}
    billed_ms = report.get("Billed Duration", 0)
    cost = billed_ms / 1000 * memory_mb / 1024 * prices["lambda_gb_second"] + prices["lambda_request"]
    return {"client_s": seconds, "billed_ms": billed_ms, "init_ms": report.get("Init Duration"), "max_mb": report.get("Max Memory Used"), "host_usd": cost, "tokens": answer["usage"].get("totalTokens")}


def on_agentcore(session_id: str, prompt: str) -> dict:
    started = time.perf_counter()
    response = agentcore.invoke_agent_runtime(
        agentRuntimeArn=runtime_arn,
        runtimeSessionId=session_id,
        payload=json.dumps({"prompt": prompt}).encode(),
        contentType="application/json",
        accept="application/json",
    )
    answer = json.loads(response["response"].read())
    seconds = time.perf_counter() - started
    return {"client_s": seconds, "tokens": answer["usage"].get("totalTokens")}


def agentcore_metrics(since: datetime) -> list[str]:
    """The vCPU-hours and GB-hours AgentCore says the runtime used, the units it bills in. They can be up to an hour late."""
    lines = []
    for metric, price in (("CPUUsed-vCPUHours", prices["agentcore_vcpu_hour"]), ("MemoryUsed-GBHours", prices["agentcore_gb_hour"])):
        points = cloudwatch.get_metric_statistics(
            Namespace="AWS/Bedrock-AgentCore",
            MetricName=metric,
            Dimensions=[{"Name": "Service", "Value": "AgentCore.Runtime"}, {"Name": "Resource", "Value": runtime_arn}],
            StartTime=since,
            EndTime=datetime.now(timezone.utc) + timedelta(minutes=5),
            Period=60,
            Statistics=["Sum"],
        )["Datapoints"]
        if points:
            total = sum(point["Sum"] for point in points)
            lines.append(f"  {metric}: {total:g}  -> ${total * price:.6f}")
        else:
            lines.append(f"  {metric}: none yet. It can take up to an hour: run with --runs=0 later to look again.")
    return lines


started_at = datetime.now(timezone.utc)
print(f"Prices for {region}: Lambda ${prices['lambda_gb_second']} per GB-second and ${prices['lambda_request']} per request,")
print(f"AgentCore ${prices['agentcore_vcpu_hour']} per vCPU-hour and ${prices['agentcore_gb_hour']} per GB-hour.\n")

for run in range(1, runs + 1):
    for host, call in (("lambda", on_lambda), ("agentcore", on_agentcore)):
        session_id = new_session()
        for turn, prompt in enumerate(TURNS, 1):
            row = call(session_id, prompt)
            print(f"run {run} {host:9} turn {turn}: " + ", ".join(f"{key} {value:.6f}" if key == "host_usd" else f"{key} {value:.2f}" if key == "client_s" else f"{key} {value}" for key, value in row.items() if value is not None))
        if stop and host == "agentcore":
            # The trip is done: give the microVM back now, instead of when the idle timeout ends it.
            agentcore.stop_runtime_session(agentRuntimeArn=runtime_arn, runtimeSessionId=session_id)

print(f"\nLambda, {memory_mb} MB: host cost is billed ms x {memory_mb / 1024:g} GB x the GB-second price, plus the request price.")
print("AgentCore bills the CPU and memory the sessions use, per second. All runs together, from CloudWatch:")
print("\n".join(agentcore_metrics(started_at - timedelta(hours=1))))
