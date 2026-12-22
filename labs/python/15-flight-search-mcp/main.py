import json
import os
import sys
from datetime import date

import httpx
from mcp.client.stdio import StdioServerParameters, get_default_environment, stdio_client
from strands import Agent, tool
from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent
from strands.tools.mcp import MCPClient
from strands.vended_plugins.context_injector import ContextInjector

DEFAULT_PROMPT = (
    "I'm flying from Oslo to Vienna on Friday 8 January 2027, and back on Sunday 10 January. "
    "Find me a cheap flight and a well-rated hotel, and tell me what the trip will cost."
)

SYSTEM_PROMPT = """You help people plan trips: flights, hotels and the weather.
Every price you mention comes from a tool, with its currency and when it was fetched.
Never guess a price. If a tool has no price, say so.
You can't book anything. Give the user the links you got, so they can book it themselves."""


def today() -> str:
    """Today's date and day of the week, e.g. Friday 13 November 2026."""
    now = date.today()
    return f"{now:%A} {now.day} {now:%B %Y}"


@tool
def get_forecast(city: str, days: int = 3) -> str:
    """Get the daily weather forecast for a city, starting with today.

    Args:
        city: The name of the city, e.g. Lisbon.
        days: Number of days to forecast, from 1 to 16. Day 1 is today, day 2 is tomorrow.
    """
    places = httpx.get(
        "https://geocoding-api.open-meteo.com/v1/search", params={"name": city, "count": 1}
    ).json().get("results")
    if not places:
        return f"Could not find a city named {city}."
    place = places[0]
    forecast = httpx.get(
        "https://api.open-meteo.com/v1/forecast",
        params={
            "latitude": place["latitude"],
            "longitude": place["longitude"],
            "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",
            "forecast_days": days,
            "timezone": "auto",
        },
    ).json()
    return json.dumps({"city": place["name"], "country": place.get("country"), **forecast})


# Our own MCP server: the client starts travel_server.py as a process, and talks to it over stdio.
# The client hands the process only a few safe environment variables, like PATH and HOME.
# The SerpApi key isn't one of them, so we pass it on ourselves. It goes to the server, never to the model.
travel = MCPClient(
    lambda: stdio_client(
        StdioServerParameters(
            command=sys.executable,
            args=["travel_server.py"],
            env={**get_default_environment(), "SERPAPI_API_KEY": os.environ.get("SERPAPI_API_KEY", "")},
        )
    )
)


def show_call(event: BeforeToolCallEvent) -> None:
    print(f"\n[hook] {event.tool_use['name']} called with\n{json.dumps(event.tool_use['input'], indent=2, ensure_ascii=False)}")


def show_result(event: AfterToolCallEvent) -> None:
    """Our server already picks what the model sees. This hook only shows how much that is."""
    size = sum(len(block.get("text", "")) for block in event.result["content"])
    print(f"[hook] {event.tool_use['name']} finished with {event.result['status']}, {size} characters")


agent = Agent(
    system_prompt=SYSTEM_PROMPT,
    # MCP clients go in the tool list next to our own tools. Strands starts them, and lists their tools.
    tools=[get_forecast, travel],
    plugins=[ContextInjector(lambda context: f"<today>{today()}</today>", trigger="everyTurn")],
    hooks=[show_call, show_result],
)

print("Tools:", ", ".join(agent.tool_names))
agent(" ".join(sys.argv[1:]) or DEFAULT_PROMPT)
