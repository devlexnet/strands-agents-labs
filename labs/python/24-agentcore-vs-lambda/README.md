# Lab 24: Two ways to run it (Python)

The trip agent from lab 20, on two hosts: AWS Lambda and Amazon Bedrock AgentCore Runtime. The agent code is the same on both. Only the few lines that take the request differ.

The agent here leaves out the flight and hotel searches, so it needs no SerpApi key and spends no searches. It starts the trip, finds the weather, reads Wikivoyage, finds public transport and plans the days.

## The files

- `trip.py` and `trip_tools.py`: the trip file and the free tools from lab 20, without the flights and hotels.
- `agent.py`: `run_turn(session_id, prompt)`, the one thing both hosts call. It loads the session, answers, saves the session and returns the reply, the tokens and the trip. The session goes to S3 when `TRIPS_BUCKET` is set, and to `.strands/` when it isn't.
- `lambda_handler.py`: the Lambda handler. Invoke it with `{"session_id": "...", "prompt": "..."}`.
- `agentcore_app.py`: the AgentCore app, with `BedrockAgentCoreApp` from the `bedrock-agentcore` package. It serves `POST /invocations` and `GET /ping` on port 8080, and reads the session id that AgentCore sends in the `X-Amzn-Bedrock-AgentCore-Runtime-Session-Id` header.
- `prices.py`: the unit prices for both, from the public AWS price list. No key, no account.
- `measure.py`: sends the same two turns to both hosts and prints what each took. It costs money, so it only runs when you run it.

## On your machine

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt boto3
python local.py --session=vienna "Plan 8 to 11 January 2027 in Vienna for two, from Oslo, 12000 NOK."
python local.py --session=vienna "Plan the days."
```

The AgentCore app runs on your machine too:

```bash
python agentcore_app.py
curl localhost:8080/ping
curl -X POST localhost:8080/invocations -H 'Content-Type: application/json' \
  -H 'X-Amzn-Bedrock-AgentCore-Runtime-Session-Id: vienna' -d '{"prompt": "What is in the trip so far?"}'
```

## On AWS

`deploy/cdk/app.py` is one stack, `TripTwoWays`, with both hosts and one S3 bucket for the sessions:

- A Lambda function, Python 3.13 on arm64 with 1024 MB, made from `deploy/build/`.
- An AgentCore Runtime (`AWS::BedrockAgentCore::Runtime`) on platform version V2, made from the same folder. CDK zips it into S3, and AgentCore runs `agentcore_app.py` from the zip with Python 3.13. There's no container to build and no ECR repository.
- A role for AgentCore that only AgentCore in this account can take, with the model, the logs, traces, metrics in the `bedrock-agentcore` namespace, the session bucket and the code zip.

```bash
deploy/build.sh                    # the code and its packages for arm64 Linux, in deploy/build/
cd deploy/cdk
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npx aws-cdk synth                  # writes the CloudFormation template to cdk.out/, read it
npx aws-cdk deploy                 # only if you want it, and it costs money. Needs `cdk bootstrap` once per account and region
```

The stack's `Measure` output is the command to measure it, with the function name and the runtime's ARN filled in:

```bash
python measure.py --function=trip-two-ways-lambda --runtime=arn:aws:bedrock-agentcore:eu-north-1:...:runtime/trip_two_ways_agentcore-... --runs=3
```

Each run starts a new session on each host and sends two turns. For Lambda it prints the time the call took, and from the log's `REPORT` line the billed duration, the init duration on a cold start and the memory used, with what that cost. For AgentCore it prints the time the call took, and the vCPU-hours and GB-hours AgentCore published for the runtime in CloudWatch (`CPUUsed-vCPUHours` and `MemoryUsed-GBHours`), with what they cost. Those can be up to an hour late, so run it again with `--runs=0` later. The model's tokens cost the same on both hosts, so they're not in the host cost.

An AgentCore session keeps its microVM until it has been idle for 15 minutes, and the runtime bills its CPU and memory for that time too. Add `--stop` to stop each AgentCore session after its last turn, the way an app could when a trip is done. Run it without `--stop` once and with it once, at least 15 minutes apart, to see the difference in CloudWatch.

`-c name=...` changes the names of the function and the runtime. To deploy it twice in one account, give the second one a stack name of its own with `-c stack=...` as well.

`npx aws-cdk destroy` removes it all, the bucket and the sessions in it too.

The same lab in [TypeScript](../../typescript/24-agentcore-vs-lambda), with the infrastructure in TypeScript.

Uses Amazon Bedrock by default, so AWS credentials with model access are required. See the [root README](../../../README.md) for other providers.
