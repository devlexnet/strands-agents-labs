# Lab 15: Flights and hotels over MCP (Python)

The trip agent gets our own MCP server, `travel_server.py`, next to its own forecast tool. The agent starts the server as a process and talks to it over stdio. The server has three tools:

- `search_flights`: one-way flights for one day from Google Flights, with Google's view of whether the price is low, typical or high.
- `search_hotels`: hotels in a city for the dates from Google Hotels, with the lowest price per night and in total. Hostels are left out by hotel class.
- `hotel_prices`: what each booking site (Booking.com, Hotels.com, Agoda, the hotel itself and others) asks for one hotel.

The server gets the prices through [SerpApi](https://serpapi.com), which needs a key. Its free plan gives 250 searches a month without a card. Make an account, copy your key from the dashboard and set it as `SERPAPI_API_KEY`:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export SERPAPI_API_KEY=your-key
python main.py
python main.py "I want to go from Bergen to Rome next weekend. What are my options?"
```

The key goes from your environment to the server process, and nowhere else. The MCP client only hands a stdio server a few safe environment variables, so `main` passes the key on itself. The server never puts the key or the request URL in a tool result or an error, so the model, the logs and the traces never see it.

Every price comes with its currency and when it was fetched. The agent can't book anything. It gives the link to the Google Flights search and the hotel's own website, and you book from there.

A run uses three or four searches: one per flight, one for hotels and maybe one for a hotel's prices. SerpApi doesn't count a search it repeats from its cache within an hour, so running the same trip twice in a row is free.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
