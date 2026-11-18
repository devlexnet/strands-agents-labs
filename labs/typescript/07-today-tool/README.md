# Lab 07: A tool for today's date (TypeScript)

The agent from lab 06, with a third tool, `get_today`, that tells the agent today's date and the day of the week. The model decides for itself when to call it.

```bash
npm install
npm start -- lisbon "I'm going to Lisbon this weekend. When I travel, I like to spend as much time outside as possible."
```

Each lab starts with no sessions and no memory. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
