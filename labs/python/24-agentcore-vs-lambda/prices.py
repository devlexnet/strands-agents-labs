"""Unit prices for Lambda and AgentCore Runtime, from the public AWS price list. No key, no account."""

import json
import os
import time
from pathlib import Path

import httpx

PRICE_LIST = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/{service}/current/{region}/index.json"
CACHE = Path(__file__).parent / "prices.json"

# The usage types we need, by the end of their name. The start is the region, like EUN1- for Stockholm.
WANTED = {
    "AWSLambda": {
        "Lambda-GB-Second-ARM": "lambda_gb_second",
        "Request-ARM": "lambda_request",
    },
    # AgentCore lists two generations. Platform version V2 is the default for new runtimes, and the stack sets it.
    "AmazonBedrockAgentCore": {
        "Runtime:Consumption-based:vCPU-v2": "agentcore_vcpu_hour",
        "Runtime:Consumption-based:Memory-v2": "agentcore_gb_hour",
    },
}


def load_prices(region: str | None = None) -> dict:
    """Dollars per unit: GB-second and request for Lambda on arm64, vCPU-hour and GB-hour for AgentCore."""
    region = region or os.environ.get("AWS_REGION", "eu-north-1")
    if CACHE.exists() and time.time() - CACHE.stat().st_mtime < 7 * 86400:
        cached = json.loads(CACHE.read_text())
        if cached.get("region") == region:
            return cached
    prices: dict = {"region": region, "versions": {}}
    for service, wanted in WANTED.items():
        offer = httpx.get(PRICE_LIST.format(service=service, region=region), timeout=120).json()
        prices["versions"][service] = offer["publicationDate"]
        for sku, product in offer["products"].items():
            usage_type = product["attributes"].get("usagetype", "")
            name = next((name for suffix, name in wanted.items() if usage_type.split("-", 1)[-1] == suffix), None)
            if not name:
                continue
            for term in offer["terms"]["OnDemand"][sku].values():
                for dimension in term["priceDimensions"].values():
                    # Lambda's GB-seconds get cheaper past billions of seconds a month. A lab is in the first tier.
                    if dimension.get("beginRange", "0") == "0":
                        prices[name] = float(dimension["pricePerUnit"]["USD"])
    missing = [name for wanted in WANTED.values() for name in wanted.values() if name not in prices]
    if missing:
        raise ValueError(f"The price list for {region} has no {', '.join(missing)}")
    CACHE.write_text(json.dumps(prices, indent=2))
    return prices


if __name__ == "__main__":
    print(json.dumps(load_prices(), indent=2))
