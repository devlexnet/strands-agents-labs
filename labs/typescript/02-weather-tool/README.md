# Lab 02: Weather tool (TypeScript)

Gives the agent from lab 01 a tool, `get_weather`, that fetches the current weather from the free [Open-Meteo](https://open-meteo.com) API (no API key needed).

```bash
npm install
npm start                                                   # default prompt: the weather in Lisbon right now
npm start -- "Should I wear shorts in Lisbon today?"
```

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
