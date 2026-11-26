# Lab 10: Watching the agent loop with hooks (TypeScript)

The agent from lab 09, with two hooks that print every tool call: one on `BeforeToolCallEvent` with the tool's name and input, and one on `AfterToolCallEvent` with how it went and how much it gave back to the model.

```bash
npm install
npm start -- rome "I'm going to Rome this weekend. When I travel, I like to spend as much time outside as possible."
npm start -- vienna "I'm going to Vienna in three weeks, from Friday to Sunday. Which day is best for being outside?"
```

Each lab starts with no sessions and no memory. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
