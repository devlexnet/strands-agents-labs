import json
import sys
from datetime import date, datetime, timezone

import httpx
from mcp.client.stdio import StdioServerParameters, stdio_client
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
You can't book anything. Give the user the booking link, so they can book it themselves."""

# How many flights we pass on to the model. The rest is cut away by a hook, see keep_it_short.
MAX_FLIGHTS = 5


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


# Someone else's MCP server: Kiwi.com runs it, and we only need the URL. No key, no sign-up.
# Kiwi's server also has a feedback-to-devs tool, which sends a message to Kiwi. We only let the agent search.
kiwi = MCPClient(url="https://mcp.kiwi.com", tool_filters={"allowed": ["search-flight"]})

# Our own MCP server: the client starts hotels_server.py as a process, and talks to it over stdio.
hotels = MCPClient(
    lambda: stdio_client(StdioServerParameters(command=sys.executable, args=["hotels_server.py"]))
)


def show_call(event: BeforeToolCallEvent) -> None:
    print(f"\n[hook] {event.tool_use['name']} called with\n{json.dumps(event.tool_use['input'], indent=2, ensure_ascii=False)}")


def size_of(result: dict) -> int:
    return sum(len(block.get("text", "")) for block in result["content"])


def keep_it_short(event: AfterToolCallEvent) -> None:
    """Kiwi's server decides how much it sends back, but we decide how much of it the model sees."""
    before = size_of(event.result)
    if event.tool_use["name"] == "search-flight" and event.result["status"] == "success":
        found = json.loads(event.result["content"][0]["text"])
        flights = sorted(found.get("itineraries", []), key=lambda flight: flight["price"])[:MAX_FLIGHTS]
        short = {
            "query": found.get("query"),
            # Keep Kiwi's own error, so the model knows the search failed and didn't just find nothing.
            **({"error": found["error"]} if found.get("error") else {}),
            "fetched_at": datetime.now(timezone.utc).isoformat(timespec="minutes"),
            "flights": [
                {
                    "price": flight["priceFormatted"],
                    "booking_url": flight["bookingUrl"],
                    "baggage": flight["baggage"],
                    **{
                        leg: {
                            "departure": flight[leg]["departureTime"],
                            "arrival": flight[leg]["arrivalTime"],
                            "stops": flight[leg]["stops"],
                            "route": " → ".join(flight[leg]["route"]),
                            "flights": [f"{s['carrierName']} {s['flightNumber']}" for s in flight[leg]["segments"]],
                        }
                        for leg in ("outbound", "inbound")
                        if flight.get(leg)
                    },
                }
                for flight in flights
            ],
        }
        event.result = {**event.result, "content": [{"text": json.dumps(short, ensure_ascii=False)}]}
    print(f"[hook] {event.tool_use['name']} finished with {event.result['status']}, {before} characters", end="")
    print(f", cut to {size_of(event.result)}" if size_of(event.result) != before else "")


agent = Agent(
    system_prompt=SYSTEM_PROMPT,
    # MCP clients go in the tool list next to our own tools. Strands starts them, and lists their tools.
    tools=[get_forecast, kiwi, hotels],
    plugins=[ContextInjector(lambda context: f"<today>{today()}</today>", trigger="everyTurn")],
    hooks=[show_call, keep_it_short],
)

print("Tools:", ", ".join(agent.tool_names))
agent(" ".join(sys.argv[1:]) or DEFAULT_PROMPT)
