// The Lambda that plans a trip. The api function starts it, and never waits for it.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager'
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { loadPrices } from '../costs.js'
import { TraceTree } from '../trace-tree.js'

const TABLE = process.env.TRIPS_TABLE!
const BUCKET = process.env.TRIPS_BUCKET!
const DOCUMENT = process.env.DOCUMENT_FUNCTION!

const s3 = new S3Client({})
const lambda = new LambdaClient({})
const trips = DynamoDBDocumentClient.from(new DynamoDBClient({}))

// The SerpApi key is in Secrets Manager, and the function's settings only say where. We read it once per container,
// before the team starts the travel server, which gets it from our environment like on our machine.
const secret = await new SecretsManagerClient({}).send(new GetSecretValueCommand({ SecretId: process.env.SERPAPI_SECRET_ARN }))
process.env.SERPAPI_API_KEY = secret.SecretString

// Set up once per Lambda container, before any agent exists. The same tracing as on our machine.
const tree = new TraceTree(await loadPrices())
const provider = new NodeTracerProvider({
  spanProcessors: [tree, ...(process.env.OTEL_EXPORTER_OTLP_ENDPOINT ? [new BatchSpanProcessor(new OTLPTraceExporter())] : [])],
})
provider.register()

const { buildTeam } = await import('../team.js')

export async function handler(event: { tripId: string }) {
  const { tripId } = event
  const { Item: trip } = await trips.send(new GetCommand({ TableName: TABLE, Key: { tripId } }))
  // A warm container keeps the spans of the last trip. Start from nothing.
  tree.spans = []
  const team = buildTeam()

  try {
    const result = await team.graph.invoke(trip!.request)
    const plan = result.results.find((r) => r.nodeId === 'planner')?.structuredOutput as any
    if (!plan) throw new Error(`The planner gave no plan. The team ended with ${result.status}.`)

    // The document function runs the Python script the sandbox agent wrote. Lambda's Node runtime has no Python.
    const rendered = await lambda.send(new InvokeCommand({ FunctionName: DOCUMENT, Payload: JSON.stringify({ plan }) }))
    const answer = JSON.parse(new TextDecoder().decode(rendered.Payload))
    if (rendered.FunctionError) throw new Error(`The document function failed: ${answer.errorMessage}`)

    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: `trips/${tripId}/trip-plan.json`,
        Body: JSON.stringify(plan, null, 2),
        ContentType: 'application/json',
      }),
    )
    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: `trips/${tripId}/travel-document.html`,
        Body: answer.html,
        ContentType: 'text/html; charset=utf-8',
      }),
    )

    const usageByModel = Object.fromEntries(tree.totals())
    const cost = [...tree.totals().values()].reduce((sum, row) => sum + row.cost, 0)
    await trips.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { tripId },
        UpdateExpression: 'SET #s = :s, documentKey = :d, costUsd = :c, usageByModel = :u, withinBudget = :w, finishedAt = :f',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: {
          ':s': 'done',
          ':d': `trips/${tripId}/travel-document.html`,
          ':c': Math.round(cost * 10_000) / 10_000,
          ':u': usageByModel,
          ':w': Boolean(plan.withinBudget),
          ':f': Math.floor(Date.now() / 1000),
        },
      }),
    )
  } catch (error) {
    await trips.send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { tripId },
        UpdateExpression: 'SET #s = :s, #e = :e',
        ExpressionAttributeNames: { '#s': 'status', '#e': 'error' },
        ExpressionAttributeValues: { ':s': 'failed', ':e': String(error).slice(0, 500) },
      }),
    )
    throw error
  } finally {
    // A warm container lives on after the trip. Stop the travel servers, or each trip leaves two behind.
    await team.close()
    // Lambda freezes the process when the handler returns. Send the spans before that.
    await provider.forceFlush()
  }
}
