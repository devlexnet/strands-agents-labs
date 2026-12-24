// The two Lambda functions. The api answers the page, and the worker runs the agent, one turn per invoke.
// CDK bundles this file for both functions. The agent is only loaded by the worker.
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { handle } from './api.js'
import { openStore } from './store.js'

const store = openStore('/tmp/.trips')
const lambda = new LambdaClient({})
const secrets = new SecretsManagerClient({})

async function secret(arn: string) {
  const { SecretString } = await secrets.send(new GetSecretValueCommand({ SecretId: arn }))
  return SecretString!
}

if (process.env.VISITOR_SALT_SECRET_ARN) {
  // The salt for the visitor hashes is a secret too: with a known salt, an address could be found from its hash.
  process.env.VISITOR_SALT = await secret(process.env.VISITOR_SALT_SECRET_ARN)
}

async function send(tripId: string, event: unknown) {
  await lambda.send(
    new InvokeCommand({
      FunctionName: process.env.WORKER_FUNCTION,
      InvocationType: 'Event', // don't wait: a turn can take minutes, and the page asks for the trip until it's done
      Payload: JSON.stringify({ tripId, event }),
    }),
  )
}

interface FunctionUrlEvent {
  requestContext: { http: { method: string; path: string; sourceIp: string } }
  headers?: Record<string, string>
  body?: string
  isBase64Encoded?: boolean
}

export async function apiHandler(event: FunctionUrlEvent) {
  const { http } = event.requestContext
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : (event.body ?? '')
  let body: unknown = {}
  try {
    body = raw ? JSON.parse(raw) : {}
  } catch {}
  // CloudFront is in front, so the visitor's address comes in this header, as "ip:port".
  const viewer = event.headers?.['cloudfront-viewer-address'] ?? http.sourceIp
  const ip = viewer.slice(0, viewer.lastIndexOf(':') > 0 ? viewer.lastIndexOf(':') : undefined)
  const path = http.path.replace(/^\/api/, '')
  const [status, payload] = await handle(store, send, http.method, path, body && typeof body === 'object' ? body : {}, ip)
  return {
    statusCode: status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(payload),
  }
}

let keyLoaded = false

export async function workerHandler(event: { tripId: string; event: unknown }) {
  if (!keyLoaded && process.env.SERPAPI_SECRET_ARN) {
    // The key stays in Secrets Manager. The worker reads it once per cold start, and only the worker can.
    process.env.SERPAPI_API_KEY = await secret(process.env.SERPAPI_SECRET_ARN)
    keyLoaded = true
  }
  // After the key is set, since the travel server gets it from the environment.
  const { run } = await import('./planner.js')
  await run(store, event.tripId, event.event)
}
