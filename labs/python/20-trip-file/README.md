# Lab 20: The trip file (Python)

One trip, planned over many runs. The trip lives in the agent's state (`agent.state`), and a session (`SnapshotSessionManager` with `LocalFileStorage`) keeps the state and the conversation in `.strands/` between runs. After every run the trip is also written to `trip.json`, for anything else that wants to read it.

- The model decides, and code copies. `choose_flight` takes flight numbers and `choose_hotel` takes a hotel's token. The prices, times and links are copied from what the travel server answered earlier in the session, so the model never writes a price into the trip.
- Code works out the budget after every change: what flights and hotel cost, what's left, and what's left per day. The trip is only within budget once flights and hotel are both chosen.
- `typical_weather` averages the last ten years of weather on the trip's dates, from Open-Meteo's archive. `check_forecast` saves the real forecast once the trip is close enough. Until then it says from which day the forecast covers the whole trip.
- A `ContextInjector` puts today's date and the whole trip in front of the model at every call, so it always works on the latest version.
- Every change gets a line in the trip's own `changes` log.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py "I want to go from Oslo to Vienna on Friday 8 January 2027 and back on Sunday 10 January. My budget is 5000 NOK for everything. Find me flights and a well-rated hotel, and tell me what the weather is usually like then."
python main.py "Put the cheapest direct flights and your best hotel pick in the trip, and compare the booking sites for the hotel."
python main.py "Now plan the days."
python main.py "Check the forecast, and update the plan if it changes anything."
python main.py           # asks what's in the trip so far
```

Each run is a new process, and picks up where the last one stopped. `--trip=<name>` starts or continues another trip (the default is `vienna`). Delete `.strands/` to start over.

The same lab in [TypeScript](../../typescript/20-trip-file).

Flights and hotels come from Google Flights and Google Hotels through [SerpApi](https://serpapi.com), with a free key set as `SERPAPI_API_KEY` (see lab 15). The first run uses about four searches; the later runs use none, since the trip tools copy from the searches the session already has. Weather comes from [Open-Meteo](https://open-meteo.com), the guide from [Wikivoyage](https://en.wikivoyage.org) and public transport from [Transitous](https://transitous.org), all without a key.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
