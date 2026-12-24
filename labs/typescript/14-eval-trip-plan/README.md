# Lab 14: Scoring the trip plan by hand (TypeScript)

Strands Evals is only available for Python, so this lab builds the same idea ourselves. Each prompt from labs 12 and 13 becomes a case that runs several times, a task runs a fresh agent on each case, and every run is scored by three evaluators:

- `RightDays` checks in code that the plan covers the days we asked for.
- `TrueForecast` checks in code that each day's forecast is the one `get_forecast` returned for that day, and null when there was none.
- `Judge` is a second agent that scores the plan against a rubric, with structured output. It only sees the request and the plan.

Both versions of the plan are scored: the one from lab 12, where every day must have a forecast, and the checked one from lab 13.

```bash
npm install
npm start -- 5      # run each prompt 5 times
```

There is no memory or session in this lab. Every run gets a fresh agent, so one run can't change the next. Each run calls the model, and the judge calls it once more, so more runs cost more.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
