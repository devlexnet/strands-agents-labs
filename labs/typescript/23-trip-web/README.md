# Lab 23: Your call (TypeScript)

The trip planner from lab 20 as a web app, with you in the loop. You chat with the planner. It searches flights and hotels and shows the best ones as cards. You click the one you want, book it yourself on the airline's or hotel's site, and tell the page with "I booked it". The planner never books or pays. You end up with one page with the whole trip on it, in one of seven looks, to download or print on one A4 sheet.

The same app as the Python lab, with the same page in `web/`, the same api and the same limits.

- **The model offers, you choose.** `offer_options` turns search results into cards. A click calls `choose_flight` or `choose_hotel` directly with `agent.tool.<name>.invoke()`, without a model turn, and `recordDirectToolCall` puts the call in the conversation, so the agent sees your pick on its next turn.
- **Only you can say something is booked.** `markBooked` isn't a tool, so the model can't call it. The `KeepBookings` intervention stops the agent from swapping a part you've booked. In TypeScript, a direct tool call skips the interventions and the tool hooks, so the planner asks `swapsABooking` itself before it runs a click.
- **One turn at a time.** The api takes a lock on the trip in the table before it hands the turn to the worker. A second message gets a 409 until the first is done. A lock older than 6 minutes is taken over, since the worker's timeout is 5.
- **Searches cost money.** `SearchLimit` gives each trip a few searches and all trips together a few a day, and tells the model when they run out. Visitors who aren't signed in get one trip a day, counted with a salted hash of their address that's kept for a day.
- **Nothing the planner or Google writes goes on the page as HTML.** The page draws text only, and links must be web links.

A trip's id is 16 lowercase letters and digits. The TypeScript session manager only takes lowercase session ids, so the Python lab's mixed-case ids won't work here.

Run it on your machine, with saved search answers instead of real searches:

```bash
npm install
SERPAPI_REPLAY=.serpapi npm start   # http://localhost:8023
```

`SERPAPI_RECORD=.serpapi` with a `SERPAPI_API_KEY` saves the answers of real searches there first, one file per route and dates. The files are named like the Python lab's, so the two labs can replay each other's. Without either, set `SERPAPI_API_KEY` and every search is real. The page, the api and the worker run in one process, and trips are files in `.trips/`.

## On AWS

`deploy/cdk/app.ts` is the Python lab's CDK app in TypeScript: the page in S3, the api and worker in Lambda on Node.js 22, behind one CloudFront distribution. Trips are in DynamoDB and sessions in S3, both deleted after a week. The function URL only answers CloudFront, which signs every request with origin access control. That's why the page sends each request's SHA-256 in `x-amz-content-sha256`.

CDK bundles `handlers.ts` with esbuild for both functions, and bundles `travel-server.ts` next to the worker, which starts it with `node`, since Lambda has no `npx` or `tsx`. The AWS SDK isn't bundled: Lambda's Node runtime has it.

```bash
cd deploy/cdk
export CDK_DEFAULT_ACCOUNT=<your account>
# Optional, for your own domain: TRIPLLM_DOMAIN, TRIPLLM_ZONE_ID and TRIPLLM_ZONE_NAME.
npx aws-cdk synth    # read the template first
npx aws-cdk deploy --all
```

Then put your SerpApi key in the secret the deploy made. It never goes in the template, the function's settings or the repo:

```bash
aws secretsmanager put-secret-value --secret-id tripllm/serpapi-api-key --secret-string "<your key>"
```

The stacks have the same names as the Python lab's (`TripWeb`, `TripWebCertificate`), so a deploy of this app replaces the Python one in the same account and region. Deploy one lab's app or the other's, not both. `-c github_repo=<owner>/<repo>` adds the `GitHubDeploy` role, like in the Python lab.

Uses Amazon Bedrock, so AWS credentials with model access are required.
