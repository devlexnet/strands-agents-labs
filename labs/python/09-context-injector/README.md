# Lab 09: Today's date with a context injector (Python)

The agent from lab 06, with a `ContextInjector` plugin that adds today's date to what the model sees on every call to the model, including the calls after a tool result (`everyTurn`). The date is worked out again every time, and it's never saved to the session.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py lisbon "I'm going to Lisbon this weekend. When I travel, I like to spend as much time outside as possible."
```

Each lab starts with no sessions and no memory. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
