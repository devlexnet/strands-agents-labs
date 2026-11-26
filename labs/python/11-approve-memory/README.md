# Lab 11: Approving memory with a hook and an interrupt (Python)

The agent from lab 10, with a hook on `BeforeToolCallEvent` that pauses the agent with an interrupt before `add_memory` runs. The script shows what the agent wants to save and asks you. Answer `yes` to save it. Anything else cancels the tool call, and the agent is told it wasn't saved.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py rome "I'm going to Rome this weekend. When I travel, I like to spend as much time outside as possible."
```

Each lab starts with no sessions and no memory. The sessions are saved in `sessions/` and the memory in `memory/`. Delete both folders to start over.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
