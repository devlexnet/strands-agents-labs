# Lab 03: Forecast tool (Python)

Adds a second tool, `get_forecast`, to the agent from lab 02. Both tools use the free [Open-Meteo](https://open-meteo.com) API (no API key needed).

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py                                  # default prompt: an umbrella for a weekend trip to Lisbon
python main.py "What is it like in Lisbon right now, and will it rain this weekend?"
```

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
