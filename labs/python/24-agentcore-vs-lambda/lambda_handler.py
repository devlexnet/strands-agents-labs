"""The agent on Lambda. Invoke it with {"session_id": "...", "prompt": "..."}.

Everything above the handler runs once per copy of the function, in the init phase. measure.py reads how long that took.
"""

from agent import run_turn


def handler(event, context):
    return run_turn(event["session_id"], event["prompt"])
