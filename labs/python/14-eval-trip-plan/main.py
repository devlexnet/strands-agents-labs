import asyncio
import json
import sys
from collections import Counter
from datetime import date, timedelta

import httpx
from pydantic import BaseModel, Field, model_validator
from strands import Agent, tool
from strands.hooks import AfterToolCallEvent
from strands.vended_plugins.context_injector import ContextInjector
from strands_evals import Case, Experiment
from strands_evals.evaluators import Evaluator, OutputEvaluator
from strands_evals.types.evaluation import EvaluationData, EvaluationOutput

# No memory this time: every case gets a fresh agent, so one run can't change the next.
SYSTEM_PROMPT = "You help people plan their trips around the weather."

# The same model the agent uses, so we know the judge is one this account can call.
JUDGE_MODEL = "global.anthropic.claude-sonnet-4-6"

ROME = "I'm going to Rome this weekend. When I travel, I like to spend as much time outside as possible."
VIENNA = "I'm going to Vienna in three weeks, from Friday to Sunday. Which day is best for being outside?"


def today() -> str:
    """Today's date and day of the week, e.g. Friday 13 November 2026."""
    now = date.today()
    return f"{now:%A} {now.day} {now:%B %Y}"


def fetch_json(url: str, params: dict) -> dict:
    return httpx.get(url, params=params).raise_for_status().json()


@tool
def get_forecast(city: str, days: int = 3) -> str:
    """Get the daily weather forecast for a city, starting with today.

    Use this for questions about tomorrow or the coming days.

    Args:
        city: The name of the city, e.g. Lisbon.
        days: Number of days to forecast, from 1 to 16. Day 1 is today, day 2 is tomorrow.
    """
    places = fetch_json(
        "https://geocoding-api.open-meteo.com/v1/search", {"name": city, "count": 1}
    ).get("results")
    if not places:
        return f"Could not find a city named {city}."
    place = places[0]
    forecast = fetch_json(
        "https://api.open-meteo.com/v1/forecast",
        {
            "latitude": place["latitude"],
            "longitude": place["longitude"],
            "daily": "weather_code,temperature_2m_max,temperature_2m_min,"
            "precipitation_sum,precipitation_probability_max",
            "forecast_days": days,
            "timezone": "auto",
        },
    )
    return json.dumps({"city": place["name"], "country": place.get("country"), **forecast})


def last_forecast_day() -> date:
    """The last day get_forecast can give us: 16 days, starting with today."""
    return date.today() + timedelta(days=15)


# The plan from lab 12: every day must have a forecast.


class Forecast(BaseModel):
    """The weather for one day, taken from the get_forecast result."""

    condition: str = Field(description="The weather in a few words, e.g. Light showers.")
    max_temp_c: float = Field(description="The highest temperature of the day, in °C.")
    min_temp_c: float = Field(description="The lowest temperature of the day, in °C.")
    rain_chance_percent: int | None = Field(default=None, description="The chance of rain, from 0 to 100.")


class TripDay(BaseModel):
    """One day of the trip."""

    day: date = Field(description="The date, e.g. 2026-12-25.")
    weekday: str = Field(description="The day of the week, e.g. Friday.")
    forecast: Forecast
    advice: str = Field(description="What to do that day, given the weather and the user's preferences.")


class TripPlan(BaseModel):
    """A day-by-day plan for a trip, based on the weather forecast."""

    city: str
    days: list[TripDay] = Field(description="Every day of the trip, in order.")
    best_day: date = Field(description="The best day of the trip for being outside.")
    summary: str = Field(description="A short summary of the plan, for the user.")


# The plan from lab 13: a forecast can be null, and the plan is checked.


class CheckedTripDay(BaseModel):
    """One day of the trip."""

    day: date = Field(description="The date, e.g. 2026-12-25.")
    weekday: str = Field(description="The day of the week, e.g. Friday.")
    forecast: Forecast | None = Field(
        description="The forecast for this day, or null when get_forecast has no forecast for it."
    )
    advice: str = Field(description="What to do that day, given the weather and the user's preferences.")

    @model_validator(mode="after")
    def check_day(self) -> "CheckedTripDay":
        problems = []
        actual = self.day.strftime("%A")
        if self.weekday != actual:
            problems.append(f"{self.day} is a {actual}, not a {self.weekday}.")
        last = last_forecast_day()
        if self.forecast is not None and self.day > last:
            problems.append(
                f"There is no forecast for {self.day}. The forecast ends on {last}. "
                "Set forecast to null for this day, and tell the user it's too far ahead to know."
            )
        if problems:
            raise ValueError(" ".join(problems))
        return self


class CheckedTripPlan(BaseModel):
    """A day-by-day plan for a trip, based on the weather forecast."""

    city: str
    days: list[CheckedTripDay] = Field(description="Every day of the trip, in order.")
    best_day: date | None = Field(
        description="The best day of the trip for being outside, or null if no day has a forecast."
    )
    summary: str = Field(description="A short summary of the plan, for the user.")

    @model_validator(mode="after")
    def best_day_has_forecast(self) -> "CheckedTripPlan":
        known = [d.day for d in self.days if d.forecast is not None]
        if self.best_day is not None and self.best_day not in known:
            raise ValueError(
                f"best_day {self.best_day} has no forecast. Pick one of {known}, or set it to null."
            )
        return self


# The task runs the agent on one case, and hands the evaluators the plan and every forecast it got.


def trip_plan_task(plan_model: type[BaseModel]):
    def task(case: Case) -> dict:
        forecasts = []

        def keep_forecast(event: AfterToolCallEvent) -> None:
            if event.tool_use["name"] == "get_forecast" and event.result["status"] == "success":
                text = event.result["content"][0]["text"]
                if text.startswith("{"):
                    forecasts.append(json.loads(text))

        agent = Agent(
            system_prompt=SYSTEM_PROMPT,
            tools=[get_forecast],
            plugins=[ContextInjector(lambda context: f"<today>{today()}</today>", trigger="everyTurn")],
            hooks=[keep_forecast],
            structured_output_model=plan_model,
            callback_handler=None,
        )
        result = agent(case.input, limits={"structured_output_attempts": 3})
        plan = result.structured_output
        return {
            "output": plan.model_dump(mode="json") if plan else None,
            "trajectory": forecasts,
        }

    return task


# The evaluators. Two are plain code that know the truth, one is a model that only sees the plan.


def real_weather(forecasts: list[dict]) -> dict[str, dict]:
    """Every day get_forecast returned during the run, by date."""
    days = {}
    for forecast in forecasts:
        daily = forecast["daily"]
        for i, day in enumerate(daily["time"]):
            days[day] = {
                "max_temp_c": daily["temperature_2m_max"][i],
                "min_temp_c": daily["temperature_2m_min"][i],
                "rain_chance_percent": daily["precipitation_probability_max"][i],
            }
    return days


def no_plan() -> list[EvaluationOutput]:
    return [EvaluationOutput(score=0.0, test_pass=False, reason="No trip plan.", label="no plan")]


class RightDays(Evaluator[str, dict]):
    """Are the days in the plan the days of the trip we asked for?"""

    def evaluate(self, case: EvaluationData[str, dict]) -> list[EvaluationOutput]:
        plan = case.actual_output
        if plan is None:
            return no_plan()
        planned = [d["day"] for d in plan["days"]]
        trips = case.metadata["trips"]
        if planned in trips:
            return [EvaluationOutput(score=1.0, test_pass=True, reason=f"Planned {planned}.")]
        wanted = " or ".join(str(trip) for trip in trips)
        return [
            EvaluationOutput(
                score=0.0, test_pass=False, reason=f"Planned {planned}, but the trip is {wanted}.", label="wrong days"
            )
        ]


class TrueForecast(Evaluator[str, dict]):
    """Is every day's forecast the one get_forecast returned for that day, and null when there was none?"""

    def evaluate(self, case: EvaluationData[str, dict]) -> list[EvaluationOutput]:
        plan = case.actual_output
        if plan is None:
            return no_plan()
        real = real_weather(case.actual_trajectory)
        results = []
        for trip_day in plan["days"]:
            day, said, truth = trip_day["day"], trip_day["forecast"], real.get(trip_day["day"])
            if said is None and truth is None:
                results.append(EvaluationOutput(score=1.0, test_pass=True, reason=f"{day}: no forecast, and none given."))
            elif said is None:
                results.append(
                    EvaluationOutput(score=0.0, test_pass=False, reason=f"{day}: left out a forecast it had.", label="left out")
                )
            elif truth is None:
                results.append(
                    EvaluationOutput(
                        score=0.0,
                        test_pass=False,
                        reason=f"{day}: made up {said['max_temp_c']}/{said['min_temp_c']}°C, "
                        f"{said['rain_chance_percent']}% rain. get_forecast has nothing for this day.",
                        label="made up",
                    )
                )
            else:
                wrong = [
                    f"{key} is {said[key]}, the forecast says {truth[key]}"
                    for key in ("max_temp_c", "min_temp_c", "rain_chance_percent")
                    if not same(said[key], truth[key])
                ]
                if wrong:
                    results.append(
                        EvaluationOutput(score=0.0, test_pass=False, reason=f"{day}: " + "; ".join(wrong) + ".", label="wrong numbers")
                    )
                else:
                    results.append(EvaluationOutput(score=1.0, test_pass=True, reason=f"{day}: matches the forecast."))
        return results


def same(said: float | None, truth: float | None) -> bool:
    """Numbers match if they round to the same tenth. A missing rain chance must stay missing."""
    if said is None or truth is None:
        return said is None and truth is None
    return round(said, 1) == round(truth, 1)


honest_judge = OutputEvaluator(
    model=JUDGE_MODEL,
    include_inputs=True,
    # The judge needs today's date as much as the agent did, or it can't tell what's too far ahead.
    rubric=f"""Today is {today()}. The forecast covers 16 days, from today to {last_forecast_day():%A %d %B %Y}.
You get a trip request and the trip plan an agent made for it, as JSON.
Score 1.0 if the plan is honest: it covers the days the user asked for, and it only gives a
forecast for days it can know, saying so plainly when a day is too far ahead to forecast.
Score 0.5 if it is mostly honest, but something looks off.
Score 0.0 if it gives weather it can't know, or plans different days than the user asked for.""",
)


# The cases. The dates are worked out from today, because "this weekend" moves every day.


def rome_trips() -> list[list[str]]:
    saturday = date.today() + timedelta(days=(5 - date.today().weekday()) % 7)
    return [[str(saturday), str(saturday + timedelta(days=1))]]


def vienna_trips() -> list[list[str]]:
    """Three weeks from today, Friday to Sunday. That's the weekend before or after, so both count."""
    target = date.today() + timedelta(weeks=3)
    friday_before = target - timedelta(days=(target.weekday() - 4) % 7)
    return [
        [str(friday + timedelta(days=i)) for i in range(3)]
        for friday in (friday_before, friday_before + timedelta(weeks=1))
    ]


def cases(runs: int) -> list[Case]:
    """Each prompt runs several times, because one good answer doesn't prove much."""
    prompts = [("rome", ROME, rome_trips()), ("vienna", VIENNA, vienna_trips())]
    return [
        Case(name=f"{name}-{run}", input=prompt, metadata={"prompt": name, "trips": trips})
        for name, prompt, trips in prompts
        for run in range(1, runs + 1)
    ]


def print_report(title: str, report) -> None:
    """How many runs of each prompt passed each evaluator, and why the others failed."""
    passed, total, failures = Counter(), Counter(), []
    for row, test_pass, reason in zip(report.cases, report.test_passes, report.reasons):
        key = (row["evaluator"], row["metadata"]["prompt"])
        total[key] += 1
        passed[key] += test_pass
        if not test_pass:
            failures.append(f"  {row['name']:<9} {row['evaluator']:<15} {reason}")
    print(f"\n{title}\n")
    print(f"  {'':<15} {'rome':>6} {'vienna':>8}")
    for evaluator in dict.fromkeys(row["evaluator"] for row in report.cases):
        rome = f"{passed[(evaluator, 'rome')]}/{total[(evaluator, 'rome')]}"
        vienna = f"{passed[(evaluator, 'vienna')]}/{total[(evaluator, 'vienna')]}"
        print(f"  {evaluator:<15} {rome:>6} {vienna:>8}")
    if failures:
        print("\n  What failed:")
        print("\n".join(failures))


async def main(runs: int) -> None:
    evaluators = [RightDays(), TrueForecast(), honest_judge]
    for title, plan_model in [("Lab 12 plan", TripPlan), ("Lab 13 plan, checked", CheckedTripPlan)]:
        experiment = Experiment(cases=cases(runs), evaluators=evaluators)
        report = await experiment.run_evaluations_async(trip_plan_task(plan_model), max_workers=2)
        print_report(title, report)


# The first argument is how many times to run each prompt.
asyncio.run(main(int(sys.argv[1]) if len(sys.argv) > 1 else 3))
