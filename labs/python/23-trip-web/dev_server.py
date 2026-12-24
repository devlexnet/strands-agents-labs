"""Runs the web app on our machine: the page from web/, the api under /api, and the worker in a thread.

    SERPAPI_REPLAY=.serpapi .venv/bin/python dev_server.py

With SERPAPI_REPLAY, searches come from saved answers and cost nothing. Without it, set SERPAPI_API_KEY.
"""

import json
import logging
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ.setdefault("TRIPS_PER_VISITOR_PER_DAY", "100")  # on our machine, every trip comes from the same address
if os.environ.get("SERPAPI_REPLAY"):
    os.environ.setdefault("SEARCHES_PER_DAY", "1000")  # saved answers cost nothing
import api  # noqa: E402
import planner  # noqa: E402
from store import LocalStore  # noqa: E402

HERE = Path(__file__).parent
store = LocalStore(HERE / ".trips")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")


def send(trip_id: str, event: dict) -> None:
    """On AWS this invokes the worker function. Here, a thread does the same."""

    def work():
        try:
            planner.run(store, trip_id, event)
        except Exception:
            logging.exception("The turn on %s failed", trip_id)

    threading.Thread(target=work, daemon=True).start()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(HERE / "web"), **kwargs)

    def answer_api(self, method: str) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}") if length else {}
        except json.JSONDecodeError:
            body = {}
        status, payload = api.handle(store, send, method, self.path.removeprefix("/api"), body, self.client_address[0])
        data = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self.answer_api("GET")
        if self.path.startswith("/trip/"):
            self.path = "/index.html"  # a trip's link opens the same page
        return super().do_GET()

    def do_POST(self):
        self.answer_api("POST") if self.path.startswith("/api/") else self.send_error(404)

    def do_DELETE(self):
        self.answer_api("DELETE") if self.path.startswith("/api/") else self.send_error(404)


if __name__ == "__main__":
    (HERE / "web").mkdir(exist_ok=True)
    print("http://localhost:8023")
    ThreadingHTTPServer(("127.0.0.1", 8023), Handler).serve_forever()
