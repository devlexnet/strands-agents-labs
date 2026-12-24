import { writeFileSync } from 'node:fs'
import { AfterInvocationEvent, AfterToolCallEvent, Agent, BeforeToolCallEvent, FileStorage, SessionManager } from '@strands-agents/sdk'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { checkForecast, chooseFlight, chooseHotel, planDays, rememberSearches, startTrip, typicalWeather } from './trip.js'
import { closeAll, today, transitRoute, travel, wikivoyage } from './trip-tools.js'

const SYSTEM_PROMPT = `You plan one trip with the user, over many conversations. The trip file is the plan, so keep it up to date.
Use the trip tools to change it: start_trip, choose_flight, choose_hotel, typical_weather, check_forecast and plan_days.
Only choose flights and hotels you found with search_flights and search_hotels. Choosing puts them in the trip. You can't book anything.
Plan the days for the weather you have, and give each outdoor day an indoor alternative.
When a forecast comes in, plan the days again for it.
Every price, time and place comes from a tool. Never guess one. If a tool has no answer, say so.`

const tripArg = process.argv.find((arg) => arg.startsWith('--trip='))
const tripId = tripArg?.split('=')[1] ?? 'vienna'
const prompt = process.argv.slice(2).filter((arg) => !arg.startsWith('--trip=')).join(' ')

const agent = new Agent({
  systemPrompt: SYSTEM_PROMPT,
  tools: [
    travel('search_flights', 'search_hotels', 'hotel_prices'),
    startTrip,
    chooseFlight,
    chooseHotel,
    typicalWeather,
    checkForecast,
    planDays,
    wikivoyage,
    transitRoute,
  ],
  // The session keeps the conversation and the agent's state, trip and all, in .strands/ between runs.
  sessionManager: new SessionManager({ sessionId: tripId, storage: { snapshot: new FileStorage('.strands') } }),
  // Today's date and the trip file, at the start of every model call, so the model always works on the latest.
  plugins: [
    new ContextInjector({
      renderContent: async ({ appState }) => {
        const trip = appState.get('trip')
        return `<today>${today()}</today>\n<trip>${trip ? JSON.stringify(trip) : 'No trip yet.'}</trip>`
      },
      trigger: 'everyTurn',
    }),
  ],
})

agent.addHook(BeforeToolCallEvent, (event) => {
  console.log(`[tool] ${event.toolUse.name}(${JSON.stringify(event.toolUse.input).slice(0, 120)})`)
})
agent.addHook(AfterToolCallEvent, rememberSearches)
// After every turn, the trip goes to trip.json too, for anything else that wants to read it.
agent.addHook(AfterInvocationEvent, (event) => {
  const trip = event.agent.appState.get('trip')
  if (trip) writeFileSync('trip.json', JSON.stringify(trip, null, 2))
})

// The session is loaded when the agent starts, so we start it before we count the messages.
await agent.initialize()
console.log(`Trip ${tripId}: ${agent.messages.length} messages so far.`)
await agent.invoke(prompt || "What's in the trip so far?")
await closeAll()
