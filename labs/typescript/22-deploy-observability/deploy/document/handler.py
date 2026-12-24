"""Turns the team's plan into the travel document, with the script from the Python lab.

Lambda's Node runtime has no Python, so the TypeScript worker calls this small Python function instead.
"""

import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path


def snake_case(value):
    """The TypeScript team writes bookingUrls, and the script was written for the Python team's booking_urls."""
    if isinstance(value, dict):
        return {re.sub(r"(?<!^)(?=[A-Z])", "_", key).lower(): snake_case(item) for key, item in value.items()}
    if isinstance(value, list):
        return [snake_case(item) for item in value]
    return value


def handler(event: dict, context: object) -> dict:
    with tempfile.TemporaryDirectory() as work:
        (Path(work) / "trip-plan.json").write_text(json.dumps(snake_case(event["plan"])))
        script = Path(__file__).parent / "make_document.py"
        subprocess.run([sys.executable, str(script)], env={**os.environ, "WORK_DIR": work}, check=True, timeout=60)
        return {"html": (Path(work) / "travel-document.html").read_text()}
