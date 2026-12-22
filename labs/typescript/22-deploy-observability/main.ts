import { writeFile } from 'node:fs/promises'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { loadPrices } from './costs.js'
import { TraceTree } from './trace-tree.js'

// Set up tracing before any agent exists. Every agent, model call and tool call becomes a span.
const prices = await loadPrices()
const tree = new TraceTree(prices)
const provider = new NodeTracerProvider({
  spanProcessors: [
    tree,
    // With --otlp, also send the spans to an OpenTelemetry collector, like Jaeger on localhost:4318.
    ...(process.argv.includes('--otlp') ? [new BatchSpanProcessor(new OTLPTraceExporter())] : []),
  ],
})
// register() also sets up the context, so each span knows its parent.
provider.register()

// The team is imported after the tracer, on purpose.
const { DEFAULT_PROMPT, flightClient, graph, hotelClient } = await import('./team.js')

const prompt = process.argv.slice(2).filter((arg) => !arg.startsWith('--')).join(' ') || DEFAULT_PROMPT
const result = await graph.invoke(prompt)

console.log(`\nStatus: ${result.status}\n`)
tree.print()

console.log(`\nPrices from the AWS price list for ${prices.region}, published ${prices.version}, in dollars per million tokens.`)
let total = 0
for (const [model, row] of tree.totals()) {
  const tokensIn = row.inputTokens.toLocaleString('en')
  const tokensOut = row.outputTokens.toLocaleString('en')
  console.log(`  ${model}: ${row.calls} calls, ${tokensIn} in, ${tokensOut} out, $${row.cost.toFixed(4)}`)
  total += row.cost
}
console.log(`This trip cost $${total.toFixed(4)} to plan.`)

const plan = result.results.find((r) => r.nodeId === 'planner')?.structuredOutput
await writeFile('trip-plan.json', JSON.stringify(plan, null, 2))
await provider.shutdown()
await flightClient.disconnect()
await hotelClient.disconnect()
