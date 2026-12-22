import asyncio
import html
import json
import re
import subprocess
from datetime import date
from pathlib import Path

from strands import Agent
from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent
from strands.sandbox.docker import DockerSandbox

HERE = Path(__file__).parent
CONTAINER = "trip-document-sandbox"

SYSTEM_PROMPT = """You turn a trip plan into a travel document that a traveller can print and take with them.
You work in a sandbox with Python 3.13 and its standard library, and no internet.
Write a Python script, run it, and check its output. Fix it until it works."""

TASK = """The trip plan is in /work/trip-plan.json. Write /work/make_document.py, which reads it and writes
/work/travel-document.html: one printable page with the flights, the hotel, the way to and from the airport,
a schedule for each day with the places to eat, the total cost against the budget, and the sources.
Use only what's in the plan, and keep every booking link. Run the script, and check that the page has all of it."""


def show_call(event: BeforeToolCallEvent) -> None:
    command = event.tool_use["input"].get("command", "")
    print(f"[tool] {event.tool_use['name']}({json.dumps(command if isinstance(command, str) else event.tool_use['input'])[:160]})")


def show_result(event: AfterToolCallEvent) -> None:
    print(f"[tool] {event.tool_use['name']} finished with {event.result['status']}, {len(json.dumps(event.result['content']))} characters")


def start_container() -> None:
    # No network: the code the model writes can only see what we put in the container.
    subprocess.run(["docker", "rm", "-f", CONTAINER], capture_output=True)
    subprocess.run(
        ["docker", "run", "-d", "--name", CONTAINER, "--network", "none", "--memory", "512m", "-w", "/work",
         "python:3.13-slim", "sleep", "infinity"],
        check=True,
        capture_output=True,
    )
    subprocess.run(["docker", "exec", CONTAINER, "mkdir", "-p", "/work"], check=True)


def check(document: str, plan: dict) -> list[str]:
    """What must be on the page, straight from the plan. The model doesn't get to decide this."""
    text = html.unescape(document)
    must_have = re.findall(r"\b[A-Z0-9]{2}\d{3,4}\b", plan["flight"]["summary"])  # flight numbers, like DY1632
    must_have += [plan["hotel"]["name"], *plan["flight"]["booking_urls"], plan["hotel"]["url"]]
    # Each day, written the way people write dates, like 8 January.
    must_have += [f"{date.fromisoformat(day['date']).day} {date.fromisoformat(day['date']):%B}" for day in plan["days"]]
    return [item for item in must_have if item not in text]


async def main() -> None:
    start_container()
    try:
        sandbox = DockerSandbox(CONTAINER, working_dir="/work")
        plan_text = (HERE / "trip-plan.json").read_text()
        await sandbox.write_text("/work/trip-plan.json", plan_text)

        # The sandbox brings its own tools: a shell and a file editor, both inside the container.
        agent = Agent(system_prompt=SYSTEM_PROMPT, sandbox=sandbox, hooks=[show_call, show_result], callback_handler=None)
        print("Tools:", ", ".join(agent.tool_names))
        result = await agent.invoke_async(TASK)
        print(f"\n{result}")

        document = await sandbox.read_text("/work/travel-document.html")
        (HERE / "travel-document.html").write_text(document)
        (HERE / "make_document.py").write_text(await sandbox.read_text("/work/make_document.py"))

        missing = check(document, json.loads(plan_text))
        print(f"\nSaved travel-document.html ({len(document)} characters) and make_document.py.")
        print("Check against the plan:", "all there" if not missing else f"missing {missing}")
        usage = result.metrics.accumulated_usage
        print(f"Tokens: {usage['inputTokens']} in, {usage['outputTokens']} out, {result.metrics.cycle_count} cycles")
    finally:
        subprocess.run(["docker", "rm", "-f", CONTAINER], capture_output=True)


asyncio.run(main())
