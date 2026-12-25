"""One trip agent, two hosts. Lambda and AgentCore both call run_turn, with the same code and the same sessions.

The session (the conversation and the trip) goes to S3 when TRIPS_BUCKET is set, and to .strands/ when it isn't.
So a turn can land on any copy of the agent, on either host, and pick up where the last one stopped.
"""

import json
import os
from pathlib import Path

from strands import Agent
from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent
from strands.session import SnapshotSessionManager
from strands.storage import LocalFileStorage, S3Storage
from strands.vended_plugins.context_injector import ContextInjector

from trip import check_forecast, plan_days, start_trip, typical_weather
from trip_tools import today, transit_route, wikivoyage

SYSTEM_PROMPT = """You plan one trip with the user, over many conversations. The trip file is the plan, so keep it up to date.
Use the trip tools to change it: start_trip, typical_weather, check_forecast and plan_days.
This planner doesn't search flights or hotels. Plan the days from the arrival day to the day home.
Plan the days for the weather you have, and give each outdoor day an indoor alternative.
When a forecast comes in, plan the days again for it.
Every price, time and place comes from a tool. Never guess one. If a tool has no answer, say so."""

HERE = Path(__file__).parent

# How many tool calls may fail in one turn before the agent has to stop and answer.
MAX_FAILED_TOOL_CALLS = 5


def storage():
    bucket = os.environ.get("TRIPS_BUCKET")
    if bucket:
        return S3Storage(bucket, prefix="sessions/")
    return LocalFileStorage(str(HERE / ".strands"))


def the_trip(context) -> str:
    """Today's date and the trip file, at the start of every turn, so the model always works on the latest."""
    trip = context.agent.state.get("trip")
    return f"<today>{today()}</today>\n<trip>{json.dumps(trip, ensure_ascii=False) if trip else 'No trip yet.'}</trip>"


def limit_failed_tools(agent: Agent) -> None:
    """Stop a turn that keeps calling tools that fail.

    Without this, a forecast for a date in the past failed 19 times and a transit route 24 times in one turn,
    and the model kept trying. Each try sends the whole conversation to the model again.
    """
    failed = 0

    def count(event: AfterToolCallEvent) -> None:
        nonlocal failed
        if event.result["status"] == "error":
            failed += 1

    def stop(event: BeforeToolCallEvent) -> None:
        if failed >= MAX_FAILED_TOOL_CALLS:
            event.cancel_tool = (
                f"Not run: {failed} tool calls have failed in this turn. "
                "Stop calling tools now, and tell the user what failed and what they can do about it."
            )

    agent.add_hook(count)
    agent.add_hook(stop)


def build_agent(session_id: str) -> Agent:
    agent = Agent(
        model=os.environ.get("MODEL_ID") or None,
        system_prompt=SYSTEM_PROMPT,
        tools=[start_trip, typical_weather, check_forecast, plan_days, wikivoyage, transit_route],
        session_manager=SnapshotSessionManager(session_id, storage=storage()),
        plugins=[ContextInjector(the_trip, trigger="everyTurn")],
        # A host has no terminal to print to. The reply goes back in the answer.
        callback_handler=None,
    )
    limit_failed_tools(agent)
    return agent


def run_turn(session_id: str, prompt: str) -> dict:
    """One turn: load the session, answer, save it. What comes back is the same on both hosts."""
    agent = build_agent(session_id)
    result = agent(prompt)
    return {
        "session_id": session_id,
        "reply": str(result),
        "usage": result.metrics.accumulated_usage,
        "messages": len(agent.messages),
        "trip": agent.state.get("trip"),
    }
