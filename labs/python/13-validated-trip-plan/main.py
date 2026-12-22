import json
import sys
from datetime import date, timedelta
from pathlib import Path

import httpx
from pydantic import BaseModel, Field, model_validator
from strands import Agent, tool
from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent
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
    print(f"\n[hook] {tool_use['name']} called with\n{json.dumps(tool_use['input'], indent=2, ensure_ascii=False)}")


def log_tool_result(event: AfterToolCallEvent) -> None:
    """Print how each tool call went, and how much it gave back to the model."""
    size = len(json.dumps(event.result["content"]))
    print(f"[hook] {event.tool_use['name']} finished with {event.result['status']}, {size} characters")
    # When the trip plan fails our checks, show what the model is told to fix.
    if event.tool_use["name"] == "TripPlan" and event.result["status"] == "error":
        print(event.result["content"][0]["text"])


def last_forecast_day() -> date:
    """The last day get_forecast can give us: 16 days, starting with today."""
    return date.today() + timedelta(days=15)



class Forecast(BaseModel):
    """The weather for one day, taken from the get_forecast result."""

    condition: str = Field(description="The weather in a few words, e.g. Light showers.")
    max_temp_c: float = Field(description="The highest temperature of the day, in °C.")
    min_temp_c: float = Field(description="The lowest temperature of the day, in °C.")
    rain_chance_percent: int | None = Field(default=None, description="The chance of rain, from 0 to 100.")


class TripDay(BaseModel):
    """One day of the trip."""

    day: date = Field(description="The date, e.g. 2026-12-25.")
    weekday: str = Field(description="The day of the week, e.g. Friday.")
    forecast: Forecast | None = Field(
        description="The forecast for this day, or null when get_forecast has no forecast for it."
    )
    advice: str = Field(description="What to do that day, given the weather and the user's preferences.")

    @model_validator(mode="after")
    def check_day(self) -> "TripDay":
        """Errors go back to the model, so they say what's wrong and what to do instead."""
        problems = []
        actual = self.day.strftime("%A")
        if self.weekday != actual:
            problems.append(f"{self.day} is a {actual}, not a {self.weekday}.")
        last = last_forecast_day()
        if self.forecast is not None and self.day > last:
            problems.append(
                f"There is no forecast for {self.day}. The forecast ends on {last}. "
                "Set forecast to null for this day, and tell the user it's too far ahead to know."
            )
        if problems:
            raise ValueError(" ".join(problems))
        return self


class TripPlan(BaseModel):
    """A day-by-day plan for a trip, based on the weather forecast."""

    city: str
    days: list[TripDay] = Field(description="Every day of the trip, in order.")
    best_day: date | None = Field(
        description="The best day of the trip for being outside, or null if no day has a forecast."
    )
    summary: str = Field(description="A short summary of the plan, for the user.")

    @model_validator(mode="after")
    def best_day_has_forecast(self) -> "TripPlan":
        known = [d.day for d in self.days if d.forecast is not None]
        if self.best_day is not None and self.best_day not in known:
            raise ValueError(
                f"best_day {self.best_day} has no forecast. Pick one of {known}, or set it to null."
            )
        return self


def print_plan(plan: TripPlan) -> None:
    """Our code writes the table now, from the fields the model filled in."""
    print(f"\n\nTrip plan for {plan.city}\n")
    for trip_day in plan.days:
        f = trip_day.forecast
        if f is None:
            weather = "no forecast yet"
        else:
            rain = f"{f.rain_chance_percent}% rain" if f.rain_chance_percent is not None else "rain unknown"
            weather = f"{f.condition}, {f.max_temp_c}/{f.min_temp_c}°C, {rain}"
        print(f"  {trip_day.weekday:<9} {trip_day.day}  {weather}")
        print(f"  {'':<9} {trip_day.advice}")
    print(f"\n  Best day: {plan.best_day or 'too early to tell'}")
    print(f"  {plan.summary}")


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
    hooks=[log_tool_call, log_tool_result],
    # The model ends every run by filling in a TripPlan, and Strands checks it against the model.
    structured_output_model=TripPlan,
)

# A failed check goes back to the model as a tool error, and it tries again. Three tries, then we stop.
result = agent(prompt, limits={"structured_output_attempts": 3})
if result.structured_output is None:
    print(f"\n\nNo valid trip plan. The agent stopped with {result.stop_reason}.")
else:
    print_plan(result.structured_output)
