# Lab 08: Today's date in the system prompt (TypeScript)

The agent from lab 06, with today's date added to the end of the system prompt when the agent is created. The model sees the date on every call, without having to ask for it. The date is fixed when the agent is created, so an agent that runs for days would keep the date of the day it started.

```bash
npm install
npm start -- lisbon "I'm going to Lisbon this weekend. When I travel, I like to spend as much time outside as possible."
```

Each lab starts with no sessions and no memory. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
