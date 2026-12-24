# Lab 22: What it costs, and where it runs (Python)

The trip team from lab 17, with tracing on, and a way to run it on AWS.

## On your machine: the trace and the cost

1. `main.py` sets up OpenTelemetry with `StrandsTelemetry` before any agent exists. Strands then makes a span for the graph, each agent, each model call (`chat`) and each tool call.
2. `trace_tree.py` is a span processor that keeps the spans, and prints them as a tree with time, tokens and cost.
3. `costs.py` gets the prices from the public AWS price list (`AmazonBedrockFoundationModels`), for the region in `AWS_REGION` or `eu-north-1`. No key and no account needed. It keeps them in `prices.json` for a week, then gets them again.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
export SERPAPI_API_KEY=your-key   # see lab 15
python main.py
```

With `--otlp`, the spans also go to an OpenTelemetry collector at `OTEL_EXPORTER_OTLP_ENDPOINT`, like Jaeger on `http://localhost:4318`.

A tool that raises an error shows as `ERROR` in the tree. A tool that answers with an error inside a normal answer, like `"No hotels found."`, doesn't: the span only knows the tool answered.

## On AWS: Lambda, DynamoDB and S3

`deploy/` holds a design for running the team on AWS, with the infrastructure in CDK, in Python like the rest of the lab. The lab doesn't deploy it. Read the template, and decide for yourself.

- `api.py`: the Lambda behind a function URL with `AWS_IAM` auth. `POST /trips` writes the request to DynamoDB, starts the worker without waiting, and answers `202` with a `trip_id`. `GET /trips/<trip_id>` gives the status, the cost, and a link to the document that works for an hour.
- `worker.py`: the Lambda that runs the team, with the same tracing. It reads the SerpApi key from Secrets Manager when it starts, writes the plan and the travel document to S3, and the status, tokens and cost to DynamoDB.
- `make_document.py`: a script the agent wrote in an earlier run of lab 21, for the team's plan, with one change: it reads the folder from `WORK_DIR`. Lambda has no Docker, so here it's just code we run, no agent and no sandbox.
- `cdk/app.py`: the table, the bucket, the secret, both functions, their roles and the function URL.

```bash
deploy/build.sh                    # the code and its packages for Lambda on arm64, in deploy/build/
cd deploy/cdk
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npx aws-cdk synth                  # writes the CloudFormation template to cdk.out/, read it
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
awscurl --service lambda --region eu-north-1 "${API_URL}trips/<trip_id>"
```

`npx aws-cdk destroy` removes it again. The bucket stays, with the documents in it, until you empty and delete it yourself.

The same lab in [TypeScript](../../typescript/22-deploy-observability), with the infrastructure in TypeScript.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
