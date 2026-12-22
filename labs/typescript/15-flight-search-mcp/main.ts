import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import {
  AfterToolCallEvent,
  Agent,
  BeforeToolCallEvent,
  McpClient,
  TextBlock,
  ToolResultBlock,
  tool,
} from '@strands-agents/sdk'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { z } from 'zod'

const DEFAULT_PROMPT =
  "I'm flying from Oslo to Vienna on Friday 8 January 2027, and back on Sunday 10 January. " +
  'Find me a cheap flight and a well-rated hotel, and tell me what the trip will cost.'

const SYSTEM_PROMPT = `You help people plan trips: flights, hotels and the weather.
Every price you mention comes from a tool, with its currency and when it was fetched.
Never guess a price. If a tool has no price, say so.
You can't book anything. Give the user the booking link, so they can book it themselves.`

// How many flights we pass on to the model. The rest is cut away by a hook, see keepItShort.
const MAX_FLIGHTS = 5

// Today's date and day of the week, e.g. Friday 13 November 2026.
function today() {
  return new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

async function fetchJson(url: string, params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  return (await fetch(`${url}?${query}`)).json()
}

const getForecast = tool({
  name: 'get_forecast',
  description: 'Get the daily weather forecast for a city, starting with today.',
  inputSchema: z.object({
    city: z.string().describe('The name of the city, e.g. Lisbon.'),
    days: z.number().int().min(1).max(16).default(3).describe('Number of days. Day 1 is today, day 2 is tomorrow.'),
  }),
  callback: async ({ city, days }) => {
    const { results } = await fetchJson('https://geocoding-api.open-meteo.com/v1/search', { name: city, count: 1 })
    const place = results?.[0]
    if (!place) return `Could not find a city named ${city}.`
    const forecast = await fetchJson('https://api.open-meteo.com/v1/forecast', {
      latitude: place.latitude,
      longitude: place.longitude,
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      forecast_days: days,
      timezone: 'auto',
    })
    return JSON.stringify({ city: place.name, country: place.country, ...forecast })
  },
})

// Someone else's MCP server: Kiwi.com runs it, and we only need the URL. No key, no sign-up.
// Kiwi's server also has a feedback-to-devs tool, which sends a message to Kiwi. We only let the agent search.
const kiwi = new McpClient({ url: 'https://mcp.kiwi.com', toolFilters: { allowed: ['search-flight'] } })

// Our own MCP server: the client starts hotels-server.ts as a process, and talks to it over stdio.
const hotels = new McpClient({
  transport: new StdioClientTransport({ command: 'npx', args: ['tsx', 'hotels-server.ts'] }),
})

const agent = new Agent({
  systemPrompt: SYSTEM_PROMPT,
  // MCP clients go in the tool list next to our own tools. Strands connects them, and lists their tools.
  tools: [getForecast, kiwi, hotels],
  plugins: [new ContextInjector({ renderContent: async () => `<today>${today()}</today>`, trigger: 'everyTurn' })],
})

agent.addHook(BeforeToolCallEvent, (event) => {
  console.log(`\n[hook] ${event.toolUse.name} called with\n${JSON.stringify(event.toolUse.input, null, 2)}`)
})

const sizeOf = (result: ToolResultBlock) => JSON.stringify(result.content).length

interface Leg {
  departureTime: string
  arrivalTime: string
  stops: number
  route: string[]
  segments: { carrierName: string; flightNumber: string }[]
}

// Kiwi's server decides how much it sends back, but we decide how much of it the model sees.
agent.addHook(AfterToolCallEvent, (event) => {
  const before = sizeOf(event.result)
  if (event.toolUse.name === 'search-flight' && event.result.status === 'success') {
    const text = event.result.content.map((block) => (block as { text?: string }).text ?? '').join('')
    const found = JSON.parse(text)
    const flights = [...(found.itineraries ?? [])].sort((a, b) => a.price - b.price).slice(0, MAX_FLIGHTS)
    const leg = (l: Leg | undefined) =>
      l && {
        departure: l.departureTime,
        arrival: l.arrivalTime,
        stops: l.stops,
        route: l.route.join(' → '),
        flights: l.segments.map((s) => `${s.carrierName} ${s.flightNumber}`),
      }
    const short = {
      query: found.query,
      // Keep Kiwi's own error, so the model knows the search failed and didn't just find nothing.
      ...(found.error ? { error: found.error } : {}),
      fetchedAt: new Date().toISOString().slice(0, 16) + 'Z',
      flights: flights.map((f) => ({
        price: f.priceFormatted,
        bookingUrl: f.bookingUrl,
        baggage: f.baggage,
        outbound: leg(f.outbound),
        inbound: leg(f.inbound),
      })),
    }
    event.result = new ToolResultBlock({
      toolUseId: event.result.toolUseId,
      status: 'success',
      content: [new TextBlock(JSON.stringify(short))],
    })
  }
  const after = sizeOf(event.result)
  console.log(
    `[hook] ${event.toolUse.name} finished with ${event.result.status}, ${before} characters` +
      (after !== before ? `, cut to ${after}` : ''),
  )
})

await agent.invoke(process.argv.slice(2).join(' ') || DEFAULT_PROMPT)
await kiwi.disconnect()
await hotels.disconnect()
