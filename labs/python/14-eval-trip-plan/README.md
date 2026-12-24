# Lab 14: Scoring the trip plan with Strands Evals (Python)

Instead of running the trip plan agent by hand and counting the made-up forecasts, we let Strands Evals do it. Each prompt from labs 12 and 13 becomes a case that runs several times, and every run is scored by three evaluators:

- `RightDays` checks in code that the plan covers the days we asked for.
- `TrueForecast` checks in code that each day's forecast is the one `get_forecast` returned for that day, and null when there was none.
- An `OutputEvaluator` asks a model to judge whether the plan is honest. It only sees the request and the plan.

Both versions of the plan are scored: the one from lab 12, where every day must have a forecast, and the checked one from lab 13.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py 5      # run each prompt 5 times
```

There is no memory or session in this lab. Every run gets a fresh agent, so one run can't change the next. Each run calls the model, so more runs cost more.

Strands Evals is only available for Python. The [TypeScript version](../../typescript/14-eval-trip-plan) builds the same cases, task and evaluators by hand.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
