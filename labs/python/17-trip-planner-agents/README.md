# Lab 17: A team of agents plans the trip (Python)

Four agents in a graph, each with only the tools for its own job:

- `flights`: searches Kiwi.com's MCP server, with the hook from lab 15 that cuts the answer down to the five cheapest flights. It can only use `search-flight`, because the server also has a tool that sends feedback to Kiwi.
- `hotels`: the hotels MCP server from lab 15.
- `guide`: Wikivoyage, Transitous, the forecast and the skills from lab 16.
- `planner`: gets the three reports, converts prices with `convert_currency` (Frankfurter, the European Central Bank's rates), and returns a `TripPlan` as structured output. It's saved to `trip-plan.json`.

`flights` and `hotels` start at the same time. The guide waits for the flights, so it knows when you land. In Python, a node starts as soon as one of the nodes with an edge into it is done. The `all_reports_in` condition on the planner's edges makes it wait for all three. Run with `--no-wait` to see the planner run twice.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py
python main.py --parallel   # the guide starts without knowing when the flights land
python main.py --no-wait    # the planner starts as soon as the first report is in
```

The shared tools are in `trip_tools.py`. At the end, each specialist's report is printed, then the time and tokens per agent, then the plan.

The same lab in [TypeScript](../../typescript/17-trip-planner-agents).

Flights come from [Kiwi.com](https://www.kiwi.com). Hotels come from [Xotelo](https://xotelo.com), an unofficial, free API built on TripAdvisor data. Places and prices come from [Wikivoyage](https://en.wikivoyage.org) (CC BY-SA). Routes come from [Transitous](https://transitous.org/sources/), a free community service: please keep the number of runs low. None of them needs a key.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
