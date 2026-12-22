# Lab 18: Who handles it, and on which model (Python)

The trip team from lab 17 ran in full for every question. Here, two small decisions come first:

1. **Who handles it.** A decision model (`LLMDecisionModel` on Claude Haiku) answers one closed question: is this a job for `flights`, `hotels`, the `guide`, or the `whole_trip`? It can also answer that it's not sure, and then we ask the user instead of guessing.
2. **Which model.** Each agent gets a `ModelRouter` with two candidates, `quick` (Claude Haiku) and `careful` (Claude Sonnet). A `ClassifierStrategy`, also on Haiku, picks the cheapest one it thinks can do the job.

The script runs five requests, prints each decision and model choice, and ends with the time and tokens per request. The team is in `team.py` and `trip_tools.py`.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py
python main.py "How do I get from Vienna airport to Stephansplatz?"
python main.py --careful "How do I get from Vienna airport to Stephansplatz?"   # no router, Sonnet for every agent
```

The same lab in [TypeScript](../../typescript/18-routing-decider).

Flights and hotels come from Google Flights and Google Hotels, through [SerpApi](https://serpapi.com). It needs a free key, set as `SERPAPI_API_KEY` (see lab 15), and a run uses about five of the 250 free searches a month. Places and prices come from [Wikivoyage](https://en.wikivoyage.org) (CC BY-SA). Routes come from [Transitous](https://transitous.org/sources/), a free community service: please keep the number of runs low. Neither of those needs a key.

Uses Amazon Bedrock, with Claude Haiku 4.5 and Claude Sonnet 4.6, so AWS credentials with access to both models are required.
