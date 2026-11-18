# Lab 01: Hello agent (TypeScript)

The simplest possible Strands agent: no tools, default model (Amazon Bedrock). Runs with a built-in prompt, or pass your own as an argument.

```bash
npm install
npm start                    # default prompt
npm start -- "Your prompt"   # or pass your own
```

Requires Node.js 20+. Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
