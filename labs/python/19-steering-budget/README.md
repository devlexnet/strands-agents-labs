# Lab 19: Rules the agent can't talk its way around (Python)

A hotel agent with a `book_hotel` tool, and three interventions that run around it:

- `StayInBudget` denies a booking that costs more than 2,000 NOK for the stay, and tells the model why. The limit is our rule, not the user's, like a company's travel policy.
- `NoMadeUpPrices` reads the final answer, and sends it back to the model if it has an amount that no tool gave us. It allows a price times a number of nights, and rounding. It gives up after two tries.
- `HumanInTheLoop`, which comes with Strands, asks you before any tool that isn't `search_hotels`, `hotel_prices` or `convert_currency`, so before every booking.

`book_hotel` books nothing. It only says it did.

When the best-rated hotel is over the limit, the agent usually stops and asks what to do. The lab then answers for you, like a user would: "Yes, please book the best-rated one within the limit." With your own prompt, or with `--no`, it doesn't.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py           # asks you in the terminal before it books
python main.py --yes     # answers yes for you
python main.py --no      # answers no for you
```

The same lab in [TypeScript](../../typescript/19-steering-budget).

Hotels come from Google Hotels through [SerpApi](https://serpapi.com), with a free key set as `SERPAPI_API_KEY` (see lab 15). Currency rates come from [Frankfurter](https://frankfurter.dev), which needs no key.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
