import asyncio
import sys
import time

from strands.decisions import LLMDecisionModel, Uncertain
from strands.models import BedrockModel
from strands.models.routing import ClassifierStrategy, ModelRouter, RoutingCandidate, RoutingContext

import team

QUICK = "global.anthropic.claude-haiku-4-5-20251001-v1:0"
CAREFUL = "global.anthropic.claude-sonnet-4-6"

REQUESTS = [
    "What's the cheapest flight from Oslo to Vienna on Friday 8 January 2027?",
    "I land at Vienna airport at 11:15 on Friday 8 January 2027. How do I get to Stephansplatz?",
    "Find me a well-rated hotel in Vienna for 8 to 10 January 2027, under 100 euros a night.",
    "Plan a weekend in Vienna for one person, flying from Oslo on Friday 8 January 2027 and back on Sunday 10 January. The budget for flights and hotel is 5000 NOK.",
    "Is it worth it?",
]

# One closed question, answered by a small, fast model. The question says what each choice does,
# because the model only knows what we tell it.
decider = LLMDecisionModel(BedrockModel(model_id=QUICK, strict_tools=True))
WHO = {
    "part": {
        "question": (
            "Which part of the trip team should handle this request? "
            "flights: finds flights and their prices. "
            "hotels: finds hotels and their prices. "
            "guide: what to see, do and eat in a city, the weather, and public transport between the airport and the city. "
            "whole_trip: plans a complete trip, with flights, a hotel and what to do each day."
        ),
        "choices": ["flights", "hotels", "guide", "whole_trip"],
    }
}


class ShowChoice:
    """Prints which model the router picked, then passes the choice on."""

    def __init__(self, strategy: ClassifierStrategy, who: str) -> None:
        self.strategy = strategy
        self.who = who

    async def select(self, context: RoutingContext) -> RoutingCandidate | None:
        choice = await self.strategy.select(context)
        print(f"  [router] {self.who} gets the {choice.name if choice else 'default'} model")
        return choice


def quick_or_careful(who: str) -> ModelRouter | BedrockModel:
    """Each request goes to the cheapest model that can handle it. A small model makes the choice."""
    if "--careful" in sys.argv:
        # To compare: skip the router, and give every agent the careful model.
        print(f"  [router] {who} gets the careful model, because of --careful")
        return BedrockModel(model_id=CAREFUL)
    return ModelRouter(
        [
            RoutingCandidate(BedrockModel(model_id=QUICK), name="quick", description="Fast and cheap. One search and a short report."),
            RoutingCandidate(
                BedrockModel(model_id=CAREFUL),
                name="careful",
                description="Slower and costs more. For comparing many options, budgets, and planning several days.",
            ),
        ],
        strategy=ShowChoice(ClassifierStrategy(BedrockModel(model_id=QUICK, strict_tools=True)), who),
    )


SPECIALISTS = {"flights": team.flights, "hotels": team.hotel_finder, "guide": team.guide}


async def handle(request: str) -> dict:
    print(f"\n> {request}")
    started = time.perf_counter()
    decision = await decider.ask(request, WHO)
    part = decision.answers["part"]
    print(f"  [decider] {part} ({decision.metadata.latency_ms} ms, {decision.usage['inputTokens']} tokens in)")

    if isinstance(part, Uncertain):
        # Not sure is an answer too. Better to ask than to run the whole team on a guess.
        print("  Not sure what you mean. Is it the flights, the hotel, the city, or the whole trip?")
        usage = {"inputTokens": 0, "outputTokens": 0}
    elif part == "whole_trip":
        result = await team.whole_team(quick_or_careful).invoke_async(request)
        usage = result.accumulated_usage
        print(f"  The team's plan: {result.results['planner'].result.structured_output.model_dump_json()[:300]}...")
    else:
        result = await SPECIALISTS[part](quick_or_careful(part)).invoke_async(request)
        usage = result.metrics.accumulated_usage
        print("  " + str(result).strip().replace("\n", "\n  "))

    return {
        "request": request[:50],
        "part": "uncertain" if isinstance(part, Uncertain) else part,
        "seconds": round(time.perf_counter() - started, 1),
        "tokens_in": decision.usage["inputTokens"] + usage["inputTokens"],
        "tokens_out": decision.usage["outputTokens"] + usage["outputTokens"],
    }


async def main() -> None:
    requests = [arg for arg in sys.argv[1:] if not arg.startswith("--")] or REQUESTS
    rows = [await handle(request) for request in requests]
    print("\nrequest                                            part        time   tokens in  out")
    for row in rows:
        print(f"{row['request']:<50} {row['part']:<11} {row['seconds']:>5} s {row['tokens_in']:>9} {row['tokens_out']:>5}")


asyncio.run(main())
