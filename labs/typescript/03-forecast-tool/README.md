# Lab 03: Forecast tool (TypeScript)

Adds a second tool, `get_forecast`, to the agent from lab 02. Both tools use the free [Open-Meteo](https://open-meteo.com) API (no API key needed).

```bash
npm install
npm start                                                   # default prompt: an umbrella for a weekend trip to Lisbon
npm start -- "What is it like in Lisbon right now, and will it rain this weekend?"
```

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
