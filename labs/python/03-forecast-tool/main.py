import json
import sys

import httpx
from strands import Agent, tool

DEFAULT_PROMPT = "Should I pack an umbrella for my trip to Lisbon this weekend?"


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


prompt = " ".join(sys.argv[1:]) or DEFAULT_PROMPT

# Two tools: the agent picks the right one from its name, description and parameters.
agent = Agent(tools=[get_weather, get_forecast])

agent(prompt)
