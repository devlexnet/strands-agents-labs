// Our own MCP server. It finds hotels and their prices, and any MCP client can use it, not just our agent.
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

// Free services ask us to say who we are, with a way to reach us.
const HEADERS = { 'User-Agent': 'strands-agents-labs/1.0 (https://github.com/devlexnet/strands-agents-labs)' }

async function fetchJson(url: string, params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  const response = await fetch(`${url}?${query}`, { headers: HEADERS })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

// The city's TripAdvisor location key, e.g. g190454 for Vienna. Wikidata knows it, and needs no key.
async function tripadvisorLocation(city: string) {
  const { search } = await fetchJson('https://www.wikidata.org/w/api.php', {
    action: 'wbsearchentities',
    search: city,
    language: 'en',
    type: 'item',
    limit: 1,
    format: 'json',
  })
  if (!search?.length) return undefined
  const { claims } = await fetchJson('https://www.wikidata.org/w/api.php', {
    action: 'wbgetclaims',
    entity: search[0].id,
    property: 'P3134',
    format: 'json',
  })
  const id = claims.P3134?.[0]?.mainsnak?.datavalue?.value
  return id ? `g${id}` : undefined
}

async function findHotels({ city, checkIn, checkOut, maxResults }: { city: string; checkIn: string; checkOut: string; maxResults: number }) {
  const location = await tripadvisorLocation(city)
  if (!location) return `Could not find hotels for a city named ${city}.`
  const { result } = await fetchJson('https://data.xotelo.com/api/list', {
    location_key: location,
    limit: Math.min(Math.max(maxResults, 1), 10),
    sort: 'best_value',
  })

  const hotels = []
  for (const hotel of result.list) {
    const rates = await fetchJson('https://data.xotelo.com/api/rates', {
      hotel_key: hotel.key,
      chk_in: checkIn,
      chk_out: checkOut,
      currency: 'EUR',
    })
    const offers: { name: string; rate: number }[] = rates.result?.rates ?? []
    const cheapest = offers.length ? offers.reduce((a, b) => (b.rate < a.rate ? b : a)) : undefined
    hotels.push({
      name: hotel.name,
      rating: hotel.review_summary.rating,
      reviews: hotel.review_summary.count,
      url: hotel.url,
      // No offer means no price. We say so instead of guessing one.
      pricePerNight: cheapest?.rate ?? null,
      currency: 'EUR',
      cheapestAt: cheapest?.name ?? null,
      // When the price was collected, so whoever reads it knows how fresh it is.
      fetchedAt: new Date(rates.timestamp).toISOString().slice(0, 16) + 'Z',
    })
  }
  return JSON.stringify({ city, checkIn, checkOut, hotels })
}

// stdio: the client starts this file as a process, and talks to it over stdin and stdout.
serveStdio(() => {
  const server = new McpServer(
    { name: 'hotels', version: '1.0.0' },
    { instructions: 'Find hotels in a city, with prices per night for given dates.' },
  )
  server.registerTool(
    'find_hotels',
    {
      description: 'Find well-rated hotels in a city, with the cheapest price per room per night for the dates.',
      inputSchema: z.object({
        city: z.string().describe('The name of the city, e.g. Vienna.'),
        checkIn: z.string().describe('The check-in date, as YYYY-MM-DD.'),
        checkOut: z.string().describe('The check-out date, as YYYY-MM-DD.'),
        maxResults: z.number().int().min(1).max(10).default(5).describe('How many hotels to return.'),
      }),
    },
    async (input) => ({ content: [{ type: 'text', text: await findHotels(input) }] }),
  )
  return server
})
