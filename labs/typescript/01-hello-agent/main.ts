import { Agent } from '@strands-agents/sdk'

const DEFAULT_PROMPT = 'What is Lisbon known for, in one sentence?'

// Use the prompt passed on the command line, or fall back to the default.
const prompt = process.argv.slice(2).join(' ') || DEFAULT_PROMPT

// No model specified: Strands defaults to Amazon Bedrock.
const agent = new Agent()

await agent.invoke(prompt)
