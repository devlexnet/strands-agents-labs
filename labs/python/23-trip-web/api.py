"""The web page talks to this. It never runs the agent itself: it checks the request, takes the trip's lock,
and hands the work to the worker. The page then asks for the trip every few seconds until the agent is done.

    POST   /trips                      {"currency": "EUR"}                         start a trip
    GET    /trips/{id}                 the chat, the progress line, the trip file and the cards
    POST   /trips/{id}/messages        {"text": "..."}
    POST   /trips/{id}/choose          {"offerId": "offer-1", "cardId": "..."}   a click on a card
    POST   /trips/{id}/booked          {"part": "outbound", "paid": 1290}        "I booked it"
    DELETE /trips/{id}/booked/{part}                                             "I didn't book it after all"
    POST   /trips/{id}/more            {"offerId": "offer-1", "when": "earlier"}  more flights: earlier, same or later day
    POST   /trips/{id}/ask             {"action": "plan"}                         a button: plan, forecast or hotels
"""

import hashlib
import os
import re
import secrets
from datetime import datetime, timezone
from typing import Callable

from store import Busy, Store
from trip import now

# Limits for visitors who aren't signed in. The searches cost money, so they're kept small.
TRIPS_PER_VISITOR_PER_DAY = int(os.environ.get("TRIPS_PER_VISITOR_PER_DAY", "1"))
TRIPS_PER_DAY = int(os.environ.get("TRIPS_PER_DAY", "20"))
MESSAGES_PER_TRIP = int(os.environ.get("MESSAGES_PER_TRIP", "12"))
KEEP_DAYS = int(os.environ.get("KEEP_DAYS", "7"))
PARTS = ("outbound", "return", "hotel")
# The currencies the start page offers. Google Flights and Hotels take all of them.
CURRENCIES = ("NOK", "SEK", "DKK", "EUR", "GBP", "USD", "CHF", "PLN", "ISK")

Send = Callable[[str, dict], None]


def visitor_id(ip: str) -> str:
    """We count trips per visitor, but we don't keep their address. Only a hash of it, salted, for a day."""
    salt = os.environ.get("VISITOR_SALT", "local")
    return hashlib.sha256(f"{salt}|{day()}|{ip}".encode()).hexdigest()[:16]


def day() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def camel(value):
    """The page is JavaScript, so it gets camelCase keys. The trip file keeps Python's snake_case on disk."""
    if isinstance(value, dict):
        return {re.sub(r"_([a-z])", lambda m: m.group(1).upper(), key): camel(item) for key, item in value.items()}
    if isinstance(value, list):
        return [camel(item) for item in value]
    return value


def view(trip_id: str, item: dict) -> dict:
    return camel(
        {
            "trip_id": trip_id,
            "status": item.get("status", "idle"),
            "progress": item.get("progress"),
            "error": item.get("error"),
            "messages": item.get("messages", []),
            "trip": item.get("trip"),
            "offers": item.get("offers", []),
            "currency": item.get("currency"),
            "messages_left": MESSAGES_PER_TRIP - sum(1 for m in item.get("messages", []) if m.get("typed") or m.get("counts")),
            "expires_at": item.get("expires_at"),
        }
    )


def handle(store: Store, send: Send, method: str, path: str, body: dict, ip: str) -> tuple[int, dict]:
    parts = [part for part in path.split("/") if part]
    if parts[:1] != ["trips"]:
        return 404, {"error": "Not found."}

    if method == "POST" and len(parts) == 1:
        if not store.count(f"visitor#{visitor_id(ip)}", TRIPS_PER_VISITOR_PER_DAY):
            return 429, {"error": "You've planned a trip today already. Come back tomorrow for another one."}
        if not store.count(f"day#{day()}", TRIPS_PER_DAY):
            return 429, {"error": "The planner has planned all the trips it can for today. Try again tomorrow."}
        trip_id = secrets.token_urlsafe(12)  # the link is the key to the trip, so it can't be guessed
        expires_at = int(datetime.now(timezone.utc).timestamp()) + KEEP_DAYS * 86_400
        currency = body.get("currency") if body.get("currency") in CURRENCIES else "NOK"
        store.create(trip_id, {"status": "idle", "currency": currency, "messages": [], "offers": [], "created_at": now(), "expires_at": expires_at})
        return 201, view(trip_id, store.get(trip_id))

    trip_id = parts[1] if len(parts) > 1 else ""
    item = store.get(trip_id) if re.fullmatch(r"[A-Za-z0-9_-]{16}", trip_id) else None
    if not item:
        return 404, {"error": "There's no trip with that link. Trips are kept for a week."}

    if method == "GET" and len(parts) == 2:
        return 200, view(trip_id, item)

    action = parts[2] if len(parts) > 2 else ""
    if method == "POST" and action == "messages":
        text = str(body.get("text", "")).strip()
        if not text or len(text) > 1000:
            return 400, {"error": "Write a message of up to 1000 characters."}
        if view(trip_id, item)["messagesLeft"] <= 0:
            return 429, {"error": f"This trip has had its {MESSAGES_PER_TRIP} messages. You can still pick, book and download it."}
        event = {"kind": "message", "text": text}
        shown = {"role": "user", "text": text, "at": now(), "typed": True}
    elif method == "POST" and action == "choose":
        offer = next((o for o in item.get("offers", []) if o["id"] == body.get("offerId")), None)
        card = next((c for c in offer["cards"] if c["id"] == body.get("cardId")), None) if offer else None
        if not card:
            return 400, {"error": "That option isn't on the page any more."}
        event = {"kind": "choose", "offer_id": offer["id"], "card_id": card["id"]}
        shown = None  # the worker adds "Picked ..." once the pick is in the trip
    elif method == "POST" and action == "more":
        offer = next((o for o in item.get("offers", []) if o["id"] == body.get("offerId") and o["kind"] == "flight"), None)
        if not offer or body.get("when") not in ("earlier", "same", "later"):
            return 400, {"error": "Say which flights you want more of, and for which day."}
        if view(trip_id, item)["messagesLeft"] <= 0:
            return 429, {"error": f"This trip has had its {MESSAGES_PER_TRIP} messages. You can still pick, book and download it."}
        date = offer.get("date") or offer["cards"][0]["id"].split("|")[0]
        event = {"kind": "more", "leg": offer["leg"], "date": date, "when": body["when"]}
        labels = {"earlier": "the day before", "same": "the same day", "later": "the day after"}
        shown = {"role": "user", "text": f"Asked for more flights, {labels[body['when']]}", "at": now(), "counts": True}
    elif method == "POST" and action == "ask":
        labels = {"plan": "Asked for the day plan", "forecast": "Asked for the forecast", "hotels": "Asked for hotels for these dates"}
        if body.get("action") not in labels or not item.get("trip"):
            return 400, {"error": "Start the trip first, then ask for the plan, the forecast or hotels."}
        if view(trip_id, item)["messagesLeft"] <= 0:
            return 429, {"error": f"This trip has had its {MESSAGES_PER_TRIP} messages. You can still pick, book and download it."}
        event = {"kind": "action", "action": body["action"]}
        shown = {"role": "user", "text": labels[body["action"]], "at": now(), "counts": True}
    elif method == "POST" and action == "booked":
        part, paid = body.get("part"), body.get("paid")
        if part not in PARTS or (paid is not None and not isinstance(paid, (int, float))):
            return 400, {"error": "Say which part you booked: outbound, return or hotel, and what you paid, if you like."}
        event = {"kind": "booked", "part": part, "paid": paid, "currency": body.get("currency")}
        shown = None
    elif method == "DELETE" and action == "booked" and len(parts) == 4 and parts[3] in PARTS:
        event = {"kind": "unbooked", "part": parts[3]}
        shown = None
    else:
        return 404, {"error": "Not found."}

    try:
        store.start_work(trip_id)
    except Busy:
        return 409, {"error": "The planner is still working on your last message. Wait for it to finish."}
    if shown:
        store.update(trip_id, messages=item.get("messages", []) + [shown], progress="Thinking", error=None)
    send(trip_id, event)
    return 202, view(trip_id, store.get(trip_id))
