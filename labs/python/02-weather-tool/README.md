# Lab 02: Weather tool (Python)

Gives the agent from lab 01 a tool, `get_weather`, that fetches the current weather from the free [Open-Meteo](https://open-meteo.com) API (no API key needed).

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py                                  # default prompt: the weather in Lisbon right now
python main.py "Should I wear shorts in Lisbon today?"
```

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
