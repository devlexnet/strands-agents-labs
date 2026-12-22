// The trip agent's tools, from labs 15 and 16, in one place, so every agent in the team can use them.
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { AfterToolCallEvent, McpClient, TextBlock, ToolResultBlock, tool } from '@strands-agents/sdk'
import { z } from 'zod'

// Free services ask us to say who we are, with a way to reach us.
const HEADERS = { 'User-Agent': 'strands-agents-labs/1.0 (https://github.com/devlexnet/strands-agents-labs)' }

export function today() {
  return new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

export async function fetchJson(url: string, params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  const response = await fetch(`${url}?${query}`, { headers: HEADERS })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

export const getForecast = tool({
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
    return JSON.stringify({ city: place.name, ...forecast })
  },
})

// Wikivoyage lists places as {{see|name=...|price=...|content=...}}. We keep the parts we need.
function listings(wikitext: string) {
  const places: string[] = []
  for (const [, body] of wikitext.matchAll(/\{\{(?:see|do|eat|drink|sleep|listing)\s*\|(.*?)\}\}\s*$/gims)) {
    const fields = Object.fromEntries([...body!.matchAll(/(\w+)\s*=\s*([^|]*)/g)].map(([, k, v]) => [k, v!.trim()]))
    if (!fields.name) continue
    const about = (fields.content ?? '').replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1')
    places.push(`- ${fields.name} (${fields.price || 'price not listed'}): ${about.slice(0, 240)}`)
  }
  return places
}

export const wikivoyage = tool({
  name: 'wikivoyage',
  description: 'Read one section of a Wikivoyage travel guide article.',
  inputSchema: z.object({
    article: z.string().describe('The article, a city like Vienna, or a district of a big city like Vienna/Innere Stadt.'),
    section: z.string().describe('The section to read, e.g. Districts, See, Do, Eat, Get in.'),
  }),
  callback: async ({ article, section }) => {
    const api = 'https://en.wikivoyage.org/w/api.php'
    const found = await fetchJson(api, { action: 'parse', page: article, prop: 'sections', redirects: 1, format: 'json' })
    if (found.error) return `Wikivoyage has no article named ${article}.`
    const sections: { index: string; line: string; toclevel: number }[] = found.parse.sections
    const match = sections.find((s) => s.line.toLowerCase() === section.toLowerCase())
    if (!match) {
      const top = sections.filter((s) => s.toclevel === 1).map((s) => s.line)
      return `No section ${section}. The article has: ${top.join(', ')}.`
    }
    const page = await fetchJson(api, {
      action: 'parse',
      page: found.parse.title,
      section: match.index,
      prop: 'wikitext',
      format: 'json',
    })
    const text: string = page.parse.wikitext['*']
    const places = listings(text)
    // Long sections are cut, so one guide doesn't fill the context.
    // No places listed here means a big city, which lists them in its district articles instead.
    const body = places.length ? places.slice(0, 25).join('\n') : text.replace(/\{\{[^}]*\}\}|'''?/g, '').slice(0, 3000)
    return `Wikivoyage, ${article}, ${section} (CC BY-SA):\n${body}`
  },
})

async function findPlace(name: string) {
  const found = await fetchJson('https://api.transitous.org/api/v1/geocode', { text: name })
  return found?.[0] as { name: string; lat: number; lon: number; tz?: string } | undefined
}

export const transitRoute = tool({
  name: 'transit_route',
  description: 'Find public transport routes between two places, with lines, changes and times.',
  inputSchema: z.object({
    fromPlace: z.string().describe('Where to start, e.g. Vienna International Airport.'),
    toPlace: z.string().describe('Where to go, e.g. Stephansplatz, Vienna.'),
    departAt: z.string().describe('Local date and time to leave, as YYYY-MM-DDTHH:MM.'),
  }),
  callback: async ({ fromPlace, toPlace, departAt }) => {
    const [start, end] = await Promise.all([findPlace(fromPlace), findPlace(toPlace)])
    if (!start || !end) return `Could not find ${start ? toPlace : fromPlace}.`
    const zone = start.tz ?? 'UTC'
    // The time the user gives is local to the start. Work out that zone's offset on that day.
    // sv-SE writes dates as YYYY-MM-DD HH:MM:SS, so the clock time in the zone can be read back as if it were UTC.
    const asUtc = new Date(`${departAt}:00Z`)
    const shown = new Date(asUtc.toLocaleString('sv-SE', { timeZone: zone }).replace(' ', 'T') + 'Z')
    const leave = new Date(asUtc.getTime() - (shown.getTime() - asUtc.getTime()))
    const plan = await fetchJson('https://api.transitous.org/api/v5/plan', {
      fromPlace: `${start.lat},${start.lon}`,
      toPlace: `${end.lat},${end.lon}`,
      time: leave.toISOString(),
    })
    const local = (t: string) => new Date(t).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' })
    const routes = (plan.itineraries ?? []).slice(0, 3).map((route: any) => ({
      leave: local(route.startTime),
      arrive: local(route.endTime),
      minutes: Math.round(route.duration / 60),
      legs: route.legs.map((leg: any) =>
        `${leg.mode.toLowerCase()} ${leg.routeShortName ?? ''} ${leg.from.name} → ${leg.to.name}`.replace('  ', ' '),
      ),
    }))
    return JSON.stringify({ from: start.name, to: end.name, routes })
  },
})

export const convertCurrency = tool({
  name: 'convert_currency',
  description: "Convert an amount between currencies, with today's rate from the European Central Bank.",
  inputSchema: z.object({
    amount: z.number().describe('The amount to convert, e.g. 185.'),
    fromCurrency: z.string().describe('The three-letter currency code to convert from, e.g. EUR.'),
    toCurrency: z.string().describe('The three-letter currency code to convert to, e.g. NOK.'),
  }),
  callback: async ({ amount, fromCurrency, toCurrency }) => {
    const to = toCurrency.toUpperCase()
    const rates = await fetchJson('https://api.frankfurter.dev/v1/latest', { base: fromCurrency.toUpperCase(), symbols: to })
    const rate: number = rates.rates[to]
    return JSON.stringify({ amount: Math.round(amount * rate * 100) / 100, currency: to, rate, rateDate: rates.date })
  },
})

// Someone else's MCP server for flights, and our own for hotels, from lab 15.
// Kiwi's server also has a feedback-to-devs tool, which sends a message to Kiwi.
// Our agent only needs to search, so that's the only tool it gets.
// Every client we open, so closeAll can disconnect them at the end.
const opened: McpClient[] = []
const keep = (client: McpClient) => (opened.push(client), client)

export const kiwi = () => keep(new McpClient({ url: 'https://mcp.kiwi.com', toolFilters: { allowed: ['search-flight'] } }))
export const hotels = () =>
  keep(new McpClient({ transport: new StdioClientTransport({ command: 'npx', args: ['tsx', 'hotels-server.ts'] }) }))
export const closeAll = () => Promise.all(opened.map((client) => client.disconnect()))

// How many flights we pass on to the model. The rest is cut away by keepItShort.
const MAX_FLIGHTS = 5

interface Leg {
  departureTime: string
  arrivalTime: string
  stops: number
  route: string[]
  segments: { carrierName: string; flightNumber: string }[]
}

// Kiwi's server decides how much it sends back, but we decide how much of it the model sees.
export function keepItShort(event: AfterToolCallEvent) {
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
}
