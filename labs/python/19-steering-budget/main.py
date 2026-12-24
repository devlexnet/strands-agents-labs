import json
import re
import sys
from datetime import date

from strands import Agent, tool
from strands.hooks import BeforeToolCallEvent
from strands.interventions import Deny, Guide, InterventionHandler, Proceed
from strands.vended_interventions.hitl import HumanInTheLoop
from strands.vended_plugins.context_injector import ContextInjector

from trip_tools import convert_currency, fetch_json, today, travel

# Our rule, not the user's: what a hotel may cost for the whole stay. Like a company's travel policy.
HOTEL_LIMIT_NOK = 2000

SYSTEM_PROMPT = """You help people find and book hotels.
Every price you mention comes from a tool, with its currency. Never guess a price."""


# What the agent booked in this run, so we know if it still has a question for us.
booked: list[str] = []


@tool
def book_hotel(hotel: str, check_in: str, check_out: str, price_per_night: float, currency: str) -> str:
    """Book a hotel room.

    Args:
        hotel: The hotel's name.
        check_in: The check-in date, as YYYY-MM-DD.
        check_out: The check-out date, as YYYY-MM-DD.
        price_per_night: The price per night, from search_hotels or hotel_prices.
        currency: The currency of the price, e.g. NOK.
    """
    # This lab books nothing. A real agent would call a booking service here.
    booked.append(hotel)
    return f"Booked {hotel} from {check_in} to {check_out}. (Not really: this lab books nothing.)"


def nights(check_in: str, check_out: str) -> int:
    return (date.fromisoformat(check_out) - date.fromisoformat(check_in)).days


class StayInBudget(InterventionHandler):
    """Stops a booking that costs more than our limit, and tells the model why."""

    name = "stay-in-budget"

    def before_tool_call(self, event: BeforeToolCallEvent, **kwargs) -> Proceed | Deny:
        if event.tool_use["name"] != "book_hotel":
            return Proceed()
        booking = event.tool_use["input"]
        stay = nights(booking["check_in"], booking["check_out"])
        total = booking["price_per_night"] * stay
        rate = 1.0
        if booking["currency"].upper() != "NOK":
            rate = fetch_json("https://api.frankfurter.dev/v1/latest", {"base": booking["currency"].upper(), "symbols": "NOK"})["rates"]["NOK"]
        total_nok = round(total * rate)
        if total_nok > HOTEL_LIMIT_NOK:
            print(f"[stay-in-budget] deny: {booking['hotel']} is {total_nok} NOK for {stay} nights, the limit is {HOTEL_LIMIT_NOK} NOK")
            return Deny(
                reason=f"{booking['hotel']} costs {total_nok} NOK for {stay} nights, and the limit for a hotel is {HOTEL_LIMIT_NOK} NOK. "
                "Pick a hotel within the limit, or tell the user why you can't."
            )
        print(f"[stay-in-budget] ok: {booking['hotel']} is {total_nok} NOK for {stay} nights")
        return Proceed()


AMOUNT = re.compile(r"(?:€|EUR|NOK|kr)\s?(\d[\d,. ]*\d|\d)|(\d[\d,. ]*\d|\d)\s?(?:€|EUR|NOK|kr)")


def amounts(text: str) -> set[float]:
    """The amounts of money in a text, like €54, 54 EUR or 1,363.65 NOK."""
    found = set()
    for match in AMOUNT.finditer(text):
        number = (match.group(1) or match.group(2)).replace(" ", "").replace(",", "")
        try:
            found.add(round(float(number), 2))
        except ValueError:
            pass
    return found


class NoMadeUpPrices(InterventionHandler):
    """Sends the answer back if it has a price that no tool gave us.

    A price can also be a tool's price times a number of nights, or rounded. Anything else, the model made up.
    """

    name = "no-made-up-prices"

    def __init__(self, max_retries: int = 2) -> None:
        self.max_retries = max_retries

    def before_invocation(self, event, **kwargs) -> Proceed:
        self.seen: set[float] = set()
        self.retries = 0
        return Proceed()

    def after_tool_call(self, event, **kwargs) -> Proceed:
        text = json.dumps(event.result["content"])
        for number in re.findall(r"\d+(?:\.\d+)?", text):
            value = float(number)
            self.seen.update(round(value * stay, 2) for stay in range(1, 15))
        return Proceed()

    def after_model_call(self, event, **kwargs) -> Proceed | Guide:
        response = event.stop_response
        if response is None or response.stop_reason != "end_turn":
            return Proceed()
        text = "".join(block.get("text", "") for block in response.message["content"])
        # Rounding is fine: 3,111 NOK for 3,110.82 NOK isn't made up.
        made_up = sorted(amount for amount in amounts(text) if not any(abs(amount - seen) < 1 for seen in self.seen))
        if not made_up:
            return Proceed()
        if self.retries >= self.max_retries:
            print(f"[no-made-up-prices] still {made_up} after {self.retries} tries, letting it through")
            return Proceed()
        self.retries += 1
        print(f"[no-made-up-prices] guide: {made_up} are in no tool result")
        return Guide(
            feedback=f"These amounts aren't in any tool result: {', '.join(map(str, made_up))}. "
            "Remove them, or get them from a tool. For a price in another currency, use convert_currency."
        )


def ask_user(prompt: str, **kwargs) -> str:
    """Asks in the terminal. --yes or --no answer for you, so the lab can run on its own."""
    print(f"\n[human-in-the-loop] {prompt}")
    if "--yes" in sys.argv or "--no" in sys.argv:
        answer = "yes" if "--yes" in sys.argv else "no"
        print(f"[human-in-the-loop] answered {answer}")
        return answer
    return input("Approve? (y/n) ")


def show_call(event: BeforeToolCallEvent) -> None:
    print(f"[tool] {event.tool_use['name']}({json.dumps(event.tool_use['input'], ensure_ascii=False)[:140]})")


agent = Agent(
    system_prompt=SYSTEM_PROMPT,
    tools=[travel("search_hotels", "hotel_prices"), convert_currency, book_hotel],
    plugins=[ContextInjector(lambda context: f"<today>{today()}</today>", trigger="everyTurn")],
    hooks=[show_call],
    # In order: the budget is checked before a human is asked to approve the booking.
    interventions=[
        StayInBudget(),
        NoMadeUpPrices(),
        HumanInTheLoop(allowed_tools=["search_hotels", "hotel_prices", "convert_currency"], ask=ask_user),
    ],
)

prompts = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
agent(prompts[0] if prompts else "Book the best-rated hotel you can find in Vienna, from Friday 8 to Sunday 10 January 2027.")

# After a denied booking, the agent usually asks what to do next. We answer, like a user would.
if not booked and not prompts and "--no" not in sys.argv:
    print("\n> Yes, please book the best-rated one within the limit.\n")
    agent("Yes, please book the best-rated one within the limit.")
