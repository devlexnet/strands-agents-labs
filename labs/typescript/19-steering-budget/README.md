# Lab 19: Rules the agent can't talk its way around (TypeScript)

A hotel agent with a `book_hotel` tool, and three interventions that run around it:

- `StayInBudget` denies a booking that costs more than 2,500 NOK for the stay, and tells the model why. The limit is our rule, not the user's, like a company's travel policy.
- `NoMadeUpPrices` reads the final answer, and sends it back to the model if it has an amount that no tool gave us. It allows a price times a number of nights, and rounding. It gives up after two tries.
- `HumanInTheLoop`, which comes with Strands, asks you before any tool that isn't `find_hotels` or `convert_currency`, so before every booking.

`book_hotel` books nothing. It only says it did.

```bash
npm install
npm start                # asks you in the terminal before it books
npm start -- --yes       # answers yes for you
npm start -- --no        # answers no for you
```

The same lab in [Python](../../python/19-steering-budget).

Hotels come from [Xotelo](https://xotelo.com), an unofficial, free API built on TripAdvisor data, and currency rates from [Frankfurter](https://frankfurter.dev). Neither needs a key.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
