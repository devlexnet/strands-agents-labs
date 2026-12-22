"""The trip team from lab 17: three specialists and a planner, in a graph."""

import json
from pathlib import Path

from pydantic import BaseModel, Field
from strands import Agent
from strands.hooks import BeforeToolCallEvent
from strands.multiagent import GraphBuilder
from strands.multiagent.graph import Graph, GraphState
from strands.vended_plugins.context_injector import ContextInjector
from strands.vended_plugins.skills import AgentSkills
from strands.vended_tools.read import read

from trip_tools import (
    convert_currency,
    get_forecast,
    today,
    transit_route,
    travel,
    wikivoyage,
)

# Each agent gets the whole trip as its task, so each one is told to do only its own part.
TRUST = "Every price, time and place comes from a tool, with its source and when it was fetched. Never guess one. If a tool has no answer, say so."


def show_call(event: BeforeToolCallEvent) -> None:
    print(
        f"[{event.agent.name}] {event.tool_use['name']}({json.dumps(event.tool_use['input'], ensure_ascii=False)[:120]})"
    )


def knows_the_date() -> ContextInjector:
    return ContextInjector(
        lambda context: f"<today>{today()}</today>", trigger="everyTurn"
    )


# The planner gets the three reports, and gives back a plan we can use in code.
class Flight(BaseModel):
    summary: str = Field(description="Airline, flight numbers and times, both ways")
    price: float
    currency: str
    booking_urls: list[str] = Field(description="One link per ticket")
    fetched_at: str


class Hotel(BaseModel):
    name: str
    price_per_night: float
    nights: int
    total: float
    currency: str
    url: str
    fetched_at: str


class Day(BaseModel):
    date: str = Field(description="YYYY-MM-DD")
    plan: list[str] = Field(
        description="What to do, in order, with prices where the guide listed them"
    )
    weather: str | None = Field(
        description="The forecast for the day, or null if there is no forecast for it yet"
    )


class TripPlan(BaseModel):
    city: str
    dates: str
    flight: Flight
    hotel: Hotel
    airport_transfer: str
    days: list[Day]
    total_cost: float = Field(description="Flight plus hotel, in the budget's currency")
    budget: float
    budget_currency: str
    within_budget: bool
    sources: list[str]


def all_reports_in(state: GraphState) -> bool:
    """An edge lets the planner start as soon as one report is in. This makes it wait for all three."""
    done = {node.node_id for node in state.completed_nodes}
    return {"flights", "hotels", "guide"} <= done


def build_team() -> Graph:
    """Build the agents inside a function, so they pick up the tracer we set up first."""
    # Three specialists. Each one has only the tools for its own job.
    flights = Agent(
        name="flights",
        description="Finds flights with Google Flights.",
        system_prompt=f"You find flights, nothing else. Others in the team find hotels and plan the days. Report the three cheapest flights each way with price, times, flight numbers and the Google Flights link. {TRUST}",
        tools=[travel("search_flights")],
        hooks=[show_call],
        plugins=[knows_the_date()],
        callback_handler=None,
    )

    hotel_finder = Agent(
        name="hotels",
        description="Finds hotels and their prices per night.",
        system_prompt=f"You find hotels, nothing else. Others in the team find flights and plan the days. Report the three best hotels for the budget with price per night, rating and website. Compare booking sites only for your top pick. {TRUST}",
        tools=[travel("search_hotels", "hotel_prices")],
        hooks=[show_call],
        plugins=[knows_the_date()],
        callback_handler=None,
    )

    guide = Agent(
        name="guide",
        description="Plans the days in the city, and the way from the airport.",
        system_prompt=f"You plan what to do in the city each day, and how to get between the airport and the city centre, nothing else. Others in the team find flights and hotels. Use your skills. {TRUST}",
        tools=[wikivoyage, transit_route, get_forecast, read],
        hooks=[show_call],
        plugins=[
            AgentSkills(skills=str(Path(__file__).parent / "skills")),
            knows_the_date(),
        ],
        callback_handler=None,
    )

    planner = Agent(
        name="planner",
        description="Puts the trip together.",
        system_prompt=(
            "You put a trip together from the reports of a flight finder, a hotel finder and a city guide. "
            "Pick one flight and one hotel that fit the budget together. Convert prices into the budget's currency "
            "with convert_currency, and don't do the rate in your head. Use only what the reports say. If something is missing, say so."
        ),
        tools=[convert_currency],
        hooks=[show_call],
        structured_output_model=TripPlan,
        callback_handler=None,
    )

    builder = GraphBuilder()
    for agent in (flights, hotel_finder, guide, planner):
        builder.add_node(agent, agent.name)
    builder.set_entry_point("flights")
    builder.set_entry_point("hotels")
    builder.add_edge("flights", "guide")

    for specialist in ("flights", "hotels", "guide"):
        builder.add_edge(specialist, "planner", condition=all_reports_in)
    return builder.build()
