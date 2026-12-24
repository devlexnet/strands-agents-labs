// Two Lambda functions: one takes trip requests, the other plans them.
//
// POST /trips  {"request": "Plan a weekend in Vienna ..."}  ->  202 {"tripId": "..."}
// GET  /trips/<tripId>                                      ->  the status, the cost, and a link to the document
//
// Planning takes a minute or more, so this function only writes the request to DynamoDB and starts
// the worker, which runs the team, writes the plan and the document to S3, and the cost to DynamoDB.
import { randomUUID } from 'node:crypto'
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { DynamoDBDocumentClient, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

const TABLE = process.env.TRIPS_TABLE!
const BUCKET = process.env.TRIPS_BUCKET!
const WORKER = process.env.WORKER_FUNCTION!
const DAYS_TO_KEEP = 30

const s3 = new S3Client({})
const lambda = new LambdaClient({})
const trips = DynamoDBDocumentClient.from(new DynamoDBClient({}))

type UrlEvent = { requestContext: { http: { method: string } }; rawPath: string; body?: string }

const answer = (statusCode: number, body: object) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// The Lambda behind the function URL.
export async function handler(event: UrlEvent) {
  const method = event.requestContext.http.method
  const path = event.rawPath.replace(/\/$/, '')

  if (method === 'POST' && path === '/trips') {
    let request = ''
    try {
      request = String(JSON.parse(event.body || '{}').request ?? '').trim()
    } catch {}
    if (!request || request.length > 1000) return answer(400, { error: 'Send {"request": "..."}, up to 1000 characters.' })
    const tripId = randomUUID().replaceAll('-', '')
    const now = Math.floor(Date.now() / 1000)
    await trips.send(
      new PutCommand({
        TableName: TABLE,
        Item: { tripId, status: 'planning', request, createdAt: now, expiresAt: now + DAYS_TO_KEEP * 86_400 },
      }),
    )
    // Event means: start the worker and don't wait for it.
    await lambda.send(new InvokeCommand({ FunctionName: WORKER, InvocationType: 'Event', Payload: JSON.stringify({ tripId }) }))
    return answer(202, { tripId, status: 'planning' })
  }

  if (method === 'GET' && path.startsWith('/trips/')) {
    const { Item: trip } = await trips.send(new GetCommand({ TableName: TABLE, Key: { tripId: path.slice('/trips/'.length) } }))
    if (!trip) return answer(404, { error: 'No such trip.' })
    if (trip.status === 'done') {
      // The bucket is private. A link that works for an hour is all anyone gets.
      trip.documentUrl = await getSignedUrl(s3, new GetObjectCommand({ Bucket: BUCKET, Key: trip.documentKey }), { expiresIn: 3600 })
    }
    return answer(200, trip)
  }

  return answer(404, { error: 'POST /trips or GET /trips/<tripId>' })
}
