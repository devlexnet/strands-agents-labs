import sys
from pathlib import Path

from strands.telemetry import StrandsTelemetry

from costs import load_prices
from trace_tree import TraceTree

# Set up tracing before any agent exists. Every agent, model call and tool call becomes a span.
prices = load_prices()
tree = TraceTree(prices)
telemetry = StrandsTelemetry()
telemetry.tracer_provider.add_span_processor(tree)
if "--otlp" in sys.argv:
    # Also send the spans to an OpenTelemetry collector, like Jaeger on localhost:4318.
    telemetry.setup_otlp_exporter()

from team import build_team  # noqa: E402  (after the tracer, on purpose)

prompts = [arg for arg in sys.argv[1:] if not arg.startswith("--")]
trip = (
    prompts[0]
    if prompts
    else "Plan a weekend in Vienna for one person, flying from Oslo on Friday 8 January 2027 and back on Sunday 10 January. The budget for flights and hotel is 5000 NOK."
)
result = build_team()(trip)

print(f"\nStatus: {result.status}\n")
tree.print()

print(
    f"\nPrices from the AWS price list for {prices['region']}, published {prices['version']}, in dollars per million tokens."
)
total = 0.0
for model, row in tree.totals().items():
    print(
        f"  {model}: {row['calls']} calls, {row['inputTokens']:,} in, {row['outputTokens']:,} out, ${row['cost']:.4f}"
    )
    total += row["cost"]
print(f"This trip cost ${total:.4f} to plan.")

plan = result.results["planner"].result.structured_output
Path("trip-plan.json").write_text(plan.model_dump_json(indent=2))
telemetry.tracer_provider.shutdown()
