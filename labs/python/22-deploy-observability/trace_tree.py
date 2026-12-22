"""Collects the spans Strands makes, and prints them as a tree with time, tokens and cost."""

from collections import defaultdict

from opentelemetry.sdk.trace import ReadableSpan, SpanProcessor

from costs import cost


class TraceTree(SpanProcessor):
    def __init__(self, prices: dict) -> None:
        self.prices = prices
        self.spans: list[ReadableSpan] = []

    def on_end(self, span: ReadableSpan) -> None:
        self.spans.append(span)

    def usage(self, span: ReadableSpan) -> dict:
        """Tokens of one model call. Strands counts cached tokens in input_tokens, the price list doesn't."""
        attributes = span.attributes or {}
        cache_read = attributes.get("gen_ai.usage.cache_read.input_tokens", 0)
        cache_write = attributes.get("gen_ai.usage.cache_creation.input_tokens", 0)
        return {
            "inputTokens": attributes.get("gen_ai.usage.input_tokens", 0)
            - cache_read
            - cache_write,
            "outputTokens": attributes.get("gen_ai.usage.output_tokens", 0),
            "cacheReadInputTokens": cache_read,
            "cacheWriteInputTokens": cache_write,
        }

    def totals(self) -> dict:
        """Tokens and dollars per model, over every model call in the trace."""
        by_model: dict = defaultdict(
            lambda: {"calls": 0, "inputTokens": 0, "outputTokens": 0, "cost": 0.0}
        )
        for span in self.spans:
            if span.name == "chat":
                model = span.attributes["gen_ai.request.model"]
                usage = self.usage(span)
                row = by_model[model]
                row["calls"] += 1
                row["inputTokens"] += (
                    usage["inputTokens"]
                    + usage["cacheReadInputTokens"]
                    + usage["cacheWriteInputTokens"]
                )
                row["outputTokens"] += usage["outputTokens"]
                row["cost"] += cost(model, usage, self.prices)
        return dict(by_model)

    def print(self) -> None:
        children = defaultdict(list)
        ids = {span.context.span_id for span in self.spans}
        for span in sorted(self.spans, key=lambda s: s.start_time):
            parent = (
                span.parent.span_id
                if span.parent and span.parent.span_id in ids
                else None
            )
            children[parent].append(span)

        def spent(span: ReadableSpan) -> tuple[int, int, float]:
            """Tokens in, tokens out and dollars for a span and everything under it."""
            if span.name == "chat":
                usage = self.usage(span)
                tokens_in = (
                    usage["inputTokens"]
                    + usage["cacheReadInputTokens"]
                    + usage["cacheWriteInputTokens"]
                )
                return (
                    tokens_in,
                    usage["outputTokens"],
                    cost(span.attributes["gen_ai.request.model"], usage, self.prices),
                )
            sums = [spent(child) for child in children[span.context.span_id]]
            return (
                sum(s[0] for s in sums),
                sum(s[1] for s in sums),
                sum(s[2] for s in sums),
            )

        def show(span: ReadableSpan, depth: int) -> None:
            # A cycle is one turn of the agent loop. Leave it out, and show what happened in it.
            if span.name == "execute_event_loop_cycle":
                for child in children[span.context.span_id]:
                    show(child, depth)
                return
            seconds = (span.end_time - span.start_time) / 1e9
            line = f"{'  ' * depth}{span.name:<{44 - 2 * depth}} {seconds:6.1f} s"
            tokens_in, tokens_out, dollars = spent(span)
            if tokens_in or tokens_out:
                line += f"  {tokens_in:>7,} in {tokens_out:>6,} out  ${dollars:.4f}"
            if span.status.status_code.name == "ERROR":
                line += "  ERROR"
            print(line)
            for child in children[span.context.span_id]:
                show(child, depth + 1)

        for root in children[None]:
            show(root, 0)
