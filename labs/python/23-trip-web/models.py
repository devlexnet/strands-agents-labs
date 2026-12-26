"""The trip planner's model: Claude on the Claude API first, and Claude on Bedrock when the Claude API fails.

Strands' ModelRouter does the switching, in the middle of a turn if it has to. Lab 25 shows how it works.
Without a Claude API key, on your machine for example, the planner uses Bedrock alone.
"""

import os

from strands.models import BedrockModel, ModelRouter
from strands.models.anthropic import AnthropicModel
from strands.models.routing import RoutingCandidate

CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-sonnet-5-5")
BEDROCK_MODEL = os.environ.get("BEDROCK_MODEL", "global.anthropic.claude-sonnet-4-6")
# A ceiling on every answer. The Claude API wants one, and the day plan for a long trip is the longest answer.
MAX_TOKENS = 16_000


def bedrock() -> BedrockModel:
    return BedrockModel(model_id=BEDROCK_MODEL, max_tokens=MAX_TOKENS)


def trip_model() -> BedrockModel | ModelRouter:
    if not os.environ.get("ANTHROPIC_API_KEY"):
        return bedrock()
    claude = AnthropicModel(model_id=CLAUDE_MODEL, max_tokens=MAX_TOKENS)
    # One switch per turn. If Bedrock fails too, the error is real, and the user hears about it.
    return ModelRouter(
        models=[RoutingCandidate(claude, name="claude"), RoutingCandidate(bedrock(), name="bedrock")],
        max_switches=1,
    )
