// Collects the spans Strands makes, and prints them as a tree with time, tokens and cost.
import type { ReadableSpan, SpanProcessor } from '@opentelemetry/sdk-trace-base'
import { cost, type Prices, type Usage } from './costs.js'

type Row = { calls: number; inputTokens: number; outputTokens: number; cost: number }

const seconds = (span: ReadableSpan) => span.duration[0] + span.duration[1] / 1e9
const nanos = (span: ReadableSpan) => span.startTime[0] * 1e9 + span.startTime[1]

export class TraceTree implements SpanProcessor {
  spans: ReadableSpan[] = []
  constructor(private prices: Prices) {}

  onStart(): void {}
  onEnd(span: ReadableSpan): void {
    this.spans.push(span)
  }
  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {}

  /** Tokens of one model call. Strands counts cached tokens in input_tokens, the price list doesn't. */
  usage(span: ReadableSpan): Usage {
    const attributes = span.attributes
    const cacheRead = Number(attributes['gen_ai.usage.cache_read.input_tokens'] ?? 0)
    const cacheWrite = Number(attributes['gen_ai.usage.cache_creation.input_tokens'] ?? 0)
    return {
      inputTokens: Number(attributes['gen_ai.usage.input_tokens'] ?? 0) - cacheRead - cacheWrite,
      outputTokens: Number(attributes['gen_ai.usage.output_tokens'] ?? 0),
      cacheReadInputTokens: cacheRead,
      cacheWriteInputTokens: cacheWrite,
    }
  }

  /** Tokens and dollars per model, over every model call in the trace. */
  totals(): Map<string, Row> {
    const byModel = new Map<string, Row>()
    for (const span of this.spans.filter((s) => s.name === 'chat')) {
      const model = String(span.attributes['gen_ai.request.model'])
      const usage = this.usage(span)
      const row = byModel.get(model) ?? { calls: 0, inputTokens: 0, outputTokens: 0, cost: 0 }
      row.calls += 1
      row.inputTokens += usage.inputTokens + usage.cacheReadInputTokens + usage.cacheWriteInputTokens
      row.outputTokens += usage.outputTokens
      row.cost += cost(model, usage, this.prices)
      byModel.set(model, row)
    }
    return byModel
  }

  print(): void {
    const ids = new Set(this.spans.map((s) => s.spanContext().spanId))
    const children = new Map<string | undefined, ReadableSpan[]>()
    for (const span of [...this.spans].sort((a, b) => nanos(a) - nanos(b))) {
      const parentId = span.parentSpanContext?.spanId
      const key = parentId && ids.has(parentId) ? parentId : undefined
      children.set(key, [...(children.get(key) ?? []), span])
    }
    const kids = (span: ReadableSpan) => children.get(span.spanContext().spanId) ?? []

    // Tokens in, tokens out and dollars for a span and everything under it.
    const spent = (span: ReadableSpan): [number, number, number] => {
      if (span.name === 'chat') {
        const usage = this.usage(span)
        const tokensIn = usage.inputTokens + usage.cacheReadInputTokens + usage.cacheWriteInputTokens
        return [tokensIn, usage.outputTokens, cost(String(span.attributes['gen_ai.request.model']), usage, this.prices)]
      }
      const sum: [number, number, number] = [0, 0, 0]
      for (const [tokensIn, tokensOut, dollars] of kids(span).map(spent)) {
        sum[0] += tokensIn
        sum[1] += tokensOut
        sum[2] += dollars
      }
      return sum
    }

    const show = (span: ReadableSpan, depth: number): void => {
      // A cycle is one turn of the agent loop. Leave it out, and show what happened in it.
      if (span.name === 'execute_event_loop_cycle' || span.name === 'execute_agent_loop_cycle') {
        for (const child of kids(span)) show(child, depth)
        return
      }
      let line = `${'  '.repeat(depth)}${span.name.padEnd(44 - 2 * depth)} ${seconds(span).toFixed(1).padStart(6)} s`
      const [tokensIn, tokensOut, dollars] = spent(span)
      if (tokensIn || tokensOut) {
        line += `  ${tokensIn.toLocaleString('en').padStart(7)} in ${tokensOut.toLocaleString('en').padStart(6)} out  $${dollars.toFixed(4)}`
      }
      if (span.status.code === 2) line += '  ERROR'
      console.log(line)
      for (const child of kids(span)) show(child, depth + 1)
    }
    for (const root of children.get(undefined) ?? []) show(root, 0)
  }
}
