# Lab 05: Separate sessions (Python)

The agent from lab 04, with one session per trip. The first argument is the session ID, and the rest is the prompt. Each session has its own conversation, and knows nothing about the others.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py lisbon "I'm going to Lisbon this weekend, and I'd like to spend as much time outside as possible."
python main.py lisbon "Which day of my trip is best for being outside?"
python main.py porto "I'm going to Porto next weekend. You know what I like, so which day suits me best?"
```

The sessions are saved in `sessions/`. Delete the folder to start over.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
