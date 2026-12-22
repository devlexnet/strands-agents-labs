"""What a model call costs, with prices from the public AWS price list. No key, no account."""

import json
import os
import re
import time
from pathlib import Path

import httpx

PRICE_LIST = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/{region}/index.json"
# In Lambda, only /tmp can be written to, so the handler points this there.
CACHE = Path(os.environ.get("PRICES_CACHE", Path(__file__).parent / "prices.json"))

# The price list names the token kinds like this. Usage from Strands names them like the right side.
KINDS = {
    "Input tokens": "inputTokens",
    "Output tokens": "outputTokens",
    "Prompt cache read input tokens": "cacheReadInputTokens",
    "Prompt cache write input tokens": "cacheWriteInputTokens",
}


def model_name(model_id: str) -> str:
    """global.anthropic.claude-sonnet-4-6 -> Claude Sonnet 4.6, ...claude-haiku-4-5-20251001-v1:0 -> Claude Haiku 4.5"""
    found = re.search(r"claude-([a-z]+)-(\d+)-(\d)", model_id)
    if not found:
        raise ValueError(f"Don't know the price list name for {model_id}")
    family, major, minor = found.groups()
    return f"Claude {family.title()} {major}.{minor}"


def load_prices(region: str | None = None) -> dict:
    """Dollars per million tokens, by model, endpoint (global or regional) and token kind. Cached in prices.json."""
    region = region or os.environ.get("AWS_REGION", "eu-north-1")
    # Prices change, so the cache is good for a week.
    if CACHE.exists() and time.time() - CACHE.stat().st_mtime < 7 * 86400:
        cached = json.loads(CACHE.read_text())
        if cached.get("region") == region:
            return cached
    offer = httpx.get(PRICE_LIST.format(region=region), timeout=60).json()
    prices: dict = {"region": region, "version": offer["publicationDate"], "models": {}}
    for sku, product in offer["products"].items():
        attributes = product["attributes"]
        usage_type = attributes.get("usagetype", "")
        kind = KINDS.get(attributes.get("inferenceType", ""))
        # Only pay-as-you-go: no batch, no provisioned throughput, and the 5 minute cache.
        if (
            attributes.get("feature") != "On-demand Inference"
            or not kind
            or "Batch" in usage_type
            or "1h" in usage_type
        ):
            continue
        endpoint = "global" if "_Global" in usage_type else "regional"
        for term in offer["terms"]["OnDemand"][sku].values():
            for dimension in term["priceDimensions"].values():
                per_million = float(dimension["pricePerUnit"]["USD"])
                prices["models"].setdefault(attributes["model"], {}).setdefault(
                    endpoint, {}
                )[kind] = per_million
    CACHE.write_text(json.dumps(prices, indent=2))
    return prices


def cost(model_id: str, usage: dict, prices: dict) -> float:
    """Dollars for one model call, or for a sum of them on the same model."""
    endpoint = "global" if model_id.startswith("global.") else "regional"
    per_million = prices["models"][model_name(model_id)][endpoint]
    return (
        sum(usage.get(kind, 0) * per_million.get(kind, 0) for kind in KINDS.values())
        / 1_000_000
    )
