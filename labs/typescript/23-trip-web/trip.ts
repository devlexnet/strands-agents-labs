// The trip file: one trip that grows over a session, kept in the agent's state.
//
// The model decides, and code copies. The model picks a flight by its number and a hotel by its token.
// The prices, links and times are copied from what the travel server answered, never written by the model.
// New in this lab: cards the user picks from, and bookings only the user can make.
import {
  InterventionActions,
  InterventionHandler,
  tool,
  type AfterToolCallEvent,
  type BeforeToolCallEvent,
  type LocalAgent,
} from '@strands-agents/sdk'
import { z } from 'zod'
import { fetchJson } from './trip-tools.js'

// How far ahead Open-Meteo forecasts, in days, counting today.
const FORECAST_DAYS = 16

const { proceed, deny } = InterventionActions

type Json = any
export const now = () => new Date().toISOString().slice(0, 16) + 'Z'
const isoDate = (day: Date) => day.toISOString().slice(0, 10)
const addDays = (day: Date, days: number) => new Date(day.getTime() + days * 86_400_000)

export function getTrip(agent: LocalAgent): Json {
  return (agent.appState.get('trip') as Json) ?? { changes: [] }
}

// Every change is saved in the agent's state, with a line in the trip's own log.
export function saveTrip(agent: LocalAgent, trip: Json, change: string) {
  trip.changes.push({ at: now(), what: change })
  trip.updatedAt = now()
  trip.budget = budget(trip)
  agent.appState.set('trip', trip)
  return trip
}

// The sums are code, not the model: what's booked, what's left, and what's left per day.
function budget(trip: Json) {
  const request = trip.request
  if (!request) return null
  const flights = [trip.flights?.outbound, trip.flights?.return]
  const hotel = trip.hotel
  const booked = trip.booked ?? {}
  // What the user paid, if they booked it and told us. Otherwise the price we found.
  const cost = (part: string, found: number | null | undefined) => booked[part]?.paid ?? found ?? 0
  const spent =
    (flights[0] ? cost('outbound', flights[0].price) : 0) +
    (flights[1] ? cost('return', flights[1].price) : 0) +
    (hotel ? cost('hotel', hotel.totalPrice) : 0)
  const days = (Date.parse(request.returnDate) - Date.parse(request.departDate)) / 86_400_000 + 1
  const left = request.budget - spent
  // Missing parts aren't free. The trip is only within budget once flights and hotel are both chosen.
  const complete = flights.every(Boolean) && Boolean(hotel)
  return {
    currency: request.currency,
    total: request.budget,
    flightsAndHotel: spent,
    left,
    leftPerDay: Math.round(left / days),
    complete,
    withinBudget: complete && left >= 0,
  }
}

// Keep every answer from the travel server, so the trip tools can copy from it later.
export function rememberSearches(event: AfterToolCallEvent) {
  const name = event.toolUse.name
  if (!['search_flights', 'search_hotels', 'hotel_prices'].includes(name) || event.result.status !== 'success') return
  const block = event.result.content[0] as Json
  const found = block.json ?? JSON.parse(block.text)
  const searches = (event.agent.appState.get('searches') as Json) ?? { flights: [], hotels: [], hotelPrices: {} }
  if (name === 'search_flights') {
    for (const flight of found.flights) {
      searches.flights.push({
        ...flight,
        date: found.date,
        currency: found.currency,
        fetchedAt: found.fetchedAt,
        googleFlightsUrl: found.googleFlightsUrl,
      })
    }
  } else if (name === 'search_hotels') {
    for (const hotel of found.hotels) {
      searches.hotels.push({
        ...hotel,
        checkIn: found.checkIn,
        checkOut: found.checkOut,
        currency: found.currency,
        fetchedAt: found.fetchedAt,
      })
    }
  } else {
    searches.hotelPrices[(event.toolUse.input as Json).propertyToken] = found
  }
  event.agent.appState.set('searches', searches)
}

export const startTrip = tool({
  name: 'start_trip',
  description: 'Start the trip file, or change what the trip is: where, when, how many, the budget and what the user likes.',
  inputSchema: z.object({
    origin: z.string().describe('The airport code to fly from, e.g. OSL.'),
    destination: z.string().describe('The airport code to fly to, e.g. VIE.'),
    city: z.string().describe('The city the trip is to, e.g. Vienna.'),
    departDate: z.string().describe('The day to fly out, as YYYY-MM-DD.'),
    returnDate: z.string().describe('The day to fly home, as YYYY-MM-DD.'),
    travellers: z.number().int().min(1).describe('How many people are going.'),
    budget: z.number().describe("The budget for the whole trip, flights, hotel and the days there. 0 if the user hasn't said, then ask."),
    currency: z.string().default('NOK').describe("The budget's currency."),
    interests: z
      .string()
      .default('')
      .describe('What the user likes and wants from the trip, in their words, e.g. "history, museums and art".'),
  }),
  callback: ({ interests, ...request }, context) => {
    const agent = context!.agent
    const trip = getTrip(agent)
    // What the user likes stays, also when a later call changes only the dates.
    trip.request = { ...request, interests: interests || trip.request?.interests || '' }
    saveTrip(
      agent,
      trip,
      `Trip to ${request.city}, ${request.departDate} to ${request.returnDate}, budget ${request.budget} ${request.currency}`,
    )
    return JSON.stringify(trip.budget)
  },
})

// "DY 1632" is the same flight as "Norwegian DY 1632", and so is "DY1632".
export function sameFlights(found: string[], asked: string[]) {
  const squash = (name: string) => name.replaceAll(' ', '').toLowerCase()
  return found.length === asked.length && found.every((name, i) => squash(name).endsWith(squash(asked[i]!)))
}

export const chooseFlight = tool({
  name: 'choose_flight',
  description: 'Put a flight from search_flights in the trip. Its price, times and link are copied from the search.',
  inputSchema: z.object({
    leg: z.enum(['outbound', 'return']).describe('Which way the flight goes.'),
    flightNumbers: z.array(z.string()).describe('The flight numbers as search_flights gave them, e.g. ["Norwegian DY 1632"].'),
    date: z.string().describe('The day of the flight, as YYYY-MM-DD.'),
  }),
  callback: ({ leg, flightNumbers, date }, context) => {
    const agent = context!.agent
    const searches = (agent.appState.get('searches') as Json) ?? { flights: [] }
    const found = searches.flights.filter((flight: Json) => flight.date === date && sameFlights(flight.flights, flightNumbers))
    if (!found.length) return `No flight ${flightNumbers.join(', ')} on ${date} in the searches so far. Search for it first.`
    const flight = found.at(-1) // the newest search, if we searched more than once
    let trip = getTrip(agent)
    trip.flights = { ...trip.flights, [leg]: flight }
    trip = saveTrip(
      agent,
      trip,
      `${leg === 'outbound' ? 'Outbound' : 'Return'} flight: ${flightNumbers.join(', ')} on ${date}, ${flight.price} ${flight.currency}`,
    )
    return JSON.stringify({ flight, budget: trip.budget })
  },
})

export const chooseHotel = tool({
  name: 'choose_hotel',
  description:
    'Put a hotel from search_hotels in the trip. Its price and link are copied from the search, ' +
    "and the booking sites' prices too, if hotel_prices was called for it.",
  inputSchema: z.object({
    propertyToken: z.string().describe("The hotel's propertyToken from search_hotels."),
  }),
  callback: ({ propertyToken }, context) => {
    const agent = context!.agent
    const searches = (agent.appState.get('searches') as Json) ?? { hotels: [], hotelPrices: {} }
    const found = searches.hotels.filter((hotel: Json) => hotel.propertyToken === propertyToken)
    if (!found.length) return "That hotel isn't in the searches so far. Search for it first."
    const hotel = { ...found.at(-1) }
    const prices = searches.hotelPrices[propertyToken]
    if (prices) {
      hotel.address = prices.address
      hotel.sites = prices.sites
    }
    let trip = getTrip(agent)
    trip.hotel = hotel
    trip = saveTrip(agent, trip, `Hotel: ${hotel.name}, ${hotel.totalPrice} ${hotel.currency} in total`)
    return JSON.stringify({ hotel, budget: trip.budget })
  },
})

async function place(city: string) {
  const { results } = await fetchJson('https://geocoding-api.open-meteo.com/v1/search', { name: city, count: 1 })
  if (!results?.length) throw new Error(`Could not find a city named ${city}.`)
  return results[0] as { latitude: number; longitude: number }
}

function tripDates(trip: Json) {
  const first = new Date(`${trip.request.departDate}T00:00:00Z`)
  const last = new Date(`${trip.request.returnDate}T00:00:00Z`)
  const days: Date[] = []
  for (let day = first; day <= last; day = addDays(day, 1)) days.push(day)
  return days
}

const average = (values: number[]) => Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 10) / 10
const share = (count: number, of: number) => Math.round((count / of) * 100) / 100

export const typicalWeather = tool({
  name: 'typical_weather',
  description:
    "Find what the weather is usually like in the trip's city on the trip's dates, from the last years' weather. " +
    "Use it when the trip is too far ahead for a forecast. It's saved in the trip.",
  inputSchema: z.object({
    years: z.number().int().min(3).max(20).default(10).describe('How many past years to average, from 3 to 20.'),
  }),
  callback: async ({ years }, context) => {
    const agent = context!.agent
    const trip = getTrip(agent)
    if (!trip.request) return 'Start the trip first.'
    const city = await place(trip.request.city)
    const lastYear = new Date().getUTCFullYear() - 1
    const firstYear = lastYear - years + 1
    // One request for all the years. The archive is free, and needs no key.
    const { daily: past } = await fetchJson('https://archive-api.open-meteo.com/v1/archive', {
      latitude: city.latitude,
      longitude: city.longitude,
      start_date: `${firstYear}-01-01`,
      end_date: `${lastYear}-12-31`,
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_sum,snowfall_sum',
      timezone: 'auto',
    })
    const typical = tripDates(trip).map((day) => {
      const monthDay = isoDate(day).slice(5)
      const sameDay = (past.time as string[]).flatMap((when, i) => (when.slice(5) === monthDay ? [i] : []))
      const values = (key: string) => sameDay.map((i) => past[key][i]).filter((value) => value !== null) as number[]
      const rain = values('precipitation_sum')
      const snow = values('snowfall_sum')
      return {
        date: isoDate(day),
        highC: average(values('temperature_2m_max')),
        lowC: average(values('temperature_2m_min')),
        // How many of the years had at least 1 mm of rain or snow that day, as a share.
        wetDays: share(rain.filter((mm) => mm >= 1).length, rain.length),
        snowDays: share(snow.filter((cm) => cm > 0).length, snow.length),
      }
    })
    trip.weather = { ...trip.weather, typical: { source: `Open-Meteo historical weather, ${firstYear} to ${lastYear}`, days: typical } }
    saveTrip(agent, trip, `Typical weather for ${trip.request.city}, from ${firstYear} to ${lastYear}`)
    return JSON.stringify(trip.weather.typical)
  },
})

export const checkForecast = tool({
  name: 'check_forecast',
  description: "Check the forecast for the trip's dates, and save it in the trip. The forecast only reaches 16 days ahead.",
  inputSchema: z.object({}),
  callback: async (_input, context) => {
    const agent = context!.agent
    const trip = getTrip(agent)
    if (!trip.request) return 'Start the trip first.'
    const days = tripDates(trip)
    const first = isoDate(days[0]!)
    const last = isoDate(days.at(-1)!)
    trip.weather = { ...trip.weather, forecastCheckedAt: now() }
    const reach = isoDate(addDays(new Date(), FORECAST_DAYS - 1))
    if (last > reach) {
      // Not a guess: we say when to ask again.
      const coveredFrom = isoDate(addDays(days.at(-1)!, -(FORECAST_DAYS - 1)))
      saveTrip(agent, trip, `Forecast checked, it doesn't reach ${last} yet`)
      return `The forecast reaches ${reach} today, and the trip ends ${last}. The whole trip is covered from ${coveredFrom}. Keep the typical weather until then.`
    }
    const city = await place(trip.request.city)
    const { daily: forecast } = await fetchJson('https://api.open-meteo.com/v1/forecast', {
      latitude: city.latitude,
      longitude: city.longitude,
      daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,snowfall_sum',
      start_date: first,
      end_date: last,
      timezone: 'auto',
    })
    trip.weather.forecast = {
      source: 'Open-Meteo forecast',
      fetchedAt: now(),
      days: (forecast.time as string[]).map((date, i) => ({
        date,
        highC: forecast.temperature_2m_max[i],
        lowC: forecast.temperature_2m_min[i],
        rainChance: forecast.precipitation_probability_max[i],
        rainMm: forecast.precipitation_sum[i],
        snowCm: forecast.snowfall_sum[i],
      })),
    }
    saveTrip(agent, trip, "Forecast for the trip's dates")
    return JSON.stringify(trip.weather.forecast)
  },
})

// One thing in a day. The page draws it as a row: the time, a sign for the kind, the title, the price and the detail.
const PlanItem = z.object({
  time: z
    .string()
    .default('')
    .describe(
      'When it starts, as HH:MM on a 24-hour clock, like "09:00", or "10:00-12:30" when the end matters. Empty if it has no set time. Only the time, no words.',
    ),
  title: z
    .string()
    .describe(
      'What it is, in a few words: the place, or what to do, like "Oslo City Hall" or "Lunch at Aker Brygge". No time, price or description in it.',
    ),
  detail: z
    .string()
    .default('')
    .describe(
      "One short sentence that helps on the day: what's there, how to get there, or how long it takes. Empty if the title says it all.",
    ),
  price: z.string().default('').describe('What it costs, as a tool gave it, like "100 NOK", or "Free". Empty if no tool gave a price.'),
  kind: z
    .enum(['travel', 'hotel', 'sight', 'food', 'free'])
    .describe(
      'travel: a flight, or the way somewhere by bus, train or on foot. hotel: checking in or out, and bags. ' +
        'sight: a museum, a building, a tour, anything to see or do. food: a meal or a coffee. free: time to wander, shop or rest.',
    ),
})

const Day = z.object({
  date: z.string().describe('The day, as YYYY-MM-DD.'),
  title: z.string().default('').describe('What the day is about, in a few words, like "Arrival and the fortress". No date in it.'),
  plan: z.array(PlanItem).describe('What to do, in order, one item per thing. At most ten a day.'),
  ifBadWeather: z
    .array(z.string())
    .describe('Indoor things to do instead, if it rains or snows, one short sentence each. Empty if the plan is indoors already.'),
  weather: z.string().describe('The weather the plan is made for, and where that came from: typical or forecast.'),
})

export const planDays = tool({
  name: 'plan_days',
  description:
    "Write the day plan into the trip, for every day of the trip. It replaces the plan that's there.\n\n" +
    'The plan follows the trip file. The first day starts when the flight out lands, and the last ends in time for the flight home. ' +
    "A flight or a hotel that isn't in the trip file isn't picked: never name one from the searches, and never use its times. " +
    'For a flight that isn\'t picked, write an item like "Fly to Oslo" with no time, and say in its detail that no flight is picked yet, ' +
    'and what you assumed for the day, like landing around midday. For a hotel that isn\'t picked, write "your hotel".',
  inputSchema: z.object({
    days: z.array(Day).describe('One entry per day of the trip, first to last.'),
    airportTransfer: z.string().describe('How to get from the airport to the hotel and back, with times.'),
  }),
  callback: ({ days, airportTransfer }, context) => {
    const agent = context!.agent
    const trip = getTrip(agent)
    trip.days = days
    trip.airportTransfer = airportTransfer
    saveTrip(agent, trip, `Day plan for ${days.length} days`)
    return `Saved the plan for ${days.length} days.`
  },
})

function hours(minutes: number | null | undefined) {
  if (!minutes) return ''
  if (minutes < 60) return `${minutes} min`
  return `${Math.floor(minutes / 60)} h` + (minutes % 60 ? ` ${minutes % 60} min` : '')
}

// "1 h 30 min in Amsterdam", or "direct". A night in an airport says so.
function stopovers(flight: Json) {
  const stops: Json[] = flight.layovers ?? []
  if (flight.stops === 0) return 'direct'
  if (!stops.length) return `${flight.stops} stop${flight.stops > 1 ? 's' : ''}`
  return stops.map((stop) => `${hours(stop.minutes)} in ${stop.airport || stop.id}${stop.overnight ? ' overnight' : ''}`.trim()).join(', ')
}

// 2026-12-27 is "Sun 27 Dec", so the user sees which day a card is for.
function dayLabel(day: string) {
  const when = new Date(`${day}T00:00:00Z`)
  const part = (options: Intl.DateTimeFormatOptions) => when.toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' })
  return `${part({ weekday: 'short' })} ${when.getUTCDate()} ${part({ month: 'short' })}`
}

function stayLabel(hotel: Json) {
  if (!hotel.checkIn || !hotel.checkOut) return ''
  const nights = Math.round((Date.parse(hotel.checkOut) - Date.parse(hotel.checkIn)) / 86_400_000)
  return `${dayLabel(hotel.checkIn)} to ${dayLabel(hotel.checkOut)}, ${nights} night${nights !== 1 ? 's' : ''}`
}

function cardForFlight(flight: Json) {
  return {
    id: `${flight.date}|${flight.flights.join('+')}`,
    title: flight.flights.join(', '),
    subtitle: `${dayLabel(flight.date)}, ${flight.route}, ${flight.departure.slice(11)} to ${flight.arrival.slice(11)}, ${stopovers(flight)}`,
    price: flight.price,
    currency: flight.currency,
    link: flight.googleFlightsUrl,
    fetchedAt: flight.fetchedAt,
  }
}

function cardForHotel(hotel: Json, prices: Json) {
  const cheapest = prices?.sites?.[0]
  return {
    id: hotel.propertyToken,
    title: hotel.name,
    subtitle: [stayLabel(hotel), hotel.stars ? `${hotel.stars} stars` : '', hotel.rating ? `rated ${hotel.rating}` : '']
      .filter(Boolean)
      .join(', '),
    price: hotel.totalPrice,
    currency: hotel.currency,
    link: hotel.website ?? null,
    cheapestSite: cheapest?.site ?? null,
    fetchedAt: hotel.fetchedAt,
  }
}

export const offerOptions = tool({
  name: 'offer_options',
  description:
    'Show the user flights or hotels to pick from, as cards they can click. Use it instead of choosing for them ' +
    "when there's more than one good option. The cards are made from the searches, so search first.",
  inputSchema: z.object({
    kind: z.enum(['flight', 'hotel']).describe('"flight" or "hotel".'),
    ids: z
      .array(z.string())
      .describe(
        'For flights, the flight numbers of each option, joined with "+" if it has more than one leg, ' +
          'e.g. ["Norwegian DY 1632", "KLM KL 1196+KLM KL 1901"]. For hotels, their propertyToken.',
      ),
    leg: z.string().default('').describe('For flights, "outbound" or "return".'),
    date: z.string().default('').describe('For flights, the day, as YYYY-MM-DD.'),
  }),
  callback: ({ kind, ids, leg, date }, context) => {
    const agent = context!.agent
    const searches = (agent.appState.get('searches') as Json) ?? { flights: [], hotels: [], hotelPrices: {} }
    const cards: Json[] = []
    const unknown: string[] = []
    for (const wanted of ids) {
      if (kind === 'flight') {
        const found = searches.flights.filter((f: Json) => f.date === date && sameFlights(f.flights, wanted.split('+')))
        found.length ? cards.push(cardForFlight(found.at(-1))) : unknown.push(wanted)
      } else {
        const found = searches.hotels.filter((h: Json) => h.propertyToken === wanted)
        found.length ? cards.push(cardForHotel(found.at(-1), searches.hotelPrices[wanted])) : unknown.push(wanted)
      }
    }
    if (!cards.length) return `None of ${unknown.join(', ')} are in the searches so far. Search first.`
    const offers = (agent.appState.get('offers') as Json[]) ?? []
    offers.push({ id: `offer-${offers.length + 1}`, kind, leg, date, cards, at: now() })
    agent.appState.set('offers', offers)
    const missing = unknown.length ? ` Not shown, since they're not in the searches: ${unknown.join(', ')}.` : ''
    return (
      `The page shows the ${cards.length} options as cards now. Don't list them again. If the user asked for more, offer that too.` +
      ` Then end your turn with a line or two. Their pick comes in a later turn, as a choose_${kind} call.${missing}`
    )
  },
})

// The user booked and paid for a part of the trip themselves, and told us with a button.
// This isn't a tool. The agent can't book, and it can't say that something is booked either. Only the user can.
export function markBooked(agent: LocalAgent, part: string, paid: number | null | undefined, currency: string | null | undefined) {
  const trip = getTrip(agent)
  const chosen = part === 'hotel' ? trip.hotel : trip.flights?.[part]
  if (!chosen) throw new Error(`There's no ${part} in the trip to book.`)
  const paidIn = currency || chosen.currency
  trip.booked = { ...trip.booked, [part]: { at: now(), paid: paid ?? null, currency: paidIn, by: 'the user' } }
  const what = paid != null ? `, paid ${paid} ${paidIn}` : ''
  return saveTrip(agent, trip, `The user booked the ${part}${what}`)
}

// Why a choose_flight or choose_hotel call would swap a part the user has booked, or null if it wouldn't.
export function swapsABooking(agent: LocalAgent, name: string, input: Json): string | null {
  const part = name === 'choose_flight' ? input?.leg : name === 'choose_hotel' ? 'hotel' : null
  if (!part || !getTrip(agent).booked?.[part]) return null
  return `The user has booked the ${part} already. Don't change it. If they want another one, they cancel the booking themselves first.`
}

// Once the user has booked a flight or the hotel, the agent can't swap it for another one.
// Interventions only see the model's tool calls. A click calls the tool directly, so the planner checks it itself.
export class KeepBookings extends InterventionHandler {
  readonly name = 'keep-bookings'

  beforeToolCall(event: BeforeToolCallEvent) {
    const reason = swapsABooking(event.agent as LocalAgent, event.toolUse.name, event.toolUse.input)
    return reason ? deny(reason) : proceed()
  }
}
