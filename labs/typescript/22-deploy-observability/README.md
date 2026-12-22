# Lab 22: What it costs (TypeScript)

The trip team from lab 17, with tracing on:

1. `main.ts` makes a `NodeTracerProvider` with our span processor, and calls `register()` before any agent exists. `register()` also sets up the context, so each span knows its parent. `setupTracer({ provider })` doesn't, and then every agent's spans end up on their own.
2. `trace-tree.ts` keeps the spans, and prints them as a tree with time, tokens and cost.
3. `costs.ts` gets the prices from the public AWS price list (`AmazonBedrockFoundationModels`), for the region in `AWS_REGION` or `eu-north-1`. No key and no account needed. It keeps them in `prices.json` for a week, then gets them again.

The agents have a `name` as well as an `id`. The graph uses the `id`, and the span uses the `name`, which is `Strands Agent` if you leave it out.

```bash
npm install
export SERPAPI_API_KEY=your-key   # see lab 15
npm start
```

With `--otlp`, the spans also go to an OpenTelemetry collector at `OTEL_EXPORTER_OTLP_ENDPOINT`, like Jaeger on `http://localhost:4318`.

The deploy part, with Lambda, DynamoDB, S3 and Terraform, is in the [Python lab](../../python/22-deploy-observability).

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
