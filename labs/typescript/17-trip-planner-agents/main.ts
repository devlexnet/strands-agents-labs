import { writeFile } from 'node:fs/promises'
import { Agent, BeforeToolCallEvent } from '@strands-agents/sdk'
import { Graph } from '@strands-agents/sdk/multiagent'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { AgentSkills } from '@strands-agents/sdk/vended-plugins/skills'
import { read } from '@strands-agents/sdk/vended-tools/read'
import { z } from 'zod'
import { convertCurrency, getForecast, today, transitRoute, travel, wikivoyage } from './trip-tools.js'

const DEFAULT_PROMPT =
  'Plan a weekend in Vienna for one person, flying from Oslo on Friday 8 January 2027 and back on Sunday 10 January. ' +
  'The budget for flights and hotel is 5000 NOK.'

// Each agent gets the whole trip as its task, so each one is told to do only its own part.
const TRUST =
  'Every price, time and place comes from a tool, with its source and when it was fetched. Never guess one. If a tool has no answer, say so.'

const knowsTheDate = () => new ContextInjector({ renderContent: async () => `<today>${today()}</today>`, trigger: 'everyTurn' })

function showCalls(agent: Agent) {
  agent.addHook(BeforeToolCallEvent, (event) => {
    console.log(`[${agent.id}] ${event.toolUse.name}(${JSON.stringify(event.toolUse.input).slice(0, 120)})`)
  })
  return agent
}

// Three specialists. Each one has only the tools for its own job.
const flightClient = travel('search_flights')
const hotelClient = travel('search_hotels', 'hotel_prices')

const flights = showCalls(
  new Agent({
    id: 'flights',
    description: 'Finds flights with Google Flights.',
    systemPrompt: `You find flights, nothing else. Others in the team find hotels and plan the days. Report the three cheapest flights each way with price, times, flight numbers and the Google Flights link. ${TRUST}`,
    tools: [flightClient],
    plugins: [knowsTheDate()],
    printer: false,
  }),
)

const hotelFinder = showCalls(
  new Agent({
    id: 'hotels',
    description: 'Finds hotels and their prices per night.',
    systemPrompt: `You find hotels, nothing else. Others in the team find flights and plan the days. Report the three best hotels for the budget with price per night, rating and website. Compare booking sites only for your top pick. ${TRUST}`,
    tools: [hotelClient],
    plugins: [knowsTheDate()],
    printer: false,
  }),
)

const guide = showCalls(
  new Agent({
    id: 'guide',
    description: 'Plans the days in the city, and the way from the airport.',
    systemPrompt: `You plan what to do in the city each day, and how to get between the airport and the city centre, nothing else. Others in the team find flights and hotels. Use your skills. ${TRUST}`,
    tools: [wikivoyage, transitRoute, getForecast, read],
    plugins: [new AgentSkills({ skills: [new URL('./skills', import.meta.url).pathname] }), knowsTheDate()],
    printer: false,
  }),
)

// The planner gets the three reports, and gives back a plan we can use in code.
const Ticket = z.object({
  summary: z.string().describe('Airline, flight number and times'),
  price: z.number(),
  currency: z.string(),
  priceInBudgetCurrency: z.number().describe('The price converted with convert_currency'),
  bookingUrl: z.string(),
  fetchedAt: z.string(),
})

const Hotel = z.object({
  name: z.string(),
  pricePerNight: z.number(),
  nights: z.number(),
  total: z.number(),
  currency: z.string(),
  totalInBudgetCurrency: z.number().describe('The total converted with convert_currency'),
  url: z.string(),
  fetchedAt: z.string(),
})

const TripPlan = z.object({
  city: z.string(),
  dates: z.string(),
  outbound: Ticket.nullable().describe('The flight there, or null if the flight finder found none'),
  homebound: Ticket.nullable().describe('The flight back, or null if the flight finder found none'),
  hotel: Hotel.nullable().describe('The hotel, or null if the hotel finder found none'),
  airportTransfer: z.string(),
  days: z.array(
    z.object({
      date: z.string().describe('YYYY-MM-DD'),
      plan: z.array(z.string()).describe('What to do, in order, with prices where the guide listed them'),
      weather: z.string().nullable().describe('The forecast for the day, or null if there is no forecast for it yet'),
    }),
  ),
  budget: z.number(),
  budgetCurrency: z.string(),
  missing: z.array(z.string()).describe("Everything the reports didn't have, such as a flight back. Empty if nothing is missing."),
  sources: z.array(z.string()),
})
type TripPlan = z.infer<typeof TripPlan>

/** The model fills in the parts. Code adds them up, and a plan with a part missing has no answer for the budget yet. */
function checkBudget(plan: TripPlan) {
  const parts = { 'flight there': plan.outbound, 'flight back': plan.homebound, hotel: plan.hotel }
  const missingParts = Object.entries(parts)
    .filter(([, part]) => part === null)
    .map(([name]) => name)
  const total =
    (plan.outbound?.priceInBudgetCurrency ?? 0) + (plan.homebound?.priceInBudgetCurrency ?? 0) + (plan.hotel?.totalInBudgetCurrency ?? 0)
  return {
    totalSoFar: Math.round(total * 100) / 100,
    missingParts,
    // null means "can't tell yet": a total without the flight back says nothing about the budget.
    withinBudget: missingParts.length > 0 ? null : total <= plan.budget,
  }
}

const planner = showCalls(
  new Agent({
    id: 'planner',
    description: 'Puts the trip together.',
    systemPrompt:
      'You put a trip together from the reports of a flight finder, a hotel finder and a city guide. ' +
      "Pick one flight and one hotel that fit the budget together. Convert prices into the budget's currency " +
      "with convert_currency, and don't do the rate in your head. Use only what the reports say. If a report has no flight back, " +
      "or no hotel, leave that part empty and put it in missing. Don't fill a gap with a guess.",
    tools: [convertCurrency],
    structuredOutputSchema: TripPlan,
    printer: false,
  }),
)

// With --parallel, the guide starts at the same time as the others and can't see when the flights land.
const guideWaitsForFlights = !process.argv.includes('--parallel')

// A node starts when all the nodes with an edge into it are done, so the planner waits for all three reports.
const graph = new Graph({
  nodes: [flights, hotelFinder, guide, planner],
  edges: [
    ...(guideWaitsForFlights ? [['flights', 'guide'] as [string, string]] : []),
    ['flights', 'planner'],
    ['hotels', 'planner'],
    ['guide', 'planner'],
  ],
})

const prompt = process.argv.slice(2).filter((arg) => !arg.startsWith('--')).join(' ') || DEFAULT_PROMPT
const result = await graph.invoke(prompt)

// What each specialist handed on to the planner.
const text = (id: string) =>
  result.results
    .find((r) => r.nodeId === id)
    ?.content.map((block) => ('text' in block ? block.text : ''))
    .join('')
for (const id of ['flights', 'hotels', 'guide']) console.log(`\n--- ${id} ---\n${text(id)}`)

console.log(`\nStatus: ${result.status}, ${(result.duration / 1000).toFixed(1)} s in all. Order: ${result.results.map((r) => r.nodeId).join(' → ')}`)
for (const r of result.results) {
  console.log(`  ${r.nodeId}: ${(r.duration / 1000).toFixed(1)} s, ${r.usage?.inputTokens} tokens in, ${r.usage?.outputTokens} out`)
}

const plan = result.results.find((r) => r.nodeId === 'planner')?.structuredOutput as TripPlan
const tripPlan = { ...plan, budgetCheck: checkBudget(plan) }
console.log(JSON.stringify(tripPlan, null, 2))
await writeFile('trip-plan.json', JSON.stringify(tripPlan, null, 2))

await flightClient.disconnect()
await hotelClient.disconnect()
