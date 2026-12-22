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

SYSTEM_PROMPT = """You turn a trip file into a travel document that a traveller can print and take with them.
You work in a sandbox with Python 3.13 and its standard library, and no internet.
Write a Python script, run it, and check its output. Fix it until it works."""

TASK = """The trip file is in /work/trip.json. Write /work/make_document.py, which reads it and writes
/work/travel-document.html: one printable page with the flights, the hotel and its booking sites, the way to and from
the airport, a plan for each day with what to do if the weather is bad, the weather and where it came from, the budget,
and when the prices were found. Use only what's in the trip file, and keep every link.
Run the script, and check that the page has all of it."""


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


def pick(item: dict, *keys: str):
    """The trip file from lab 20 in Python says google_flights_url, the one from TypeScript googleFlightsUrl."""
    return next(item[key] for key in keys if key in item)


def check(document: str, trip: dict) -> list[str]:
    """What must be on the page, straight from the trip file. The model doesn't get to decide this."""
    text = html.unescape(document)
    flights = [trip["flights"]["outbound"], trip["flights"]["return"]]
    missing = []
    # Flight numbers, like "Norwegian DY 1632" in the trip file. DY 1632 and DY1632 both count.
    for name in (name for flight in flights for name in flight["flights"]):
        airline, number = name.split()[-2:]
        if not re.search(rf"{airline}\s?{number}", text):
            missing.append(f"{airline} {number}")
    must_have = [pick(flight, "google_flights_url", "googleFlightsUrl") for flight in flights]
    must_have += [trip["hotel"]["name"], trip["hotel"]["website"]]
    # Each day, written the way people write dates, like 8 January or 8 Jan.
    must_have += [f"{date.fromisoformat(day['date']).day} {date.fromisoformat(day['date']):%b}" for day in trip["days"]]
    return missing + [item for item in must_have if item not in text]


async def main() -> None:
    start_container()
    try:
        sandbox = DockerSandbox(CONTAINER, working_dir="/work")
        trip_text = (HERE / "trip.json").read_text()
        await sandbox.write_text("/work/trip.json", trip_text)

        # The sandbox brings its own tools: a shell and a file editor, both inside the container.
        agent = Agent(system_prompt=SYSTEM_PROMPT, sandbox=sandbox, hooks=[show_call, show_result], callback_handler=None)
        print("Tools:", ", ".join(agent.tool_names))
        result = await agent.invoke_async(TASK)
        print(f"\n{result}")

        document = await sandbox.read_text("/work/travel-document.html")
        (HERE / "travel-document.html").write_text(document)
        (HERE / "make_document.py").write_text(await sandbox.read_text("/work/make_document.py"))

        missing = check(document, json.loads(trip_text))
        print(f"\nSaved travel-document.html ({len(document)} characters) and make_document.py.")
        print("Check against the trip file:", "all there" if not missing else f"missing {missing}")
        usage = result.metrics.accumulated_usage
        print(f"Tokens: {usage['inputTokens']} in, {usage['outputTokens']} out, {result.metrics.cycle_count} cycles")
    finally:
        subprocess.run(["docker", "rm", "-f", CONTAINER], capture_output=True)


asyncio.run(main())
