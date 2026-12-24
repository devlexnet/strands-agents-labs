// Our own MCP server for flight and hotel prices. Any MCP client can use it, not just our agent.
//
// The prices come from Google Flights and Google Hotels, through SerpApi. SerpApi needs a key, and the
// key stays in this process: the model only ever sees what our tools choose to send back.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/server'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { z } from 'zod'

type Params = Record<string, string | number>

// For building the web page without spending searches: SERPAPI_RECORD saves each answer in a folder,
// and SERPAPI_REPLAY answers from that folder instead of asking SerpApi. One file per route and dates.
// The files are named like the Python lab's, so both labs can replay the same answers.
const RECORD = process.env.SERPAPI_RECORD
const REPLAY = process.env.SERPAPI_REPLAY

function savedAnswer(params: Params) {
  let name: string
  if (params.engine === 'google_flights') {
    name = `flights-${params.departure_id}-${params.arrival_id}-${params.outbound_date}`
  } else if ('property_token' in params) {
    const token = createHash('sha256').update(String(params.property_token)).digest('hex').slice(0, 12)
    name = `hotel-prices-${token}-${params.check_in_date}-${params.check_out_date}`
  } else {
    name = `hotels-${String(params.q)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')}-${params.check_in_date}-${params.check_out_date}`
  }
  return join((RECORD ?? REPLAY)!, `${name}.json`)
}

async function serpapi(params: Params) {
  if (REPLAY) {
    const saved = savedAnswer(params)
    if (!existsSync(saved)) {
      throw new Error(
        `Replay mode has no saved answer for this search (${saved.split('/').at(-1)!.replace('.json', '')}), so there's nothing to show.`,
      )
    }
    return JSON.parse(readFileSync(saved, 'utf8'))
  }
  const found = await askSerpapi(params)
  if (RECORD) {
    mkdirSync(RECORD, { recursive: true })
    writeFileSync(savedAnswer(params), JSON.stringify(found))
  }
  return found
}

// One search on SerpApi. Errors never include the URL, since the URL holds the key.
// The server turns a thrown error into a tool result with its message, so the model can tell the user.
async function askSerpapi(params: Params) {
  const key = process.env.SERPAPI_API_KEY
  if (!key) throw new Error("SERPAPI_API_KEY is not set, so the travel server can't search.")
  const query = new URLSearchParams(Object.entries({ ...params, api_key: key }).map(([k, v]) => [k, String(v)]))
  let response: Response
  try {
    response = await fetch(`https://serpapi.com/search.json?${query}`, { signal: AbortSignal.timeout(60_000) })
  } catch (error) {
    throw new Error(`SerpApi didn't answer: ${(error as Error).name}`)
  }
  const found = response.headers.get('content-type')?.startsWith('application/json') ? await response.json() : {}
  if (!response.ok || found.error) {
    throw new Error(`SerpApi said no (${response.status}): ${found.error ?? 'no reason given'}`)
  }
  return found
}

// When the price was fetched, so whoever reads it knows how fresh it is.
const fetchedNow = () => new Date().toISOString().slice(0, 16) + 'Z'

interface Leg {
  departure_airport: { id: string; time: string }
  arrival_airport: { id: string; time: string }
  airline: string
  flight_number: string
}

interface Layover {
  name?: string
  id?: string
  duration?: number
  overnight?: boolean
}

async function searchFlights(input: {
  origin: string
  destination: string
  date: string
  adults: number
  currency: string
  maxResults: number
}) {
  const found = await serpapi({
    engine: 'google_flights',
    type: 2, // one way
    departure_id: input.origin,
    arrival_id: input.destination,
    outbound_date: input.date,
    adults: input.adults,
    currency: input.currency,
    hl: 'en',
  })
  const flights: { price?: number; total_duration?: number; flights: Leg[]; layovers?: Layover[] }[] = [
    ...(found.best_flights ?? []),
    ...(found.other_flights ?? []),
  ]
  const insights = found.price_insights ?? {}
  // We pick the fields the model gets. Google sends logos, carbon numbers and a price history we don't need.
  return {
    from: input.origin,
    to: input.destination,
    date: input.date,
    currency: input.currency,
    fetchedAt: fetchedNow(),
    // Google's own view of the price for this route: low, typical or high.
    priceLevel: insights.price_level,
    typicalPriceRange: insights.typical_price_range,
    // A link to this search on Google Flights. It isn't a booking, the user books from there.
    googleFlightsUrl: found.search_metadata?.google_flights_url,
    flights: flights.slice(0, input.maxResults).map((flight) => {
      const legs = flight.flights
      return {
        // Flights without a price exist (sold out, or no fare yet). We say so instead of guessing.
        price: flight.price ?? null,
        departure: legs[0].departure_airport.time,
        arrival: legs.at(-1)!.arrival_airport.time,
        stops: legs.length - 1,
        durationMinutes: flight.total_duration,
        route: [...legs.map((leg) => leg.departure_airport.id), legs.at(-1)!.arrival_airport.id].join(' → '),
        flights: legs.map((leg) => `${leg.airline} ${leg.flight_number}`),
        // Where and how long the stops are, so a two-hour wait or a night in an airport isn't a surprise.
        layovers: (flight.layovers ?? []).map((stop) => ({
          airport: stop.name ?? null,
          id: stop.id ?? null,
          minutes: stop.duration ?? null,
          overnight: Boolean(stop.overnight),
        })),
      }
    }),
  }
}

async function searchHotels(input: {
  city: string
  checkIn: string
  checkOut: string
  adults: number
  minStars: number
  currency: string
  maxResults: number
}) {
  const found = await serpapi({
    engine: 'google_hotels',
    q: `hotels in ${input.city}`,
    check_in_date: input.checkIn,
    check_out_date: input.checkOut,
    adults: input.adults,
    hotel_class: [2, 3, 4, 5].filter((stars) => stars >= input.minStars).join(','),
    currency: input.currency,
    hl: 'en',
  })
  const hotels = (found.properties ?? []).filter((place: { type?: string }) => place.type === 'hotel')
  return {
    city: input.city,
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    currency: input.currency,
    fetchedAt: fetchedNow(),
    hotels: hotels.slice(0, input.maxResults).map((hotel: any) => ({
      name: hotel.name,
      stars: hotel.extracted_hotel_class ?? null,
      rating: hotel.overall_rating ?? null,
      reviews: hotel.reviews ?? null,
      pricePerNight: hotel.rate_per_night?.extracted_lowest ?? null,
      totalPrice: hotel.total_rate?.extracted_lowest ?? null,
      website: hotel.link ?? null,
      // Pass this to hotel_prices to see what each booking site asks for this hotel.
      propertyToken: hotel.property_token,
    })),
  }
}

async function hotelPrices(input: { propertyToken: string; checkIn: string; checkOut: string; adults: number; currency: string }) {
  const found = await serpapi({
    engine: 'google_hotels',
    property_token: input.propertyToken,
    check_in_date: input.checkIn,
    check_out_date: input.checkOut,
    adults: input.adults,
    currency: input.currency,
    hl: 'en',
  })
  const sites = new Map<string, { site: string; pricePerNight: number | null; totalPrice: number | null; room: string | null }>()
  for (const offer of [...(found.featured_prices ?? []), ...(found.prices ?? [])]) {
    if (sites.has(offer.source)) continue
    sites.set(offer.source, {
      site: offer.source,
      pricePerNight: offer.rate_per_night?.extracted_lowest ?? null,
      totalPrice: offer.total_rate?.extracted_lowest ?? null,
      // The cheapest room on offer, so a bed in a dorm doesn't pass for a double room.
      room: offer.rooms?.[0]?.name ?? null,
    })
  }
  // Google's links to the sites are long, tracked ad links, so we leave them out. The hotel's own site stays.
  return {
    hotel: found.name,
    address: found.address,
    website: found.link ?? null,
    checkIn: input.checkIn,
    checkOut: input.checkOut,
    currency: input.currency,
    fetchedAt: fetchedNow(),
    sites: [...sites.values()].sort((a, b) => (a.totalPrice ?? Infinity) - (b.totalPrice ?? Infinity)),
  }
}

const date = (what: string) => z.string().describe(`The ${what}, as YYYY-MM-DD.`)
const adults = (what: string) => z.number().int().min(1).default(1).describe(`How many adults ${what}.`)
const currency = z.string().default('NOK').describe('The three-letter currency code for the prices, e.g. NOK.')
const maxResults = (what: string) => z.number().int().min(1).max(10).default(5).describe(`How many ${what} to return.`)
const asText = (result: object) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result) }] })

serveStdio(() => {
  const server = new McpServer(
    { name: 'travel', version: '1.0.0' },
    { instructions: 'Find flights and hotels with prices, from Google Flights and Google Hotels.' },
  )
  server.registerTool(
    'search_flights',
    {
      description: 'Find one-way flights for one day, cheapest and best first. Search each leg of a trip on its own.',
      inputSchema: z.object({
        origin: z.string().describe('The airport code to fly from, e.g. OSL. A city code like LON covers all its airports.'),
        destination: z.string().describe('The airport code to fly to, e.g. VIE.'),
        date: date('day to fly'),
        adults: adults('are flying'),
        currency,
        maxResults: maxResults('flights'),
      }),
    },
    async (input) => asText(await searchFlights(input)),
  )
  server.registerTool(
    'search_hotels',
    {
      description: 'Find hotels in a city with the lowest price Google Hotels found for the dates.',
      inputSchema: z.object({
        city: z.string().describe('The name of the city, e.g. Vienna.'),
        checkIn: date('check-in date'),
        checkOut: date('check-out date'),
        adults: adults('share the room'),
        minStars: z.number().int().min(2).max(5).default(3).describe('The lowest hotel class to include. Keeps hostels out.'),
        currency,
        maxResults: maxResults('hotels'),
      }),
    },
    async (input) => asText(await searchHotels(input)),
  )
  server.registerTool(
    'hotel_prices',
    {
      description:
        'Compare what each booking site (Booking.com, Hotels.com, Agoda, the hotel itself...) asks for one hotel. ' +
        'Each call is a paid search, so only call it for the hotel you are about to recommend.',
      inputSchema: z.object({
        propertyToken: z.string().describe("The hotel's propertyToken from search_hotels."),
        checkIn: date('check-in date'),
        checkOut: date('check-out date'),
        adults: adults('share the room'),
        currency,
      }),
    },
    async (input) => asText(await hotelPrices(input)),
  )
  return server
})
