"""Our own MCP server. It finds hotels and their prices, and any MCP client can use it, not just our agent."""

import json
import logging
from datetime import datetime, timezone

import httpx
from mcp.server.mcpserver import MCPServer

# Free services ask us to say who we are, with a way to reach us.
HEADERS = {"User-Agent": "strands-agents-labs/1.0 (https://github.com/devlexnet/strands-agents-labs)"}

# httpx logs every request at INFO. That goes to stderr, which the client shows, so we turn it down.
logging.getLogger("httpx").setLevel(logging.WARNING)

server = MCPServer(name="hotels", instructions="Find hotels in a city, with prices per night for given dates.")


def fetch_json(url: str, params: dict) -> dict:
    return httpx.get(url, params=params, headers=HEADERS, timeout=30).raise_for_status().json()


def tripadvisor_location(city: str) -> str | None:
    """The city's TripAdvisor location key, e.g. g190454 for Vienna. Wikidata knows it, and needs no key."""
    answer = fetch_json(
        "https://www.wikidata.org/w/api.php",
        {"action": "wbsearchentities", "search": city, "language": "en", "type": "item", "limit": 1, "format": "json"},
    )
    if "search" not in answer:
        # Wikidata answers 200 with an error inside when it's busy. Say so, instead of a KeyError.
        raise RuntimeError(f"Wikidata didn't answer the search: {str(answer)[:300]}")
    found = answer["search"]
    if not found:
        return None
    claims = fetch_json(
        "https://www.wikidata.org/w/api.php",
        {"action": "wbgetclaims", "entity": found[0]["id"], "property": "P3134", "format": "json"},
    )["claims"].get("P3134", [])
    return f"g{claims[0]['mainsnak']['datavalue']['value']}" if claims else None


@server.tool()
def find_hotels(city: str, check_in: str, check_out: str, max_results: int = 5) -> str:
    """Find well-rated hotels in a city, with the cheapest price per room per night for the dates.

    Args:
        city: The name of the city, e.g. Vienna.
        check_in: The check-in date, as YYYY-MM-DD.
        check_out: The check-out date, as YYYY-MM-DD.
        max_results: How many hotels to return, from 1 to 10.
    """
    location = tripadvisor_location(city)
    if location is None:
        return f"Could not find hotels for a city named {city}."
    hotels = fetch_json(
        "https://data.xotelo.com/api/list",
        {"location_key": location, "limit": min(max(max_results, 1), 10), "sort": "best_value"},
    )["result"]["list"]

    results = []
    for hotel in hotels:
        rates = fetch_json(
            "https://data.xotelo.com/api/rates",
            {"hotel_key": hotel["key"], "chk_in": check_in, "chk_out": check_out, "currency": "EUR"},
        )
        offers = (rates.get("result") or {}).get("rates") or []
        cheapest = min(offers, key=lambda offer: offer["rate"]) if offers else None
        results.append(
            {
                "name": hotel["name"],
                "rating": hotel["review_summary"]["rating"],
                "reviews": hotel["review_summary"]["count"],
                "url": hotel["url"],
                # No offer means no price. We say so instead of guessing one.
                "price_per_night": cheapest["rate"] if cheapest else None,
                "currency": "EUR",
                "cheapest_at": cheapest["name"] if cheapest else None,
                # When the price was collected, so whoever reads it knows how fresh it is.
                "fetched_at": datetime.fromtimestamp(rates["timestamp"] / 1000, timezone.utc).isoformat(timespec="minutes"),
            }
        )
    return json.dumps({"city": city, "check_in": check_in, "check_out": check_out, "hotels": results})


if __name__ == "__main__":
    # stdio: the client starts this file as a process, and talks to it over stdin and stdout.
    server.run("stdio")
