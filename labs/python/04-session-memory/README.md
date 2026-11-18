# Lab 04: Session memory (Python)

Gives the agent from lab 03 memory between runs. A `FileSessionManager` saves the conversation to `sessions/` after each run, and loads it again the next time the script starts.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py "I'm going to Lisbon this weekend, and I'd like to spend as much time outside as possible."
python main.py "Which day of my trip is best for being outside?"
```

To start a fresh conversation, delete the `sessions/` folder or change `SESSION_ID` in `main.py`.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
