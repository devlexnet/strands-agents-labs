# Lab 06: Shared memory (Python)

The agent from lab 05, with a memory that all sessions share. A `MemoryManager` with a `FileMemoryStore` gives the agent two new tools, `search_memory` and `add_memory`, and saves what it learns about us as markdown files in `memory/`. A short system prompt tells the agent to use them.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py lisbon "I'm going to Lisbon this weekend. When I travel, I like to spend as much time outside as possible."
python main.py porto "I'm going to Porto next weekend. You know what I like, so which day suits me best?"
```

Each lab starts with no sessions and no memory, so run the Lisbon prompt here too, even if you ran it in lab 05. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
