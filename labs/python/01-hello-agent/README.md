# Lab 01: Hello agent (Python)

The simplest possible Strands agent: no tools, default model (Amazon Bedrock). Runs with a built-in prompt, or pass your own as an argument.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py                  # default prompt
python main.py "Your prompt"    # or pass your own
```

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
