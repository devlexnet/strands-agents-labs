"""Run one turn on your machine, with the session in .strands/. The same run_turn the two hosts call.

python local.py --session=vienna "Plan 8 to 11 January 2027 in Vienna for two, 12000 NOK."
"""

import json
import sys

from agent import run_turn

args = [arg for arg in sys.argv[1:] if not arg.startswith("--session=")]
session_id = next((arg.split("=", 1)[1] for arg in sys.argv[1:] if arg.startswith("--session=")), "vienna")

answer = run_turn(session_id, " ".join(args) or "What's in the trip so far?")
print(answer["reply"])
print(f"\n{answer['messages']} messages in the session. Tokens: {json.dumps(answer['usage'])}")
