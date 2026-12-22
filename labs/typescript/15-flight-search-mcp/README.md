# Lab 15: Flights and hotels over MCP (TypeScript)

The trip agent gets two MCP servers next to its own forecast tool:

- Kiwi.com's flight search, a remote MCP server at `https://mcp.kiwi.com`. It needs no key and no sign-up. We only give the agent its URL.
- Our own hotel server, `hotels-server.ts`. The agent starts it as a process and talks to it over stdio. It finds the city's TripAdvisor location on Wikidata, and the hotels and their prices on [Xotelo](https://xotelo.com). Neither needs a key.

A hook cuts Kiwi's answer down to the five cheapest flights before the model sees it, and prints how big it was before and after.

```bash
npm install
npm start
npm start -- "I want to go from Bergen to Rome next weekend. What are my options?"
```

Every price comes with when it was fetched. The agent can't book anything, it only gives the booking link.

Xotelo is a free, unofficial service built on TripAdvisor data, and prices are per room per night. Please keep the number of runs low, so the free services stay free.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
