import json
import sys
from pathlib import Path

from strands import Agent
from strands.hooks import AfterInvocationEvent, BeforeToolCallEvent
from strands.session import SnapshotSessionManager
from strands.storage import LocalFileStorage
from strands.vended_plugins.context_injector import ContextInjector

from trip import (
    check_forecast,
    choose_flight,
    choose_hotel,
    plan_days,
    remember_searches,
    start_trip,
    typical_weather,
)
from trip_tools import today, transit_route, travel, wikivoyage

SYSTEM_PROMPT = """You plan one trip with the user, over many conversations. The trip file is the plan, so keep it up to date.
Use the trip tools to change it: start_trip, choose_flight, choose_hotel, typical_weather, check_forecast and plan_days.
Only choose flights and hotels you found with search_flights and search_hotels. Choosing puts them in the trip. You can't book anything.
Plan the days for the weather you have, and give each outdoor day an indoor alternative.
When a forecast comes in, plan the days again for it.
Every price, time and place comes from a tool. Never guess one. If a tool has no answer, say so."""

HERE = Path(__file__).parent


def show_call(event: BeforeToolCallEvent) -> None:
    print(f"[tool] {event.tool_use['name']}({json.dumps(event.tool_use['input'], ensure_ascii=False)[:120]})")


def the_trip(context) -> str:
    """Today's date and the trip file, at the start of every model call, so the model always works on the latest."""
    trip = context.agent.state.get("trip")
    return f"<today>{today()}</today>\n<trip>{json.dumps(trip, ensure_ascii=False) if trip else 'No trip yet.'}</trip>"


def write_trip_file(event: AfterInvocationEvent) -> None:
    """After every turn, the trip goes to trip.json too, for anything else that wants to read it."""
    trip = event.agent.state.get("trip")
    if trip:
        (HERE / "trip.json").write_text(json.dumps(trip, indent=2, ensure_ascii=False))


args = [arg for arg in sys.argv[1:] if not arg.startswith("--trip=")]
trip_id = next((arg.split("=", 1)[1] for arg in sys.argv[1:] if arg.startswith("--trip=")), "vienna")

agent = Agent(
    system_prompt=SYSTEM_PROMPT,
    tools=[
        travel("search_flights", "search_hotels", "hotel_prices"),
        start_trip,
        choose_flight,
        choose_hotel,
        typical_weather,
        check_forecast,
        plan_days,
        wikivoyage,
        transit_route,
    ],
    # The session keeps the conversation and the agent's state, trip and all, in .strands/ between runs.
    session_manager=SnapshotSessionManager(trip_id, storage=LocalFileStorage(str(HERE / ".strands"))),
    plugins=[ContextInjector(the_trip, trigger="everyTurn")],
    hooks=[show_call, remember_searches, write_trip_file],
)

print(f"Trip {trip_id}: {len(agent.messages)} messages so far.")
agent(" ".join(args) or "What's in the trip so far?")
