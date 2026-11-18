import json
import sys

import httpx
from strands import Agent, tool

DEFAULT_PROMPT = "What is the weather in Lisbon right now?"


def fetch_json(url: str, params: dict) -> dict:
    return httpx.get(url, params=params).raise_for_status().json()


@tool
def get_weather(city: str) -> str:
    """Get the current weather for a city.

    Args:
        city: The name of the city, e.g. Lisbon.
    """
    # Open-Meteo is free and needs no API key. First look up the city's coordinates...
    places = fetch_json(
        "https://geocoding-api.open-meteo.com/v1/search", {"name": city, "count": 1}
    ).get("results")
    if not places:
        return f"Could not find a city named {city}."
    place = places[0]

    # ...then fetch the current weather for those coordinates.
    weather = fetch_json(
        "https://api.open-meteo.com/v1/forecast",
        {
            "latitude": place["latitude"],
            "longitude": place["longitude"],
            "current": "temperature_2m,precipitation,weather_code,wind_speed_10m",
            "timezone": "auto",
        },
    )
    return json.dumps(
        {"city": place["name"], "country": place.get("country"), **weather}
    )


prompt = " ".join(sys.argv[1:]) or DEFAULT_PROMPT

# The agent decides on its own when to call the tool.
agent = Agent(tools=[get_weather])

agent(prompt)
