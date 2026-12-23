"""Our own MCP server for flight and hotel prices. Any MCP client can use it, not just our agent.

The prices come from Google Flights and Google Hotels, through SerpApi. SerpApi needs a key, and the
key stays in this process: the model only ever sees what our tools choose to send back.
"""

import hashlib
import json
import logging
import os
import re
from pathlib import Path
from datetime import datetime, timezone

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

# httpx logs every request at INFO, with the full URL. The URL holds our key, so we turn that off.
logging.getLogger("httpx").setLevel(logging.WARNING)

server = MCPServer(
    name="travel",
    instructions="Find flights and hotels with prices, from Google Flights and Google Hotels.",
)


# For building the web page without spending searches: SERPAPI_RECORD saves each answer in a folder,
# and SERPAPI_REPLAY answers from that folder instead of asking SerpApi. One file per route and dates.
RECORD = os.environ.get("SERPAPI_RECORD")
REPLAY = os.environ.get("SERPAPI_REPLAY")


def saved_answer(params: dict) -> Path:
    if params["engine"] == "google_flights":
        name = f"flights-{params['departure_id']}-{params['arrival_id']}-{params['outbound_date']}"
    elif "property_token" in params:
        token = hashlib.sha256(params["property_token"].encode()).hexdigest()[:12]
        name = f"hotel-prices-{token}-{params['check_in_date']}-{params['check_out_date']}"
    else:
        name = f"hotels-{re.sub(r'[^a-z0-9]+', '-', params['q'].lower())}-{params['check_in_date']}-{params['check_out_date']}"
    return Path(RECORD or REPLAY) / f"{name}.json"


def serpapi(params: dict) -> dict:
    if REPLAY:
        saved = saved_answer(params)
        if not saved.exists():
            raise ToolError(f"Replay mode has no saved answer for this search ({saved.stem}), so there's nothing to show.")
        return json.loads(saved.read_text())
    found = ask_serpapi(params)
    if RECORD:
        saved_answer(params).parent.mkdir(parents=True, exist_ok=True)
        saved_answer(params).write_text(json.dumps(found))
    return found


def ask_serpapi(params: dict) -> dict:
    """One search on SerpApi. Errors never include the URL, since the URL holds the key.

    A ToolError reaches the model, so it can tell the user what went wrong.
    Any other exception stays on the server, and the model only hears that the tool failed.
    """
    key = os.environ.get("SERPAPI_API_KEY")
    if not key:
        raise ToolError("SERPAPI_API_KEY is not set, so the travel server can't search.")
    try:
        response = httpx.get("https://serpapi.com/search.json", params={**params, "api_key": key}, timeout=60)
    except httpx.HTTPError as error:
        raise ToolError(f"SerpApi didn't answer: {type(error).__name__}") from None
    found = response.json() if response.headers.get("content-type", "").startswith("application/json") else {}
    if response.status_code != 200 or "error" in found:
        raise ToolError(f"SerpApi said no ({response.status_code}): {found.get('error', 'no reason given')}")
    return found


def fetched_now() -> str:
    """When the price was fetched, so whoever reads it knows how fresh it is."""
    return datetime.now(timezone.utc).isoformat(timespec="minutes")


@server.tool()
def search_flights(origin: str, destination: str, date: str, adults: int = 1, currency: str = "NOK", max_results: int = 5) -> str:
    """Find one-way flights for one day, cheapest and best first. Search each leg of a trip on its own.

    Args:
        origin: The airport code to fly from, e.g. OSL. A city code like LON covers all its airports.
        destination: The airport code to fly to, e.g. VIE.
        date: The day to fly, as YYYY-MM-DD.
        adults: How many adults are flying.
        currency: The three-letter currency code for the prices, e.g. NOK.
        max_results: How many flights to return, from 1 to 10.
    """
    found = serpapi(
        {
            "engine": "google_flights",
            "type": 2,  # one way
            "departure_id": origin,
            "arrival_id": destination,
            "outbound_date": date,
            "adults": adults,
            "currency": currency,
            "hl": "en",
        }
    )
    flights = (found.get("best_flights") or []) + (found.get("other_flights") or [])
    insights = found.get("price_insights") or {}
    # We pick the fields the model gets. Google sends logos, carbon numbers and a price history we don't need.
    return json.dumps(
        {
            "from": origin,
            "to": destination,
            "date": date,
            "currency": currency,
            "fetched_at": fetched_now(),
            # Google's own view of the price for this route: low, typical or high.
            "price_level": insights.get("price_level"),
            "typical_price_range": insights.get("typical_price_range"),
            # A link to this search on Google Flights. It isn't a booking, the user books from there.
            "google_flights_url": found["search_metadata"].get("google_flights_url"),
            "flights": [
                {
                    # Flights without a price exist (sold out, or no fare yet). We say so instead of guessing.
                    "price": flight.get("price"),
                    "departure": flight["flights"][0]["departure_airport"]["time"],
                    "arrival": flight["flights"][-1]["arrival_airport"]["time"],
                    "stops": len(flight["flights"]) - 1,
                    "duration_minutes": flight.get("total_duration"),
                    "route": " → ".join([leg["departure_airport"]["id"] for leg in flight["flights"]] + [flight["flights"][-1]["arrival_airport"]["id"]]),
                    "flights": [f"{leg['airline']} {leg['flight_number']}" for leg in flight["flights"]],
                    # Where and how long the stops are, so a two-hour wait or a night in an airport isn't a surprise.
                    "layovers": [
                        {"airport": stop.get("name"), "id": stop.get("id"), "minutes": stop.get("duration"), "overnight": bool(stop.get("overnight"))}
                        for stop in flight.get("layovers") or []
                    ],
                }
                for flight in flights[: min(max(max_results, 1), 10)]
            ],
        },
        ensure_ascii=False,
    )


@server.tool()
def search_hotels(city: str, check_in: str, check_out: str, adults: int = 1, min_stars: int = 3, currency: str = "NOK", max_results: int = 5) -> str:
    """Find hotels in a city with the lowest price Google Hotels found for the dates.

    Args:
        city: The name of the city, e.g. Vienna.
        check_in: The check-in date, as YYYY-MM-DD.
        check_out: The check-out date, as YYYY-MM-DD.
        adults: How many adults share the room.
        min_stars: The lowest hotel class to include, from 2 to 5. Keeps hostels out.
        currency: The three-letter currency code for the prices, e.g. NOK.
        max_results: How many hotels to return, from 1 to 10.
    """
    found = serpapi(
        {
            "engine": "google_hotels",
            "q": f"hotels in {city}",
            "check_in_date": check_in,
            "check_out_date": check_out,
            "adults": adults,
            "hotel_class": ",".join(str(stars) for stars in range(max(min_stars, 2), 6)),
            "currency": currency,
            "hl": "en",
        }
    )
    hotels = [place for place in found.get("properties", []) if place.get("type") == "hotel"]
    return json.dumps(
        {
            "city": city,
            "check_in": check_in,
            "check_out": check_out,
            "currency": currency,
            "fetched_at": fetched_now(),
            "hotels": [
                {
                    "name": hotel["name"],
                    "stars": hotel.get("extracted_hotel_class"),
                    "rating": hotel.get("overall_rating"),
                    "reviews": hotel.get("reviews"),
                    "price_per_night": (hotel.get("rate_per_night") or {}).get("extracted_lowest"),
                    "total_price": (hotel.get("total_rate") or {}).get("extracted_lowest"),
                    "website": hotel.get("link"),
                    # Pass this to hotel_prices to see what each booking site asks for this hotel.
                    "property_token": hotel.get("property_token"),
                }
                for hotel in hotels[: min(max(max_results, 1), 10)]
            ],
        },
        ensure_ascii=False,
    )


@server.tool()
def hotel_prices(property_token: str, check_in: str, check_out: str, adults: int = 1, currency: str = "NOK") -> str:
    """Compare what each booking site (Booking.com, Hotels.com, Agoda, the hotel itself...) asks for one hotel.
    Each call is a paid search, so only call it for the hotel you are about to recommend.

    Args:
        property_token: The hotel's property_token from search_hotels.
        check_in: The check-in date, as YYYY-MM-DD.
        check_out: The check-out date, as YYYY-MM-DD.
        adults: How many adults share the room.
        currency: The three-letter currency code for the prices, e.g. NOK.
    """
    found = serpapi(
        {
            "engine": "google_hotels",
            "property_token": property_token,
            "check_in_date": check_in,
            "check_out_date": check_out,
            "adults": adults,
            "currency": currency,
            "hl": "en",
        }
    )
    offers = found.get("featured_prices", []) + found.get("prices", [])
    seen, sites = set(), []
    for offer in offers:
        if offer["source"] in seen:
            continue
        seen.add(offer["source"])
        sites.append(
            {
                "site": offer["source"],
                "price_per_night": (offer.get("rate_per_night") or {}).get("extracted_lowest"),
                "total_price": (offer.get("total_rate") or {}).get("extracted_lowest"),
                # The cheapest room on offer, so a bed in a dorm doesn't pass for a double room.
                "room": (offer.get("rooms") or [{}])[0].get("name"),
            }
        )
    # Google's links to the sites are long, tracked ad links, so we leave them out. The hotel's own site stays.
    return json.dumps(
        {
            "hotel": found.get("name"),
            "address": found.get("address"),
            "website": found.get("link"),
            "check_in": check_in,
            "check_out": check_out,
            "currency": currency,
            "fetched_at": fetched_now(),
            "sites": sorted(sites, key=lambda site: site["total_price"] or float("inf")),
        },
        ensure_ascii=False,
    )


if __name__ == "__main__":
    # stdio: the client starts this file as a process, and talks to it over stdin and stdout.
    server.run("stdio")
