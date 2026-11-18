import sys

from strands import Agent

DEFAULT_PROMPT = "What is Lisbon known for, in one sentence?"

# Use the prompt passed on the command line, or fall back to the default.
prompt = " ".join(sys.argv[1:]) or DEFAULT_PROMPT

# No model specified: Strands defaults to Amazon Bedrock.
agent = Agent()

agent(prompt)
