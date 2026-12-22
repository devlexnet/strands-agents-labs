# Lab 16: City guides, airport transfers and packing lists as skills (Python)

The system prompt is one line. How to do each job lives in a skill in `skills/`, and the agent only loads a skill's instructions when a task needs it:

- `city-guide`: what to see, do and eat, fitted to the weather and the budget, from Wikivoyage.
- `airport-transfer`: public transport between the airport and the city, from Transitous.
- `packing-list`: what to pack, from the forecast and a list of basics in `references/basics.md`.

The agent has three tools of its own: `get_forecast` (Open-Meteo), `wikivoyage` and `transit_route`, plus the `read` tool that ships with Strands, for the skill's reference files. None of the services needs a key.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py
python main.py "I land in Rome at 10:40 on Saturday 9 January 2027 and stay two nights. What should I pack?"
```

The hooks print every tool call, so you can see which skills the agent loads, and which it leaves alone.

Places and prices come from [Wikivoyage](https://en.wikivoyage.org) (CC BY-SA). Routes come from [Transitous](https://transitous.org/sources/), a free community service: please keep the number of runs low.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
