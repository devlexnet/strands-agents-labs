import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import {
  AfterToolCallEvent,
  Agent,
  BeforeToolCallEvent,
  McpClient,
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
You can't book anything. Give the user the links you got, so they can book it themselves.`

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

// Our own MCP server: the client starts travel-server.ts as a process, and talks to it over stdio.
// The client hands the process only a few safe environment variables, like PATH and HOME.
// The SerpApi key isn't one of them, so we pass it on ourselves. It goes to the server, never to the model.
const travel = new McpClient({
  transport: new StdioClientTransport({
    command: 'npx',
    args: ['tsx', 'travel-server.ts'],
    env: { ...getDefaultEnvironment(), SERPAPI_API_KEY: process.env.SERPAPI_API_KEY ?? '' },
  }),
})

const agent = new Agent({
  systemPrompt: SYSTEM_PROMPT,
  // MCP clients go in the tool list next to our own tools. Strands connects them, and lists their tools.
  tools: [getForecast, travel],
  plugins: [new ContextInjector({ renderContent: async () => `<today>${today()}</today>`, trigger: 'everyTurn' })],
})

agent.addHook(BeforeToolCallEvent, (event) => {
  console.log(`\n[hook] ${event.toolUse.name} called with\n${JSON.stringify(event.toolUse.input, null, 2)}`)
})

// Our server already picks what the model sees. This hook only shows how much that is.
agent.addHook(AfterToolCallEvent, (event) => {
  const size = JSON.stringify(event.result.content).length
  console.log(`[hook] ${event.toolUse.name} finished with ${event.result.status}, ${size} characters`)
})

await agent.invoke(process.argv.slice(2).join(' ') || DEFAULT_PROMPT)
await travel.disconnect()
