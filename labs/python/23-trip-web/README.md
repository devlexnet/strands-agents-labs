# Lab 23: Your call (Python)

The trip planner from lab 20 as a web app, with you in the loop. You chat with the planner. It searches flights and hotels and shows the best ones as cards. You click the one you want, book it yourself on the airline's or hotel's site, and tell the page with "I booked it". The planner never books or pays. You end up with one page with the whole trip on it, in one of seven looks, to download or print on one A4 sheet.

- **The model offers, you choose.** `offer_options` turns search results into cards. A click calls `choose_flight` or `choose_hotel` directly, without a model turn, and the call goes into the conversation, so the agent sees your pick on its next turn.
- **Only you can say something is booked.** `mark_booked` isn't a tool, so the model can't call it. The `KeepBookings` intervention stops the agent from swapping a part you've booked, even when the swap comes from a click.
- **One turn at a time.** The api takes a lock on the trip in the table before it hands the turn to the worker. A second message gets a 409 until the first is done. A lock older than 6 minutes is taken over, since the worker's timeout is 5.
- **Searches cost money.** `SearchLimit` gives each trip a few searches and all trips together a few a day, and tells the model when they run out. Every visitor gets one trip a day, counted with a salted hash of their address that's kept for a day.
- **Nothing the planner or Google writes goes on the page as HTML.** The page draws text only, and links must be web links.

Run it on your machine, with saved search answers instead of real searches:

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
SERPAPI_REPLAY=.serpapi python dev_server.py   # http://localhost:8023
```

`SERPAPI_RECORD=.serpapi` with a `SERPAPI_API_KEY` saves the answers of real searches there first, one file per route and dates. Without either, set `SERPAPI_API_KEY` and every search is real. The page and api run in one process, the worker in a thread, and trips are files in `.trips/`.

## On AWS

`deploy/cdk/app.py` puts the page in S3 and the api and worker in Lambda, behind one CloudFront distribution. Trips are in DynamoDB and sessions in S3, both deleted after a week. The function URL only answers CloudFront, which signs every request with origin access control. That's why the page sends each request's SHA-256 in `x-amz-content-sha256`.

```bash
deploy/build.sh
cd deploy/cdk
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
export CDK_DEFAULT_ACCOUNT=<your account>
# Optional, for your own domain: TRIPLLM_DOMAIN, TRIPLLM_ZONE_ID and TRIPLLM_ZONE_NAME.
npx aws-cdk deploy --all
```

Then put your SerpApi key in the secret the deploy made. It never goes in the template, the function's settings or the repo:

```bash
aws secretsmanager put-secret-value --secret-id tripllm/serpapi-api-key --secret-string "<your key>"
aws secretsmanager put-secret-value --secret-id tripllm/anthropic-api-key --secret-string "<your key>"
```

Nothing about the account is in this repo. To deploy from GitHub, `.github/workflows/deploy-tripllm.yml` takes a role through GitHub's OIDC tokens, with no AWS keys stored in GitHub. Make the role once with `npx aws-cdk deploy GitHubDeploy -c github_repo=<owner>/<repo>`. If `gh api repos/<owner>/<repo>/actions/oidc/customization/sub` shows a `sub_claim_prefix` with ids in it, add `-c github_sub_prefix=<that prefix>`, since GitHub then puts the ids in its tokens. Then put the account values in the secrets of a GitHub environment called `tripllm`.

The model is Claude Sonnet 5.5 on the Claude API, with Claude on Amazon Bedrock as the fallback (`models.py`, and lab 25 for how the switch works). Until the Claude API secret holds a real key, every turn falls back to Bedrock. On your machine, without `ANTHROPIC_API_KEY`, the planner uses Bedrock alone, so AWS credentials with model access are required either way.
