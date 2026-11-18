# Lab 04: Session memory (TypeScript)

Gives the agent from lab 03 memory between runs. A `SessionManager` with `LocalFileStorage` saves the conversation to `sessions/` after each run, and loads it again the next time the script starts.

```bash
npm install
npm start -- "I'm going to Lisbon this weekend, and I'd like to spend as much time outside as possible."
npm start -- "Which day of my trip is best for being outside?"
```

To start a fresh conversation, delete the `sessions/` folder or change `SESSION_ID` in `main.ts`.

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
