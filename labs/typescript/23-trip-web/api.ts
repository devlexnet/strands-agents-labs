// The web page talks to this. It never runs the agent itself: it checks the request, takes the trip's lock,
// and hands the work to the worker. The page then asks for the trip every few seconds until the agent is done.
//
//   POST   /trips                      {"currency": "EUR"}                         start a trip
//   GET    /trips/{id}                 the chat, the progress line, the trip file and the cards
//   POST   /trips/{id}/messages        {"text": "..."}
//   POST   /trips/{id}/choose          {"offerId": "offer-1", "cardId": "..."}   a click on a card
//   POST   /trips/{id}/booked          {"part": "outbound", "paid": 1290}        "I booked it"
//   DELETE /trips/{id}/booked/{part}                                             "I didn't book it after all"
//   POST   /trips/{id}/more            {"offerId": "offer-1", "when": "earlier"}  more flights: earlier, same or later day
//   POST   /trips/{id}/ask             {"action": "plan"}                         a button: plan, forecast or hotels
import { createHash, randomInt } from 'node:crypto'
import { Busy, type Store } from './store.js'
import { now } from './trip.js'

type Json = any

// Limits for visitors who aren't signed in. The searches cost money, so they're kept small.
const limit = (name: string, fallback: number) => Number(process.env[name] ?? fallback)
const TRIPS_PER_VISITOR_PER_DAY = () => limit('TRIPS_PER_VISITOR_PER_DAY', 1)
const TRIPS_PER_DAY = () => limit('TRIPS_PER_DAY', 20)
const MESSAGES_PER_TRIP = () => limit('MESSAGES_PER_TRIP', 12)
const KEEP_DAYS = () => limit('KEEP_DAYS', 7)
const PARTS = ['outbound', 'return', 'hotel']
// The currencies the start page offers. Google Flights and Hotels take all of them.
const CURRENCIES = ['NOK', 'SEK', 'DKK', 'EUR', 'GBP', 'USD', 'CHF', 'PLN', 'ISK']

export type Send = (tripId: string, event: Json) => Promise<void>
export type Answer = [status: number, body: Json]

// The link is the key to the trip, so it can't be guessed: 16 random letters and digits, about 82 bits.
// Lowercase only, since the TypeScript session manager only takes lowercase session ids. The page takes these too.
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
const newTripId = () => Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')

const day = () => new Date().toISOString().slice(0, 10)

// We count trips per visitor, but we don't keep their address. Only a hash of it, salted, for a day.
function visitorId(ip: string) {
  const salt = process.env.VISITOR_SALT ?? 'local'
  return createHash('sha256').update(`${salt}|${day()}|${ip}`).digest('hex').slice(0, 16)
}

function view(tripId: string, item: Json) {
  const messages: Json[] = item.messages ?? []
  return {
    tripId,
    status: item.status ?? 'idle',
    progress: item.progress ?? null,
    error: item.error ?? null,
    messages,
    trip: item.trip ?? null,
    offers: item.offers ?? [],
    currency: item.currency ?? null,
    messagesLeft: MESSAGES_PER_TRIP() - messages.filter((m) => m.typed || m.counts).length,
    expiresAt: item.expiresAt ?? null,
  }
}

const outOfMessages = (): Answer => [
  429,
  { error: `This trip has had its ${MESSAGES_PER_TRIP()} messages. You can still pick, book and download it.` },
]

export async function handle(store: Store, send: Send, method: string, path: string, body: Json, ip: string): Promise<Answer> {
  const parts = path.split('?')[0]!.split('/').filter(Boolean)
  if (parts[0] !== 'trips') return [404, { error: 'Not found.' }]

  if (method === 'POST' && parts.length === 1) {
    if (!(await store.count(`visitor#${visitorId(ip)}`, TRIPS_PER_VISITOR_PER_DAY()))) {
      return [429, { error: "You've planned a trip today already. Come back tomorrow for another one." }]
    }
    if (!(await store.count(`day#${day()}`, TRIPS_PER_DAY()))) {
      return [429, { error: 'The planner has planned all the trips it can for today. Try again tomorrow.' }]
    }
    const tripId = newTripId()
    const expiresAt = Math.floor(Date.now() / 1000) + KEEP_DAYS() * 86_400
    const currency = CURRENCIES.includes(body.currency) ? body.currency : 'NOK'
    await store.create(tripId, { status: 'idle', currency, messages: [], offers: [], createdAt: now(), expiresAt })
    return [201, view(tripId, await store.get(tripId))]
  }

  const tripId = parts[1] ?? ''
  const item = /^[a-z0-9]{16}$/.test(tripId) ? await store.get(tripId) : undefined
  if (!item) return [404, { error: "There's no trip with that link. Trips are kept for a week." }]

  if (method === 'GET' && parts.length === 2) return [200, view(tripId, item)]

  const action = parts[2] ?? ''
  const left = view(tripId, item).messagesLeft
  let event: Json
  let shown: Json = null
  if (method === 'POST' && action === 'messages') {
    const text = String(body.text ?? '').trim()
    if (!text || text.length > 1000) return [400, { error: 'Write a message of up to 1000 characters.' }]
    if (left <= 0) return outOfMessages()
    event = { kind: 'message', text }
    shown = { role: 'user', text, at: now(), typed: true }
  } else if (method === 'POST' && action === 'choose') {
    const offer = (item.offers ?? []).find((o: Json) => o.id === body.offerId)
    const card = offer?.cards.find((c: Json) => c.id === body.cardId)
    if (!card) return [400, { error: "That option isn't on the page any more." }]
    event = { kind: 'choose', offerId: offer.id, cardId: card.id } // the worker adds "Picked ..." once the pick is in the trip
  } else if (method === 'POST' && action === 'more') {
    const offer = (item.offers ?? []).find((o: Json) => o.id === body.offerId && o.kind === 'flight')
    const labels: Record<string, string> = { earlier: 'the day before', same: 'the same day', later: 'the day after' }
    if (!offer || !(body.when in labels)) return [400, { error: 'Say which flights you want more of, and for which day.' }]
    if (left <= 0) return outOfMessages()
    const date = offer.date || offer.cards[0].id.split('|')[0]
    event = { kind: 'more', leg: offer.leg, date, when: body.when }
    shown = { role: 'user', text: `Asked for more flights, ${labels[body.when]}`, at: now(), counts: true }
  } else if (method === 'POST' && action === 'ask') {
    const labels: Record<string, string> = {
      plan: 'Asked for the day plan',
      forecast: 'Asked for the forecast',
      hotels: 'Asked for hotels for these dates',
    }
    if (!(body.action in labels) || !item.trip) {
      return [400, { error: 'Start the trip first, then ask for the plan, the forecast or hotels.' }]
    }
    if (left <= 0) return outOfMessages()
    event = { kind: 'action', action: body.action }
    shown = { role: 'user', text: labels[body.action], at: now(), counts: true }
  } else if (method === 'POST' && action === 'booked') {
    const { part, paid } = body
    if (!PARTS.includes(part) || (paid != null && typeof paid !== 'number')) {
      return [400, { error: 'Say which part you booked: outbound, return or hotel, and what you paid, if you like.' }]
    }
    event = { kind: 'booked', part, paid: paid ?? null, currency: body.currency ?? null }
  } else if (method === 'DELETE' && action === 'booked' && parts.length === 4 && PARTS.includes(parts[3]!)) {
    event = { kind: 'unbooked', part: parts[3] }
  } else {
    return [404, { error: 'Not found.' }]
  }

  try {
    await store.startWork(tripId)
  } catch (error) {
    if (error instanceof Busy) return [409, { error: 'The planner is still working on your last message. Wait for it to finish.' }]
    throw error
  }
  if (shown) await store.update(tripId, { messages: [...(item.messages ?? []), shown], progress: 'Thinking', error: null })
  await send(tripId, event)
  return [202, view(tripId, await store.get(tripId))]
}
