# Lab 12: A typed trip plan with structured output (Python)

The agent from lab 10, but it ends every run by filling in a `TripPlan`: the city, each day of the trip with its date, weekday, forecast and advice, the best day, and a summary. Strands gives the model the plan as a tool, checks what the model fills in against the schema, and hands it back to us as a typed object. Our code prints the plan, not the model.

Every day must have a forecast in this lab, on purpose. Lab 13 changes that.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py rome "I'm going to Rome this weekend. When I travel, I like to spend as much time outside as possible."
python main.py vienna "I'm going to Vienna in three weeks, from Friday to Sunday. Which day is best for being outside?"
```

Each lab starts with no sessions and no memory. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
