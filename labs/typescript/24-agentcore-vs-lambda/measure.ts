// Send the same turns to both hosts, and print what each one took and what the host part of it costs.
//
// npx tsx measure.ts --function=<LambdaFunctionName> --runtime=<AgentRuntimeArn> --runs=3 [--stop]
//
// With --stop, each AgentCore session is stopped after its last turn. Without it, AgentCore keeps the session's
// microVM until it has been idle for 15 minutes, and bills its CPU and memory for that time too.
//
// Each run starts a new trip: turn 1 in a new session, then turn 2 in the same one. That costs model tokens on every
// turn, on both hosts. The model's cost is the same on both, so it isn't in the sums here. Only the host's is.
import { randomUUID } from 'node:crypto'
import { BedrockAgentCoreClient, InvokeAgentRuntimeCommand, StopRuntimeSessionCommand } from '@aws-sdk/client-bedrock-agentcore'
import { CloudWatchClient, GetMetricStatisticsCommand } from '@aws-sdk/client-cloudwatch'
import { GetFunctionConfigurationCommand, InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda'
import { loadPrices } from './prices.js'

const TURNS = [
  'Plan a trip from Oslo (OSL) to Vienna (VIE), 8 to 11 January 2027, for two, budget 12000 NOK. Start the trip and find the typical weather.',
  'Plan the days.',
]

const args = Object.fromEntries(process.argv.slice(2).filter((arg) => arg.includes('=')).map((arg) => arg.replace(/^-+/, '').split('=', 2)))
const fn: string = args.function
const runtimeArn: string = args.runtime
const runs = Number(args.runs ?? 3)
const stop = process.argv.includes('--stop')
const region: string = args.region ?? runtimeArn.split(':')[3]

// A turn can take more than a minute. Wait up to 15 minutes, and never retry: a retry would run the turn twice.
const once = { region, maxAttempts: 1, requestHandler: { requestTimeout: 900_000, connectionTimeout: 10_000 } }
const lambda = new LambdaClient(once)
const agentcore = new BedrockAgentCoreClient(once)
const cloudwatch = new CloudWatchClient({ region })
const prices = await loadPrices(region)
const memoryMb = (await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: fn }))).MemorySize!

// AgentCore wants at least 33 characters. The same id works for the S3 session on both hosts.
const newSession = () => `trip-${randomUUID().replaceAll('-', '')}`

async function onLambda(sessionId: string, prompt: string) {
  const started = performance.now()
  const response = await lambda.send(
    new InvokeCommand({
      FunctionName: fn,
      Payload: JSON.stringify({ sessionId, prompt }),
      // The last 4 KB of the log, with the REPORT line: what Lambda measured and billed.
      LogType: 'Tail',
    }),
  )
  const seconds = (performance.now() - started) / 1000
  const answer = JSON.parse(new TextDecoder().decode(response.Payload))
  if (response.FunctionError) throw new Error(`Lambda failed: ${JSON.stringify(answer)}`)
  const report = Buffer.from(response.LogResult!, 'base64').toString().split('REPORT').at(-1)!
  const read = (key: string) => Number(report.match(new RegExp(`${key}: ([\\d.]+)`))?.[1] ?? NaN)
  const billedMs = read('Billed Duration')
  const cost = (billedMs / 1000) * (memoryMb / 1024) * prices.lambdaGbSecond + prices.lambdaRequest
  return { clientS: seconds.toFixed(2), billedMs, initMs: read('Init Duration'), maxMb: read('Max Memory Used'), hostUsd: cost.toFixed(6), tokens: answer.usage?.totalTokens }
}

async function onAgentCore(sessionId: string, prompt: string) {
  const started = performance.now()
  const response = await agentcore.send(
    new InvokeAgentRuntimeCommand({
      agentRuntimeArn: runtimeArn,
      runtimeSessionId: sessionId,
      payload: new TextEncoder().encode(JSON.stringify({ prompt })),
      contentType: 'application/json',
      accept: 'application/json',
    }),
  )
  const answer = JSON.parse(await response.response!.transformToString())
  const seconds = (performance.now() - started) / 1000
  return { clientS: seconds.toFixed(2), tokens: answer.usage?.totalTokens }
}

// The vCPU-hours and GB-hours AgentCore says the runtime used, the units it bills in. They can be up to an hour late.
async function agentcoreMetrics(since: Date) {
  const lines: string[] = []
  for (const [metric, price] of [['CPUUsed-vCPUHours', prices.agentcoreVcpuHour], ['MemoryUsed-GBHours', prices.agentcoreGbHour]] as const) {
    const { Datapoints = [] } = await cloudwatch.send(
      new GetMetricStatisticsCommand({
        Namespace: 'AWS/Bedrock-AgentCore',
        MetricName: metric,
        Dimensions: [
          { Name: 'Service', Value: 'AgentCore.Runtime' },
          { Name: 'Resource', Value: runtimeArn },
        ],
        StartTime: since,
        EndTime: new Date(Date.now() + 5 * 60_000),
        Period: 60,
        Statistics: ['Sum'],
      }),
    )
    const total = Datapoints.reduce((sum, point) => sum + (point.Sum ?? 0), 0)
    lines.push(Datapoints.length ? `  ${metric}: ${total}  -> $${(total * price).toFixed(6)}` : `  ${metric}: none yet. It can take up to an hour: run with --runs=0 later to look again.`)
  }
  return lines
}

const startedAt = new Date()
console.log(`Prices for ${region}: Lambda $${prices.lambdaGbSecond} per GB-second and $${prices.lambdaRequest} per request,`)
console.log(`AgentCore $${prices.agentcoreVcpuHour} per vCPU-hour and $${prices.agentcoreGbHour} per GB-hour.\n`)

for (let run = 1; run <= runs; run++) {
  for (const [host, call] of [['lambda', onLambda], ['agentcore', onAgentCore]] as const) {
    const sessionId = newSession()
    for (const [i, prompt] of TURNS.entries()) {
      const row: Record<string, unknown> = await call(sessionId, prompt)
      const shown = Object.entries(row).filter(([, value]) => value !== undefined && !Number.isNaN(value))
      console.log(`run ${run} ${host.padEnd(9)} turn ${i + 1}: ${shown.map(([key, value]) => `${key} ${value}`).join(', ')}`)
    }
    if (stop && host === 'agentcore') {
      // The trip is done: give the microVM back now, instead of when the idle timeout ends it.
      await agentcore.send(new StopRuntimeSessionCommand({ agentRuntimeArn: runtimeArn, runtimeSessionId: sessionId }))
    }
  }
}

console.log(`\nLambda, ${memoryMb} MB: host cost is billed ms x ${memoryMb / 1024} GB x the GB-second price, plus the request price.`)
console.log('AgentCore bills the CPU and memory the sessions use, per second. All runs together, from CloudWatch:')
console.log((await agentcoreMetrics(new Date(startedAt.getTime() - 3_600_000))).join('\n'))
