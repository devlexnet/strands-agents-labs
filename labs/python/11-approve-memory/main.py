import json
import sys
from datetime import date
from pathlib import Path

import httpx
from strands import Agent, tool
from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent
from strands.interrupt import Interrupt
from strands.memory import MemoryManager
from strands.session import FileSessionManager
from strands.storage import LocalFileStorage
from strands.vended_memory_stores import FileMemoryStore
from strands.vended_plugins.context_injector import ContextInjector

DEFAULT_SESSION_ID = "lisbon"
DEFAULT_PROMPT = "Which day of my trip is best for being outside?"
SESSIONS_DIR = Path(__file__).parent / "sessions"

SYSTEM_PROMPT = """You help people plan their trips around the weather.
Search your memory for the user's preferences before you give advice.
When the user tells you something about themselves, like what they enjoy doing
on a trip, save it to memory under the heading "# User preferences" before you answer."""


def today() -> str:
    """Today's date and day of the week, e.g. Friday 13 November 2026."""
    now = date.today()
    return f"{now:%A} {now.day} {now:%B %Y}"


def fetch_json(url: str, params: dict) -> dict:
    return httpx.get(url, params=params).raise_for_status().json()


def find_city(city: str) -> dict | None:
    """Look up a city's coordinates with Open-Meteo's geocoding API."""
    places = fetch_json(
        "https://geocoding-api.open-meteo.com/v1/search", {"name": city, "count": 1}
    ).get("results")
    return places[0] if places else None


@tool
def get_weather(city: str) -> str:
    """Get the current weather for a city, as it is right now.

    Args:
        city: The name of the city, e.g. Lisbon.
    """
    place = find_city(city)
    if not place:
        return f"Could not find a city named {city}."
    weather = fetch_json(
        "https://api.open-meteo.com/v1/forecast",
        {
            "latitude": place["latitude"],
            "longitude": place["longitude"],
            "current": "temperature_2m,precipitation,weather_code,wind_speed_10m",
            "timezone": "auto",
        },
    )
    return json.dumps({"city": place["name"], "country": place.get("country"), **weather})


@tool
def get_forecast(city: str, days: int = 3) -> str:
    """Get the daily weather forecast for a city, starting with today.

    Use this for questions about tomorrow or the coming days.

    Args:
        city: The name of the city, e.g. Lisbon.
        days: Number of days to forecast, from 1 to 16. Day 1 is today, day 2 is tomorrow.
    """
    place = find_city(city)
    if not place:
        return f"Could not find a city named {city}."
    forecast = fetch_json(
        "https://api.open-meteo.com/v1/forecast",
        {
            "latitude": place["latitude"],
            "longitude": place["longitude"],
            "daily": "weather_code,temperature_2m_max,temperature_2m_min,"
            "precipitation_sum,precipitation_probability_max",
            "forecast_days": days,
            "timezone": "auto",
        },
    )
    return json.dumps({"city": place["name"], "country": place.get("country"), **forecast})


def log_tool_call(event: BeforeToolCallEvent) -> None:
    """Print each tool call and its input, before the tool runs."""
    tool_use = event.tool_use
    print(f"\n[hook] {tool_use['name']} called with {json.dumps(tool_use['input'])}")


def log_tool_result(event: AfterToolCallEvent) -> None:
    """Print how each tool call went, and how much it gave back to the model."""
    size = len(json.dumps(event.result["content"]))
    print(f"[hook] {event.tool_use['name']} finished with {event.result['status']}, {size} characters")


def approve_memory(event: BeforeToolCallEvent) -> None:
    """Pause the agent before it saves anything to memory, and ask us first."""
    if event.tool_use["name"] != "add_memory":
        return
    # The first time, this stops the agent. When we resume it, it returns our answer.
    answer = event.interrupt("approve_memory", reason=event.tool_use["input"]["entries"])
    if answer != "yes":
        event.cancel_tool = (
            "Not saved. The user said no to saving this to memory, "
            "so don't tell them it was saved or that you'll remember it next time."
        )


def ask_user(interrupt: Interrupt) -> dict:
    """Show what the agent wants to save, and send our answer back to it."""
    print("\n\nThe agent wants to save this to memory:")
    for entry in interrupt.reason:
        for line in entry.splitlines():
            print(f"  {line}")
    answer = input("Save it? (yes/no) ").strip().lower()
    return {"interruptResponse": {"interruptId": interrupt.id, "response": answer}}


# The first argument picks the session, the rest is the prompt.
session_id = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SESSION_ID
prompt = " ".join(sys.argv[2:]) or DEFAULT_PROMPT

# The session manager saves the conversation to disk after each run, and loads it again on the next.
session_manager = FileSessionManager(session_id=session_id, storage_dir=str(SESSIONS_DIR))

# The memory store is shared by all sessions, and saves what the agent learns about us in memory/.
memory_store = FileMemoryStore(name="travel", storage=LocalFileStorage(str(Path(__file__).parent)))
memory_manager = MemoryManager(stores=[memory_store], add_tool_config=True, injection=False)

# The context injector adds today's date to what the model sees, on every call to the model.
today_injector = ContextInjector(lambda context: f"<today>{today()}</today>", trigger="everyTurn")

agent = Agent(
    system_prompt=SYSTEM_PROMPT,
    tools=[get_weather, get_forecast],
    session_manager=session_manager,
    memory_manager=memory_manager,
    plugins=[today_injector],
    # The hooks run on events in the agent loop. The event type comes from the type hint.
    hooks=[approve_memory, log_tool_call, log_tool_result],
)

result = agent(prompt)

# An interrupt stops the agent and hands the question to us. We answer, and the agent picks up where it left off.
while result.stop_reason == "interrupt":
    result = agent([ask_user(interrupt) for interrupt in result.interrupts])
