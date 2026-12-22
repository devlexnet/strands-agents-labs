# Lab 22: What it costs, and where it runs (TypeScript)

The trip team from lab 17, with tracing on, and a way to run it on AWS.

## On your machine: the trace and the cost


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

## On AWS: Lambda, DynamoDB and S3

`deploy/` holds a design for running the team on AWS, with the infrastructure in CDK, in TypeScript like the rest of the lab. The lab doesn't deploy it. Read the template, and decide for yourself.

- `api.ts`: the Lambda behind a function URL with `AWS_IAM` auth. `POST /trips` writes the request to DynamoDB, starts the worker without waiting, and answers `202` with a `tripId`. `GET /trips/<tripId>` gives the status, the cost, and a link to the document that works for an hour.
- `worker.ts`: the Lambda that runs the team, with the same tracing. It reads the SerpApi key from Secrets Manager when it starts, builds a new team for every trip, writes the plan and the travel document to S3, and the status, tokens and cost to DynamoDB.
- `document/`: a small Python function. The travel document comes from a script the agent wrote in an earlier run of lab 21, and it's Python. Lambda's Node runtime has no Python, so the worker calls this function to run it.
- `cdk/app.ts`: the table, the bucket, the secret, the three functions, their roles and the function URL.

On Lambda there's no `npx` and no `tsx`. CDK bundles each handler into one JavaScript file with esbuild, and for the worker it also bundles `travel-server.ts` to `travel-server.mjs` and copies `skills/`. The worker starts the travel server with `node` itself, from the path in `TRAVEL_SERVER`. Locally, nothing changes. esbuild is a dev dependency, so CDK bundles on your machine, without Docker.

```bash
npm install
cd deploy/cdk
npx aws-cdk synth                  # bundles the functions, and writes the CloudFormation template to cdk.out/, read it
npx aws-cdk deploy                 # only if you want it, and it costs money. Needs `cdk bootstrap` once per account and region
```

The SerpApi key isn't in the template or in the function's settings. CDK makes the secret with a random value, which SerpApi won't take, so put your key in it after the deploy, straight from where you keep it:

```bash
op read "op://Private/SerpApi/api key" | aws secretsmanager put-secret-value --secret-id trip-planner/serpapi-api-key --secret-string file:///dev/stdin
```

A worker that's already warm keeps the old value until Lambda starts a new container.

Calls to the function URL must be signed with SigV4, for example with [awscurl](https://github.com/okigan/awscurl). The URL is in the stack's outputs, as `ApiUrl`:

```bash
awscurl --service lambda --region eu-north-1 -X POST "${API_URL}trips" -d '{"request": "Plan a weekend in Vienna ..."}'
awscurl --service lambda --region eu-north-1 "${API_URL}trips/<tripId>"
```

`npx aws-cdk destroy` removes it again. The bucket stays, with the documents in it, until you empty and delete it yourself.

The same lab in [Python](../../python/22-deploy-observability), with the infrastructure in Python.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
