// The trip team from lab 17. Each function makes a fresh agent, on the model it's given.
import { Agent, BeforeToolCallEvent, type Model, type ModelRouter } from '@strands-agents/sdk'
import { Graph } from '@strands-agents/sdk/multiagent'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { AgentSkills } from '@strands-agents/sdk/vended-plugins/skills'
import { read } from '@strands-agents/sdk/vended-tools/read'
import { z } from 'zod'
import { convertCurrency, getForecast, today, transitRoute, travel, wikivoyage } from './trip-tools.js'

type AnyModel = Model | ModelRouter

const TRUST =
  'Every price, time and place comes from a tool, with its source and when it was fetched. Never guess one. If a tool has no answer, say so.'

const knowsTheDate = () => new ContextInjector({ renderContent: async () => `<today>${today()}</today>`, trigger: 'everyTurn' })

function showCalls(agent: Agent) {
  agent.addHook(BeforeToolCallEvent, (event) => {
    console.log(`  [${agent.id}] ${event.toolUse.name}(${JSON.stringify(event.toolUse.input).slice(0, 100)})`)
  })
  return agent
}

export function flights(model: AnyModel) {
  const agent = new Agent({
    id: 'flights',
    model,
    systemPrompt: `You find flights, nothing else. Others in the team find hotels and plan the days. Report the three cheapest flights each way with price, times, flight numbers and the Google Flights link. ${TRUST}`,
    tools: [travel('search_flights')],
    plugins: [knowsTheDate()],
    printer: false,
  })
  return showCalls(agent)
}

export function hotelFinder(model: AnyModel) {
  return showCalls(
    new Agent({
      id: 'hotels',
      model,
      systemPrompt: `You find hotels, nothing else. Others in the team find flights and plan the days. Report the three best hotels for the budget with price per night, rating and website. Compare booking sites only for your top pick. ${TRUST}`,
      tools: [travel('search_hotels', 'hotel_prices')],
      plugins: [knowsTheDate()],
      printer: false,
    }),
  )
}

export function guide(model: AnyModel) {
  return showCalls(
    new Agent({
      id: 'guide',
      model,
      systemPrompt: `You plan what to do in the city each day, and how to get between the airport and the city centre, nothing else. Others in the team find flights and hotels. Use your skills. ${TRUST}`,
      tools: [wikivoyage, transitRoute, getForecast, read],
      plugins: [new AgentSkills({ skills: [new URL('./skills', import.meta.url).pathname] }), knowsTheDate()],
      printer: false,
    }),
  )
}

export const TripPlan = z.object({
  city: z.string(),
  dates: z.string(),
  flight: z.object({
    summary: z.string().describe('Airline, flight numbers and times, both ways'),
    price: z.number(),
    currency: z.string(),
    bookingUrls: z.array(z.string()).describe('One link per ticket'),
    fetchedAt: z.string(),
  }),
  hotel: z.object({
    name: z.string(),
    pricePerNight: z.number(),
    nights: z.number(),
    total: z.number(),
    currency: z.string(),
    url: z.string(),
    fetchedAt: z.string(),
  }),
  airportTransfer: z.string(),
  days: z.array(
    z.object({
      date: z.string().describe('YYYY-MM-DD'),
      plan: z.array(z.string()).describe('What to do, in order, with prices where the guide listed them'),
      weather: z.string().nullable().describe('The forecast for the day, or null if there is no forecast for it yet'),
    }),
  ),
  totalCost: z.number().describe("Flight plus hotel, in the budget's currency"),
  budget: z.number(),
  budgetCurrency: z.string(),
  withinBudget: z.boolean(),
  sources: z.array(z.string()),
})

export function planner(model: AnyModel) {
  return showCalls(
    new Agent({
      id: 'planner',
      model,
      systemPrompt:
        'You put a trip together from the reports of a flight finder, a hotel finder and a city guide. ' +
        "Pick one flight and one hotel that fit the budget together. Convert prices into the budget's currency " +
        "with convert_currency, and don't do the rate in your head. Use only what the reports say. If something is missing, say so.",
      tools: [convertCurrency],
      structuredOutputSchema: TripPlan,
      printer: false,
    }),
  )
}

// modelFor gives each member its own model, by name.
export function wholeTeam(modelFor: (name: string) => AnyModel) {
  return new Graph({
    nodes: [flights(modelFor('flights')), hotelFinder(modelFor('hotels')), guide(modelFor('guide')), planner(modelFor('planner'))],
    edges: [
      ['flights', 'guide'],
      ['flights', 'planner'],
      ['hotels', 'planner'],
      ['guide', 'planner'],
    ],
  })
}
