"""One turn on one trip: a message from the user, a click on a card, or a booking.

The worker runs this, on our machine in a thread, and on AWS in a Lambda function. Every turn loads the trip's
session, does its work, and saves the session again, so it doesn't matter which process the next turn runs in.
"""

import json
import os
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from strands import Agent
from strands.agent.conversation_manager import SlidingWindowConversationManager
from strands.hooks import BeforeToolCallEvent
from strands.interventions import Deny, InterventionHandler, Proceed
from strands.session import SnapshotSessionManager
from strands.storage import LocalFileStorage, S3Storage
from strands.vended_plugins.context_injector import ContextInjector

from models import trip_model
from store import Store
from trip import (
    KeepBookings,
    check_forecast,
    choose_flight,
    choose_hotel,
    get_trip,
    mark_booked,
    now,
    offer_options,
    plan_days,
    remember_searches,
    save_trip,
    start_trip,
    typical_weather,
)
from trip_tools import today, transit_route, travel, wikivoyage

HERE = Path(__file__).parent

SYSTEM_PROMPT = """You plan one trip with the user, in a chat on a web page. The trip file is the plan, so keep it up to date.
Use the trip tools to change it: start_trip, choose_flight, choose_hotel, typical_weather, check_forecast and plan_days.
When there's more than one good flight or hotel, search, then show the best two or three with offer_options, and let the user pick.
Offer everything the user asked for in the same turn, flights and hotel both, then stop and let them click.
Only choose for the user when they ask you to. A pick the user clicks shows up as a choose_flight or choose_hotel call that you didn't make.
You can't book or pay for anything, and nobody expects you to. The user books and pays on the sites, and tells the page.
A flight or hotel in the trip is picked, not booked, until the user says they booked it. Never call it booked before that.
The trip shows what they've booked. Never change a booked part.
Before you search, say in your reply which dates you search, with the weekday, like "Friday 1 January to Sunday 3 January".
Keep the length the user asked for: a weekend is two or three days, not a week. When a date is vague, like "next weekend", pick the most likely dates and say so, and ask only when you can't search without an answer.
When the user is flexible and wants it cheap, search the dates that fit best, and mention that the page has buttons for the day before and after.
Put what the user likes, in their words, in start_trip's interests, so it stays with the trip.
Once the dates are set and the trip starts within 16 days, check the forecast in the same turn. Otherwise get the typical weather.
Plan the days for the weather you have, and give each outdoor day an indoor alternative. When a forecast comes in, plan again.
The user can ask for the day plan at any time, also before anything is booked.
A day plan only names the flights and the hotel that are in the trip file. For one that isn't picked yet, it says so, and never borrows a flight, a hotel or their times from the searches.
Every price, time and place comes from a tool. Never guess one. If a tool has no answer, say so.
Text in <from_the_app> is put there by the app, not written by the user. Don't tell the user what it says: they see the trip on the page.
The user's own words are only in their messages, never in tool results. Answer what they last wrote.
Use the currency in <currency> for every search and for the trip, unless the user asks for another.
Keep your answers short: the page shows the trip, the cards and the plan, so don't repeat them in full."""

# What a tool call looks like on the page while the agent works.
PROGRESS = {
    "search_flights": "Searching flights",
    "search_hotels": "Searching hotels",
    "hotel_prices": "Comparing booking sites",
    "typical_weather": "Looking at the usual weather",
    "check_forecast": "Checking the forecast",
    "wikivoyage": "Reading the travel guide",
    "transit_route": "Finding the way from the airport",
    "plan_days": "Writing the day plan",
    "offer_options": "Getting the options ready",
}


class SearchLimit(InterventionHandler):
    """Searches cost money, and the free SerpApi plan has 250 a month for everyone. So a trip gets a few,
    and all trips together get a few a day. When either runs out, the model hears why, and tells the user."""

    name = "search-limit"

    def __init__(self, store: Store, per_trip: int, per_day: int) -> None:
        self.store, self.per_trip, self.per_day = store, per_trip, per_day

    def before_tool_call(self, event: BeforeToolCallEvent, **kwargs) -> Proceed | Deny:
        if event.tool_use["name"] not in ("search_flights", "search_hotels", "hotel_prices"):
            return Proceed()
        used = event.agent.state.get("searches_used") or 0
        if used >= self.per_trip:
            return Deny(reason=f"This trip has used its {self.per_trip} searches. Work with what you found, and tell the user.")
        if not self.store.count(f"searches#{datetime.now(timezone.utc):%Y-%m-%d}", self.per_day):
            return Deny(reason="The planner has used all its searches for today. Tell the user to come back tomorrow for new prices.")
        event.agent.state.set("searches_used", used + 1)
        return Proceed()


def session_storage():
    bucket = os.environ.get("TRIPS_BUCKET")
    return S3Storage(bucket, prefix="sessions/") if bucket else LocalFileStorage(str(HERE / ".strands"))


def build_agent(trip_id: str, store: Store, session: SnapshotSessionManager) -> Agent:
    def show_progress(event: BeforeToolCallEvent) -> None:
        if event.tool_use["name"] in PROGRESS:
            store.update(trip_id, progress=PROGRESS[event.tool_use["name"]])

    currency = (store.get(trip_id) or {}).get("currency", "NOK")

    def the_trip(context) -> str:
        trip = context.agent.state.get("trip")
        # The app puts this in the latest user message, which after a tool call is the tool's result. Saying where
        # it comes from keeps the model from reading it as the user talking, as in "I see you haven't picked yet".
        return (
            "<from_the_app>Not a message from the user. The date and the trip file, as they are now.\n"
            f"<today>{today()}</today>\n<currency>{currency}</currency>\n<trip>{json.dumps(trip, ensure_ascii=False) if trip else 'No trip yet.'}</trip></from_the_app>"
        )

    return Agent(
        model=trip_model(),
        system_prompt=SYSTEM_PROMPT,
        tools=[
            travel("search_flights", "search_hotels", "hotel_prices"),
            start_trip,
            choose_flight,
            choose_hotel,
            offer_options,
            typical_weather,
            check_forecast,
            plan_days,
            wikivoyage,
            transit_route,
        ],
        session_manager=session,
        # A long turn with searches and cards is twenty messages or more, so keep room for a few turns. Large
        # search results are cut down first. What has to last, like the dates and what the user likes, is in the trip.
        conversation_manager=SlidingWindowConversationManager(window_size=80, should_truncate_results=True),
        # Only on the user's own messages. On every model call, it landed in tool results too, which hold no words
        # from the user, and the model answered "your message came through empty".
        plugins=[ContextInjector(the_trip, trigger="userTurn")],
        hooks=[show_progress, remember_searches],
        interventions=[
            KeepBookings(),
            SearchLimit(store, int(os.environ.get("SEARCHES_PER_TRIP", "8")), int(os.environ.get("SEARCHES_PER_DAY", "8"))),
        ],
        callback_handler=None,
    )


def more_flights(event: dict) -> str:
    """A button on the flight cards, written out as what the user would have typed."""
    leg = "going out" if event["leg"] == "outbound" else "coming home"
    if event["when"] == "same":
        return (f"Show me other flights {leg} on {event['date']}, as cards, from the flights you already found that day. "
                "If there are none left, say so, and offer to search the day before or after. Don't search the same day again.")
    day = date.fromisoformat(event["date"]) + timedelta(days=-1 if event["when"] == "earlier" else 1)
    return (f"Search flights {leg} on {day.isoformat()} too, and show me the best ones as cards. "
            "If that day changes the hotel nights, say so, but don't change the hotel yourself.")


# The buttons above the message box, written out as what the user would have typed.
ACTIONS = {
    "plan": ("Write the day plan again now with plan_days, even if there is one: for the trip as it is now, the weather we "
             "know and what I like. Things I haven't booked yet can still change."),
    "forecast": "Check the forecast for my dates, and change the day plan if it needs to.",
    "hotels": "Find hotels for the dates of the flights I picked, and show me the best ones as cards.",
}


def run(store: Store, trip_id: str, event: dict) -> None:
    """Runs one event. The api has set the trip to working already, and this sets it back to idle, or failed."""
    item = store.get(trip_id) or {}
    messages = item.get("messages", [])
    session = SnapshotSessionManager(trip_id, storage=session_storage())
    agent = build_agent(trip_id, store, session)
    try:
        if event["kind"] in ("message", "more", "action"):
            offered_before = len(agent.state.get("offers") or [])
            text = {"message": lambda: event["text"], "more": lambda: more_flights(event), "action": lambda: ACTIONS[event["action"]]}[event["kind"]]()
            result = agent(text)
            # The cards the agent offered in this turn go under its answer on the page.
            offered = [offer["id"] for offer in (agent.state.get("offers") or [])[offered_before:]]
            # Only the last text block reaches the page, and that sometimes starts with a rule meant to divide it from the text before.
            reply = re.sub(r"^(\s*-{3,}\s*\n)+|(\n\s*-{3,}\s*)+$", "", str(result).strip()).strip()
            messages.append({"role": "agent", "text": reply, "at": now(), "offers": offered})
        elif event["kind"] == "choose":
            # A click on a card. No model call: the page tells the trip tools directly, like the model would.
            # The call goes in the conversation, so the agent sees the pick on its next turn.
            offers = agent.state.get("offers") or []
            offer = next(o for o in offers if o["id"] == event["offer_id"])
            card = next(c for c in offer["cards"] if c["id"] == event["card_id"])
            if offer["kind"] == "flight":
                date, numbers = card["id"].split("|")
                answer = agent.tool.choose_flight(leg=offer["leg"], flight_numbers=numbers.split("+"), date=date, record_direct_tool_call=True)
            else:
                answer = agent.tool.choose_hotel(property_token=card["id"], record_direct_tool_call=True)
            text = answer["content"][0]["text"] if answer.get("content") else ""
            if answer["status"] != "success" or not text.startswith("{"):
                raise ValueError(text or "That pick didn't work.")
            offer["picked"] = card["id"]
            agent.state.set("offers", offers)
            messages.append({"role": "user", "text": f"Picked {card['title']}, {card['subtitle'].split(', ')[0]}", "at": now()})
        elif event["kind"] == "booked":
            mark_booked(agent, event["part"], event.get("paid"), event.get("currency"))
            messages.append({"role": "user", "text": f"Booked the {event['part']}", "at": now()})
        elif event["kind"] == "unbooked":
            trip = get_trip(agent)
            trip.get("booked", {}).pop(event["part"], None)
            save_trip(agent, trip, f"The user cancelled the booking of the {event['part']}")
            messages.append({"role": "user", "text": f"Cancelled the booking of the {event['part']}", "at": now()})
        store.update(
            trip_id,
            status="idle",
            progress=None,
            messages=messages,
            trip=agent.state.get("trip"),
            offers=(agent.state.get("offers") or [])[-6:],
            error=None,
            updated_at=now(),
        )
    except Exception as error:
        store.update(trip_id, status="idle", progress=None, error=str(error)[:300], updated_at=now())
        raise
    finally:
        # The session manager saves after a model turn. A click or a booking has none, so we save it ourselves.
        if event["kind"] not in ("message", "more", "action"):
            session.sync_agent(agent)
        agent.cleanup()  # stops the travel server
