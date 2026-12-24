"""The trip file: one trip that grows over a session, kept in the agent's state.

The model decides, and code copies. The model picks a flight by its number and a hotel by its token.
The prices, links and times are copied from what the travel server answered, never written by the model.
"""

import json
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from pydantic import BaseModel, Field
from strands import ToolContext, tool
from strands.hooks import AfterToolCallEvent, BeforeToolCallEvent
from strands.interventions import Deny, InterventionHandler, Proceed

from trip_tools import fetch_json

# How far ahead Open-Meteo forecasts, in days, counting today.
FORECAST_DAYS = 16


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="minutes")


def get_trip(agent) -> dict:
    return agent.state.get("trip") or {"changes": []}


def save_trip(agent, trip: dict, change: str) -> dict:
    """Every change is saved in the agent's state, with a line in the trip's own log."""
    trip["changes"].append({"at": now(), "what": change})
    trip["updated_at"] = now()
    trip["budget"] = budget(trip)
    agent.state.set("trip", trip)
    return trip


def budget(trip: dict) -> dict | None:
    """The sums are code, not the model: what's booked, what's left, and what's left per day."""
    request = trip.get("request")
    if not request:
        return None
    flights = [trip.get("flights", {}).get(leg) for leg in ("outbound", "return")]
    hotel = trip.get("hotel")
    booked = trip.get("booked", {})
    # What the user paid, if they booked it and told us. Otherwise the price we found.
    cost = lambda part, found: booked[part]["paid"] if booked.get(part, {}).get("paid") is not None else (found or 0)
    spent = sum(cost(leg, flight.get("price")) for leg, flight in zip(("outbound", "return"), flights) if flight) + (
        cost("hotel", hotel.get("total_price")) if hotel else 0
    )
    days = (date.fromisoformat(request["return_date"]) - date.fromisoformat(request["depart_date"])).days + 1
    left = request["budget"] - spent
    return {
        "currency": request["currency"],
        "total": request["budget"],
        "flights_and_hotel": spent,
        "left": left,
        "left_per_day": round(left / days),
        # Missing parts aren't free. The trip is only within budget once flights and hotel are both chosen.
        "complete": all(flights) and hotel is not None,
        "within_budget": all(flights) and hotel is not None and left >= 0,
    }


def remember_searches(event: AfterToolCallEvent) -> None:
    """Keep every answer from the travel server, so the trip tools can copy from it later."""
    name = event.tool_use["name"]
    if name not in ("search_flights", "search_hotels", "hotel_prices") or event.result["status"] != "success":
        return
    found = json.loads(event.result["content"][0]["text"])
    searches = event.agent.state.get("searches") or {"flights": [], "hotels": [], "hotel_prices": {}}
    if name == "search_flights":
        for flight in found["flights"]:
            searches["flights"].append({**flight, "date": found["date"], "currency": found["currency"], "fetched_at": found["fetched_at"], "google_flights_url": found["google_flights_url"]})
    elif name == "search_hotels":
        for hotel in found["hotels"]:
            searches["hotels"].append({**hotel, "check_in": found["check_in"], "check_out": found["check_out"], "currency": found["currency"], "fetched_at": found["fetched_at"]})
    else:
        searches["hotel_prices"][event.tool_use["input"]["property_token"]] = found
    event.agent.state.set("searches", searches)


@tool(context=True)
def start_trip(tool_context: ToolContext, origin: str, destination: str, city: str, depart_date: str, return_date: str, travellers: int, budget: float, currency: str = "NOK", interests: str = "") -> str:
    """Start the trip file, or change what the trip is: where, when, how many, the budget and what the user likes.

    Args:
        origin: The airport code to fly from, e.g. OSL.
        destination: The airport code to fly to, e.g. VIE.
        city: The city the trip is to, e.g. Vienna.
        depart_date: The day to fly out, as YYYY-MM-DD.
        return_date: The day to fly home, as YYYY-MM-DD.
        travellers: How many people are going.
        budget: The budget for the whole trip, flights, hotel and the days there. 0 if the user hasn't said, then ask.
        currency: The budget's currency.
        interests: What the user likes and wants from the trip, in their words, e.g. "history, museums and art".
    """
    trip = get_trip(tool_context.agent)
    trip["request"] = {"origin": origin, "destination": destination, "city": city, "depart_date": depart_date, "return_date": return_date, "travellers": travellers, "budget": budget, "currency": currency}
    if interests:
        trip["request"]["interests"] = interests
    save_trip(tool_context.agent, trip, f"Trip to {city}, {depart_date} to {return_date}, budget {budget:g} {currency}")
    return json.dumps(trip["budget"])


def same_flights(found: list[str], asked: list[str]) -> bool:
    """"DY 1632" is the same flight as "Norwegian DY 1632", and so is "DY1632"."""
    squash = lambda name: name.replace(" ", "").lower()
    return len(found) == len(asked) and all(squash(f).endswith(squash(a)) for f, a in zip(found, asked))


@tool(context=True)
def choose_flight(tool_context: ToolContext, leg: str, flight_numbers: list[str], date: str) -> str:
    """Put a flight from search_flights in the trip. Its price, times and link are copied from the search.

    Args:
        leg: "outbound" or "return".
        flight_numbers: The flight numbers as search_flights gave them, e.g. ["Norwegian DY 1632"].
        date: The day of the flight, as YYYY-MM-DD.
    """
    searches = tool_context.agent.state.get("searches") or {"flights": []}
    found = [flight for flight in searches["flights"] if flight["date"] == date and same_flights(flight["flights"], flight_numbers)]
    if not found:
        return f"No flight {', '.join(flight_numbers)} on {date} in the searches so far. Search for it first."
    flight = found[-1]  # the newest search, if we searched more than once
    trip = get_trip(tool_context.agent)
    trip.setdefault("flights", {})[leg] = flight
    trip = save_trip(tool_context.agent, trip, f"{leg.capitalize()} flight: {', '.join(flight_numbers)} on {date}, {flight['price']} {flight['currency']}")
    return json.dumps({"flight": flight, "budget": trip["budget"]}, ensure_ascii=False)


@tool(context=True)
def choose_hotel(tool_context: ToolContext, property_token: str) -> str:
    """Put a hotel from search_hotels in the trip. Its price and link are copied from the search,
    and the booking sites' prices too, if hotel_prices was called for it.

    Args:
        property_token: The hotel's property_token from search_hotels.
    """
    searches = tool_context.agent.state.get("searches") or {"hotels": [], "hotel_prices": {}}
    found = [hotel for hotel in searches["hotels"] if hotel["property_token"] == property_token]
    if not found:
        return "That hotel isn't in the searches so far. Search for it first."
    hotel = dict(found[-1])
    prices = searches["hotel_prices"].get(property_token)
    if prices:
        hotel["address"] = prices["address"]
        hotel["sites"] = prices["sites"]
    trip = get_trip(tool_context.agent)
    trip["hotel"] = hotel
    trip = save_trip(tool_context.agent, trip, f"Hotel: {hotel['name']}, {hotel['total_price']} {hotel['currency']} in total")
    return json.dumps({"hotel": hotel, "budget": trip["budget"]}, ensure_ascii=False)


def place(city: str) -> dict:
    found = fetch_json("https://geocoding-api.open-meteo.com/v1/search", {"name": city, "count": 1}).get("results")
    if not found:
        raise ValueError(f"Could not find a city named {city}.")
    return found[0]


def trip_dates(trip: dict) -> list[date]:
    first = date.fromisoformat(trip["request"]["depart_date"])
    last = date.fromisoformat(trip["request"]["return_date"])
    return [first + timedelta(days=n) for n in range((last - first).days + 1)]


@tool(context=True)
def typical_weather(tool_context: ToolContext, years: int = 10) -> str:
    """Find what the weather is usually like in the trip's city on the trip's dates, from the last years' weather.
    Use it when the trip is too far ahead for a forecast. It's saved in the trip.

    Args:
        years: How many past years to average, from 3 to 20.
    """
    trip = get_trip(tool_context.agent)
    if "request" not in trip:
        return "Start the trip first."
    city = place(trip["request"]["city"])
    days = trip_dates(trip)
    last_year = date.today().year - 1
    first_year = last_year - min(max(years, 3), 20) + 1
    # One request for all the years. The archive is free, and needs no key.
    past = fetch_json(
        "https://archive-api.open-meteo.com/v1/archive",
        {
            "latitude": city["latitude"],
            "longitude": city["longitude"],
            "start_date": f"{first_year}-01-01",
            "end_date": f"{last_year}-12-31",
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum",
            "timezone": "auto",
        },
    )["daily"]
    typical = []
    for day in days:
        same_day = [i for i, when in enumerate(past["time"]) if when[5:] == day.isoformat()[5:]]
        values = lambda key: [past[key][i] for i in same_day if past[key][i] is not None]
        highs, lows, rain, snow = values("temperature_2m_max"), values("temperature_2m_min"), values("precipitation_sum"), values("snowfall_sum")
        typical.append(
            {
                "date": day.isoformat(),
                "high_c": round(sum(highs) / len(highs), 1),
                "low_c": round(sum(lows) / len(lows), 1),
                # How many of the years had at least 1 mm of rain or snow that day, as a share.
                "wet_days": round(sum(1 for mm in rain if mm >= 1) / len(rain), 2),
                "snow_days": round(sum(1 for cm in snow if cm > 0) / len(snow), 2),
            }
        )
    weather = trip.setdefault("weather", {})
    weather["typical"] = {"source": f"Open-Meteo historical weather, {first_year} to {last_year}", "days": typical}
    save_trip(tool_context.agent, trip, f"Typical weather for {trip['request']['city']}, from {first_year} to {last_year}")
    return json.dumps(weather["typical"])


@tool(context=True)
def check_forecast(tool_context: ToolContext) -> str:
    """Check the forecast for the trip's dates, and save it in the trip. The forecast only reaches 16 days ahead."""
    trip = get_trip(tool_context.agent)
    if "request" not in trip:
        return "Start the trip first."
    days = trip_dates(trip)
    weather = trip.setdefault("weather", {})
    weather["forecast_checked_at"] = now()
    reach = date.today() + timedelta(days=FORECAST_DAYS - 1)
    if days[-1] > reach:
        # Not a guess: we say when to ask again.
        covered_from = days[-1] - timedelta(days=FORECAST_DAYS - 1)
        save_trip(tool_context.agent, trip, f"Forecast checked, it doesn't reach {days[-1]} yet")
        return f"The forecast reaches {reach} today, and the trip ends {days[-1]}. The whole trip is covered from {covered_from}. Keep the typical weather until then."
    city = place(trip["request"]["city"])
    forecast = fetch_json(
        "https://api.open-meteo.com/v1/forecast",
        {
            "latitude": city["latitude"],
            "longitude": city["longitude"],
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,snowfall_sum",
            "start_date": days[0].isoformat(),
            "end_date": days[-1].isoformat(),
            "timezone": "auto",
        },
    )["daily"]
    weather["forecast"] = {
        "source": "Open-Meteo forecast",
        "fetched_at": now(),
        "days": [
            {
                "date": forecast["time"][i],
                "high_c": forecast["temperature_2m_max"][i],
                "low_c": forecast["temperature_2m_min"][i],
                "rain_chance": forecast["precipitation_probability_max"][i],
                "rain_mm": forecast["precipitation_sum"][i],
                "snow_cm": forecast["snowfall_sum"][i],
            }
            for i in range(len(forecast["time"]))
        ],
    }
    save_trip(tool_context.agent, trip, "Forecast for the trip's dates")
    return json.dumps(weather["forecast"])


class PlanItem(BaseModel):
    """One thing in a day. The page draws it as a row: the time, a sign for the kind, the title, the price and the detail."""

    time: str = Field(default="", description='When it starts, as HH:MM on a 24-hour clock, like "09:00", or "10:00-12:30" when the end matters. Empty if it has no set time. Only the time, no words.')
    title: str = Field(description='What it is, in a few words: the place, or what to do, like "Oslo City Hall" or "Lunch at Aker Brygge". No time, price or description in it.')
    detail: str = Field(default="", description="One short sentence that helps on the day: what's there, how to get there, or how long it takes. Empty if the title says it all.")
    price: str = Field(default="", description='What it costs, as a tool gave it, like "100 NOK", or "Free". Empty if no tool gave a price.')
    kind: Literal["travel", "hotel", "sight", "food", "free"] = Field(
        description="travel: a flight, or the way somewhere by bus, train or on foot. hotel: checking in or out, and bags. sight: a museum, a building, a tour, anything to see or do. food: a meal or a coffee. free: time to wander, shop or rest."
    )


class Day(BaseModel):
    date: str = Field(description="The day, as YYYY-MM-DD.")
    title: str = Field(default="", description='What the day is about, in a few words, like "Arrival and the fortress". No date in it.')
    plan: list[PlanItem] = Field(description="What to do, in order, one item per thing. At most ten a day.")
    if_bad_weather: list[str] = Field(description="Indoor things to do instead, if it rains or snows, one short sentence each. Empty if the plan is indoors already.")
    weather: str = Field(description="The weather the plan is made for, and where that came from: typical or forecast.")


@tool(context=True)
def plan_days(tool_context: ToolContext, days: list[Day], airport_transfer: str) -> str:
    """Write the day plan into the trip, for every day of the trip. It replaces the plan that's there.

    The plan follows the trip file. The first day starts when the flight out lands, and the last ends in time for the flight home.
    A flight or a hotel that isn't in the trip file isn't picked: never name one from the searches, and never use its times.
    For a flight that isn't picked, write an item like "Fly to Oslo" with no time, and say in its detail that no flight is picked yet,
    and what you assumed for the day, like landing around midday. For a hotel that isn't picked, write "your hotel".

    Args:
        days: One entry per day of the trip, first to last.
        airport_transfer: How to get from the airport to the hotel and back, with times.
    """
    trip = get_trip(tool_context.agent)
    trip["days"] = [Day.model_validate(day).model_dump() for day in days]
    trip["airport_transfer"] = airport_transfer
    save_trip(tool_context.agent, trip, f"Day plan for {len(days)} days")
    return f"Saved the plan for {len(days)} days."


def hours(minutes: int | None) -> str:
    if not minutes:
        return ""
    if minutes < 60:
        return f"{minutes} min"
    return f"{minutes // 60} h" + (f" {minutes % 60} min" if minutes % 60 else "")


def stopovers(flight: dict) -> str:
    """"1 h 30 min in Amsterdam", or "direct". A night in an airport says so."""
    stops = flight.get("layovers") or []
    if flight["stops"] == 0:
        return "direct"
    if not stops:
        return f"{flight['stops']} stop{'s' if flight['stops'] > 1 else ''}"
    return ", ".join(f"{hours(stop['minutes'])} in {stop['airport'] or stop['id']}{' overnight' if stop.get('overnight') else ''}".strip() for stop in stops)


def day_label(day: str) -> str:
    """2026-12-27 is "Sun 27 Dec", so the user sees which day a card is for."""
    when = date.fromisoformat(day)
    return f"{when:%a} {when.day} {when:%b}"


def stay_label(hotel: dict) -> str:
    if not hotel.get("check_in") or not hotel.get("check_out"):
        return ""
    nights = (date.fromisoformat(hotel["check_out"]) - date.fromisoformat(hotel["check_in"])).days
    return f"{day_label(hotel['check_in'])} to {day_label(hotel['check_out'])}, {nights} night{'s' if nights != 1 else ''}"


def card_for_flight(flight: dict) -> dict:
    return {
        "id": f"{flight['date']}|{'+'.join(flight['flights'])}",
        "title": ", ".join(flight["flights"]),
        "subtitle": f"{day_label(flight['date'])}, {flight['route']}, {flight['departure'][11:]} to {flight['arrival'][11:]}, {stopovers(flight)}",
        "price": flight["price"],
        "currency": flight["currency"],
        "link": flight["google_flights_url"],
        "fetched_at": flight["fetched_at"],
    }


def card_for_hotel(hotel: dict, prices: dict | None) -> dict:
    cheapest = (prices or {}).get("sites", [{}])[0] if prices and prices.get("sites") else None
    return {
        "id": hotel["property_token"],
        "title": hotel["name"],
        "subtitle": ", ".join(part for part in [stay_label(hotel), f"{hotel['stars']} stars" if hotel.get("stars") else "", f"rated {hotel['rating']}" if hotel.get("rating") else ""] if part),
        "price": hotel["total_price"],
        "currency": hotel["currency"],
        "link": hotel.get("website"),
        "cheapest_site": cheapest.get("site") if cheapest else None,
        "fetched_at": hotel["fetched_at"],
    }


@tool(context=True)
def offer_options(tool_context: ToolContext, kind: str, ids: list[str], leg: str = "", date: str = "") -> str:
    """Show the user flights or hotels to pick from, as cards they can click. Use it instead of choosing for them
    when there's more than one good option. The cards are made from the searches, so search first.

    Args:
        kind: "flight" or "hotel".
        ids: For flights, the flight numbers of each option, joined with "+" if it has more than one leg,
            e.g. ["Norwegian DY 1632", "KLM KL 1196+KLM KL 1901"]. For hotels, their property_token.
        leg: For flights, "outbound" or "return".
        date: For flights, the day, as YYYY-MM-DD.
    """
    searches = tool_context.agent.state.get("searches") or {"flights": [], "hotels": [], "hotel_prices": {}}
    cards, unknown = [], []
    for wanted in ids:
        if kind == "flight":
            found = [f for f in searches["flights"] if f["date"] == date and same_flights(f["flights"], wanted.split("+"))]
            cards.append(card_for_flight(found[-1])) if found else unknown.append(wanted)
        else:
            found = [h for h in searches["hotels"] if h["property_token"] == wanted]
            cards.append(card_for_hotel(found[-1], searches["hotel_prices"].get(wanted))) if found else unknown.append(wanted)
    if not cards:
        return f"None of {', '.join(unknown)} are in the searches so far. Search first."
    offers = tool_context.agent.state.get("offers") or []
    offers.append({"id": f"offer-{len(offers) + 1}", "kind": kind, "leg": leg, "date": date, "cards": cards, "at": now()})
    tool_context.agent.state.set("offers", offers)
    missing = f" Not shown, since they're not in the searches: {', '.join(unknown)}." if unknown else ""
    return (
        f"The page shows the {len(cards)} options as cards now. Don't list them again. If the user asked for more, offer that too."
        f" Then end your turn with a line or two. Their pick comes in a later turn, as a choose_{kind} call.{missing}"
    )


def mark_booked(agent, part: str, paid: float | None, currency: str | None) -> dict:
    """The user booked and paid for a part of the trip themselves, and told us with a button.

    This isn't a tool. The agent can't book, and it can't say that something is booked either. Only the user can.
    """
    trip = get_trip(agent)
    chosen = trip.get("hotel") if part == "hotel" else trip.get("flights", {}).get(part)
    if not chosen:
        raise ValueError(f"There's no {part} in the trip to book.")
    trip.setdefault("booked", {})[part] = {"at": now(), "paid": paid, "currency": currency or chosen["currency"], "by": "the user"}
    what = f", paid {paid:g} {currency or chosen['currency']}" if paid is not None else ""
    return save_trip(agent, trip, f"The user booked the {part}{what}")


class KeepBookings(InterventionHandler):
    """Once the user has booked a flight or the hotel, the agent can't swap it for another one."""

    name = "keep-bookings"

    def before_tool_call(self, event: BeforeToolCallEvent, **kwargs) -> Proceed | Deny:
        name, given = event.tool_use["name"], event.tool_use["input"]
        part = given.get("leg") if name == "choose_flight" else "hotel" if name == "choose_hotel" else None
        booked = (get_trip(event.agent).get("booked") or {}).get(part) if part else None
        if booked:
            return Deny(reason=f"The user has booked the {part} already. Don't change it. If they want another one, they cancel the booking themselves first.")
        return Proceed()
