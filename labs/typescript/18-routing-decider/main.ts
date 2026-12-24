import {
  BedrockModel,
  ClassifierStrategy,
  LLMDecisionModel,
  ModelRouter,
  RoutingCandidate,
  Uncertain,
  type RoutingContext,
} from '@strands-agents/sdk'
import * as team from './team.js'
import { closeAll } from './trip-tools.js'

const QUICK = 'global.anthropic.claude-haiku-4-5-20251001-v1:0'
const CAREFUL = 'global.anthropic.claude-sonnet-4-6'

const REQUESTS = [
  "What's the cheapest flight from Oslo to Vienna on Friday 8 January 2027?",
  'I land at Vienna airport at 11:15 on Friday 8 January 2027. How do I get to Stephansplatz?',
  'Find me a well-rated hotel in Vienna for 8 to 10 January 2027, under 100 euros a night.',
  'Plan a weekend in Vienna for one person, flying from Oslo on Friday 8 January 2027 and back on Sunday 10 January. ' +
    'The budget for flights and hotel is 5000 NOK.',
  'Is it worth it?',
]

// One closed question, answered by a small, fast model. The question says what each choice does,
// because the model only knows what we tell it.
const decider = new LLMDecisionModel({ model: new BedrockModel({ modelId: QUICK, strictTools: true }) })
const WHO = {
  part: {
    question:
      'Which part of the trip team should handle this request? ' +
      'flights: finds flights and their prices. ' +
      'hotels: finds hotels and their prices. ' +
      'guide: what to see, do and eat in a city, the weather, and public transport between the airport and the city. ' +
      'whole_trip: plans a complete trip, with flights, a hotel and what to do each day.',
    choices: ['flights', 'hotels', 'guide', 'whole_trip'],
  },
} as const

// Prints which model the router picked, then passes the choice on.
class ShowChoice {
  constructor(
    private readonly strategy: ClassifierStrategy,
    private readonly who: string,
  ) {}

  async select(context: RoutingContext) {
    const choice = await this.strategy.select(context)
    console.log(`  [router] ${this.who} gets the ${choice?.name ?? 'default'} model`)
    return choice
  }
}

// Each request goes to the cheapest model that can handle it. A small model makes the choice.
function quickOrCareful(who: string) {
  if (process.argv.includes('--careful')) {
    // To compare: skip the router, and give every agent the careful model.
    console.log(`  [router] ${who} gets the careful model, because of --careful`)
    return new BedrockModel({ modelId: CAREFUL })
  }
  return new ModelRouter(
    [
      new RoutingCandidate({ model: new BedrockModel({ modelId: QUICK }), name: 'quick', description: 'Fast and cheap. One search and a short report.' }),
      new RoutingCandidate({
        model: new BedrockModel({ modelId: CAREFUL }),
        name: 'careful',
        description: 'Slower and costs more. For comparing many options, budgets, and planning several days.',
      }),
    ],
    { strategy: new ShowChoice(new ClassifierStrategy(new BedrockModel({ modelId: QUICK, strictTools: true })), who) },
  )
}

const SPECIALISTS = { flights: team.flights, hotels: team.hotelFinder, guide: team.guide }

async function handle(request: string) {
  console.log(`\n> ${request}`)
  const started = performance.now()
  const decision = await decider.ask(request, WHO)
  const part = decision.answers.part
  console.log(`  [decider] ${part} (${decision.metadata.latencyMs} ms, ${decision.usage?.inputTokens} tokens in)`)

  let usage = { inputTokens: 0, outputTokens: 0 }
  if (part instanceof Uncertain) {
    // Not sure is an answer too. Better to ask than to run the whole team on a guess.
    console.log('  Not sure what you mean. Is it the flights, the hotel, the city, or the whole trip?')
  } else if (part === 'whole_trip') {
    const result = await team.wholeTeam(quickOrCareful).invoke(request)
    usage = result.usage
    const plan = result.results.find((r) => r.nodeId === 'planner')?.structuredOutput
    console.log(`  The team's plan: ${JSON.stringify(plan).slice(0, 300)}...`)
  } else {
    const agent = SPECIALISTS[part](quickOrCareful(part))
    const result = await agent.invoke(request)
    usage = result.metrics?.accumulatedUsage ?? usage
    console.log('  ' + String(result).trim().replaceAll('\n', '\n  '))
  }

  return {
    request: request.slice(0, 50),
    part: part instanceof Uncertain ? 'uncertain' : part,
    seconds: ((performance.now() - started) / 1000).toFixed(1),
    tokensIn: (decision.usage?.inputTokens ?? 0) + usage.inputTokens,
    tokensOut: (decision.usage?.outputTokens ?? 0) + usage.outputTokens,
  }
}

const requests = process.argv.slice(2).filter((arg) => !arg.startsWith('--'))
const rows = []
for (const request of requests.length ? requests : REQUESTS) rows.push(await handle(request))

console.log('\nrequest                                            part        time   tokens in  out')
for (const row of rows) {
  console.log(
    `${row.request.padEnd(50)} ${row.part.padEnd(11)} ${row.seconds.padStart(5)} s ${String(row.tokensIn).padStart(9)} ${String(row.tokensOut).padStart(5)}`,
  )
}

await closeAll()
