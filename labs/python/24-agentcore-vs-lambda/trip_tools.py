"""The trip agent's free tools from labs 15 and 16: the date, the travel guide and public transport. No keys."""

import json
import re
from datetime import date, datetime
from zoneinfo import ZoneInfo

import httpx
from strands import tool

# Free services ask us to say who we are, with a way to reach us.
HEADERS = {"User-Agent": "strands-agents-labs/1.0 (https://github.com/devlexnet/strands-agents-labs)"}


def today() -> str:
    now = date.today()
    return f"{now:%A} {now.day} {now:%B %Y}"


def fetch_json(url: str, params: dict) -> dict | list:
    return httpx.get(url, params=params, headers=HEADERS, timeout=30).raise_for_status().json()


def listings(wikitext: str) -> list[str]:
    """Wikivoyage lists places as {{see|name=...|price=...|content=...}}. We keep the parts we need."""
    places = []
    for kind, body in re.findall(r"\{\{(see|do|eat|drink|sleep|listing)\s*\|(.*?)\}\}\s*$", wikitext, re.S | re.M | re.I):
        fields = dict(re.findall(r"(\w+)\s*=\s*([^|]*)", body))
        name = fields.get("name", "").strip()
        if not name:
            continue
        price = fields.get("price", "").strip() or "price not listed"
        about = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", fields.get("content", "")).strip()
        places.append(f"- {name} ({price}): {about[:240]}")
    return places


@tool
def wikivoyage(article: str, section: str) -> str:
    """Read one section of a Wikivoyage travel guide article.

    Args:
        article: The article, a city like Vienna, or a district of a big city like Vienna/Innere Stadt.
        section: The section to read, e.g. Districts, See, Do, Eat, Get in.
    """
    api = "https://en.wikivoyage.org/w/api.php"
    found = fetch_json(api, {"action": "parse", "page": article, "prop": "sections", "redirects": 1, "format": "json"})
    if "error" in found:
        return f"Wikivoyage has no article named {article}."
    sections = found["parse"]["sections"]
    match = next((s for s in sections if s["line"].lower() == section.lower()), None)
    if match is None:
        return f"No section {section}. The article has: {', '.join(s['line'] for s in sections if s['toclevel'] == 1)}."
    text = fetch_json(
        api,
        {"action": "parse", "page": found["parse"]["title"], "section": match["index"], "prop": "wikitext", "format": "json"},
    )["parse"]["wikitext"]["*"]
    places = listings(text)
    # Long sections are cut, so one guide doesn't fill the context.
    if places:
        body = "\n".join(places[:25])
    else:
        # No places listed here. Big cities list them in their district articles instead.
        body = re.sub(r"\{\{[^}]*\}\}|'''?", "", text)[:3000]
    return f"Wikivoyage, {article}, {section} (CC BY-SA):\n{body}"


def find_place(name: str) -> dict | None:
    found = fetch_json("https://api.transitous.org/api/v1/geocode", {"text": name})
    return found[0] if found else None


@tool
def transit_route(from_place: str, to_place: str, depart_at: str) -> str:
    """Find public transport routes between two places, with lines, changes and times.

    Args:
        from_place: Where to start, e.g. Vienna International Airport.
        to_place: Where to go, e.g. Stephansplatz, Vienna.
        depart_at: Local date and time to leave, as YYYY-MM-DDTHH:MM.
    """
    start, end = find_place(from_place), find_place(to_place)
    if not start or not end:
        return f"Could not find {from_place if not start else to_place}."
    zone = ZoneInfo(start.get("tz") or "UTC")
    leave = datetime.fromisoformat(depart_at).replace(tzinfo=zone)
    plan = fetch_json(
        "https://api.transitous.org/api/v5/plan",
        {"fromPlace": f"{start['lat']},{start['lon']}", "toPlace": f"{end['lat']},{end['lon']}", "time": leave.isoformat()},
    )
    local = lambda t: datetime.fromisoformat(t.replace("Z", "+00:00")).astimezone(zone).strftime("%H:%M")
    routes = [
        {
            "leave": local(route["startTime"]),
            "arrive": local(route["endTime"]),
            "minutes": route["duration"] // 60,
            "legs": [
                f"{leg['mode'].lower()} {leg.get('routeShortName') or ''} {leg['from']['name']} → {leg['to']['name']}".replace("  ", " ")
                for leg in route["legs"]
            ],
        }
        for route in plan.get("itineraries", [])[:3]
    ]
    return json.dumps({"from": start["name"], "to": end["name"], "routes": routes}, ensure_ascii=False)
