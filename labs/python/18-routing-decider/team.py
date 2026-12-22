"""The trip team from lab 17. Each function makes a fresh agent, on the model it's given."""

import json
from collections.abc import Callable
from pathlib import Path

from pydantic import BaseModel, Field
from strands import Agent
from strands.hooks import BeforeToolCallEvent
from strands.models import Model
from strands.multiagent import GraphBuilder
from strands.multiagent.graph import Graph, GraphState
from strands.vended_plugins.context_injector import ContextInjector
from strands.vended_plugins.skills import AgentSkills
from strands.vended_tools.read import read

from trip_tools import convert_currency, get_forecast, today, transit_route, travel, wikivoyage

TRUST = "Every price, time and place comes from a tool, with its source and when it was fetched. Never guess one. If a tool has no answer, say so."


def show_call(event: BeforeToolCallEvent) -> None:
    print(f"  [{event.agent.name}] {event.tool_use['name']}({json.dumps(event.tool_use['input'], ensure_ascii=False)[:100]})")


def knows_the_date() -> ContextInjector:
    return ContextInjector(lambda context: f"<today>{today()}</today>", trigger="everyTurn")


def flights(model: Model) -> Agent:
    return Agent(
        name="flights",
        model=model,
        system_prompt=f"You find flights, nothing else. Others in the team find hotels and plan the days. Report the three cheapest flights each way with price, times, flight numbers and the Google Flights link. {TRUST}",
        tools=[travel("search_flights")],
        hooks=[show_call],
        plugins=[knows_the_date()],
        callback_handler=None,
    )


def hotel_finder(model: Model) -> Agent:
    return Agent(
        name="hotels",
        model=model,
        system_prompt=f"You find hotels, nothing else. Others in the team find flights and plan the days. Report the three best hotels for the budget with price per night, rating and website. Compare booking sites only for your top pick. {TRUST}",
        tools=[travel("search_hotels", "hotel_prices")],
        hooks=[show_call],
        plugins=[knows_the_date()],
        callback_handler=None,
    )


def guide(model: Model) -> Agent:
    return Agent(
        name="guide",
        model=model,
        system_prompt=f"You plan what to do in the city each day, and how to get between the airport and the city centre, nothing else. Others in the team find flights and hotels. Use your skills. {TRUST}",
        tools=[wikivoyage, transit_route, get_forecast, read],
        hooks=[show_call],
        plugins=[AgentSkills(skills=str(Path(__file__).parent / "skills")), knows_the_date()],
        callback_handler=None,
    )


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
    plan: list[str] = Field(description="What to do, in order, with prices where the guide listed them")
    weather: str | None = Field(description="The forecast for the day, or null if there is no forecast for it yet")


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


def planner(model: Model) -> Agent:
    return Agent(
        name="planner",
        model=model,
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


def all_reports_in(state: GraphState) -> bool:
    done = {node.node_id for node in state.completed_nodes}
    return {"flights", "hotels", "guide"} <= done


def whole_team(model_for: Callable[[str], Model]) -> Graph:
    """model_for gives each member its own model, by name."""
    builder = GraphBuilder()
    for make, name in ((flights, "flights"), (hotel_finder, "hotels"), (guide, "guide"), (planner, "planner")):
        agent = make(model_for(name))
        builder.add_node(agent, agent.name)
    builder.set_entry_point("flights")
    builder.set_entry_point("hotels")
    builder.add_edge("flights", "guide")
    for specialist in ("flights", "hotels", "guide"):
        builder.add_edge(specialist, "planner", condition=all_reports_in)
    return builder.build()
