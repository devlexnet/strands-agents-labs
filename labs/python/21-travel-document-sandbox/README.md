# Lab 21: The travel document (Python)

The trip file from lab 20 becomes a page the traveller can print and take along. The agent writes the code for it, and runs it in a sandbox:

1. The lab starts a Docker container from `python:3.13-slim`, with no network and 512 MB of memory.
2. It copies `trip.json` into the container. It's the trip file from a run of lab 20. Run that lab to make your own, in either language.
3. The agent gets a `DockerSandbox`, which gives it two tools that work inside the container: `sandbox_shell` and `sandbox_file_editor`. It writes `make_document.py`, runs it, and checks the page.
4. The lab copies `travel-document.html` and `make_document.py` out, checks that the flight numbers, booking links, hotel and days are on the page, and removes the container.

Docker must be running.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python main.py
```

Open `travel-document.html` in a browser, and print it to PDF if you like.

The same lab in [TypeScript](../../typescript/21-travel-document-sandbox). Both use the same `trip.json`, and in both the agent writes Python, because that's what the container has.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
