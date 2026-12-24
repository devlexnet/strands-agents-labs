# Lab 13: Checking the trip plan before we accept it (Python)

The trip plan from lab 12, with two changes. A day's forecast can be empty, for days the forecast doesn't reach yet. And the plan is checked before we accept it: the weekday has to match the date, a day after the last forecast day can't have a forecast, and the best day has to be a day with a forecast. A plan that fails goes back to the model as a tool error, with a message that says what to fix. After three failed tries the agent stops.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py vienna "I'm going to Vienna in three weeks, from Friday to Sunday. Which day is best for being outside?"
```

Each lab starts with no sessions and no memory. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
