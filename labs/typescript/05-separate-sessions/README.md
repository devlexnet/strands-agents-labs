# Lab 05: Separate sessions (TypeScript)

The agent from lab 04, with one session per trip. The first argument is the session ID, and the rest is the prompt. Each session has its own conversation, and knows nothing about the others.

```bash
npm install
npm start -- lisbon "I'm going to Lisbon this weekend, and I'd like to spend as much time outside as possible."
npm start -- lisbon "Which day of my trip is best for being outside?"
npm start -- porto "I'm going to Porto next weekend. You know what I like, so which day suits me best?"
```

The sessions are saved in `sessions/`. Delete the folder to start over.

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
