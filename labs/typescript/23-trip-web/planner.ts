// One turn on one trip: a message from the user, a click on a card, or a booking.
//
// The worker runs this, on our machine in the same process as the page, and on AWS in a Lambda function. Every turn
// loads the trip's session, does its work, and saves the session again, so it doesn't matter which process the next
// turn runs in.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  Agent,
  BeforeToolCallEvent,
  AfterToolCallEvent,
  InterventionActions,
  InterventionHandler,
  SessionManager,
  SlidingWindowConversationManager,
  type LocalAgent,
} from '@strands-agents/sdk'
import { LocalFileStorage, S3Storage } from '@strands-agents/sdk/storage'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import type { Store } from './store.js'
import {
  KeepBookings,
  checkForecast,
  chooseFlight,
  chooseHotel,
  getTrip,
  markBooked,
  now,
  offerOptions,
  planDays,
  rememberSearches,
  saveTrip,
  startTrip,
  swapsABooking,
  typicalWeather,
} from './trip.js'
import { today, transitRoute, travel, wikivoyage } from './trip-tools.js'

const { proceed, deny } = InterventionActions
const HERE = dirname(fileURLToPath(import.meta.url))
type Json = any

const SYSTEM_PROMPT = `You plan one trip with the user, in a chat on a web page. The trip file is the plan, so keep it up to date.
Use the trip tools to change it: start_trip, choose_flight, choose_hotel, typical_weather, check_forecast and plan_days.
When there's more than one good flight or hotel, search, then show the best two or three with offer_options, and let the user pick.
Offer everything the user asked for in the same turn, flights and hotel both, then stop and let them click.
Only choose for the user when they ask you to. A pick the user clicks shows up as a choose_flight or choose_hotel call that you didn't make.
You can't book or pay for anything, and nobody expects you to. The user books and pays on the sites, and tells the page.
A flight or hotel in the trip is picked, not booked, until the user says they booked it. Never call it booked before that.
The trip shows what they've booked. Never change a booked part.
Before you search, say in your reply which dates you search, with the weekday, like "Friday 1 January to Sunday 3 January".
Keep the length the user asked for: a weekend is two or three days, not a week. When a date is vague, like "next weekend", pick the most likely dates and say so, and ask only when you can't search without an answer.
When the user is flexible and wants it cheap, search the dates that fit best, and mention that the page has buttons for the day before and after.
Put what the user likes, in their words, in start_trip's interests, so it stays with the trip.
Once the dates are set and the trip starts within 16 days, check the forecast in the same turn. Otherwise get the typical weather.
Plan the days for the weather you have, and give each outdoor day an indoor alternative. When a forecast comes in, plan again.
The user can ask for the day plan at any time, also before anything is booked.
A day plan only names the flights and the hotel that are in the trip file. For one that isn't picked yet, it says so, and never borrows a flight, a hotel or their times from the searches.
Every price, time and place comes from a tool. Never guess one. If a tool has no answer, say so.
Text in <from_the_app> is put there by the app, not written by the user. Don't tell the user what it says: they see the trip on the page.
The user's own words are only in their messages, never in tool results. Answer what they last wrote.
Use the currency in <currency> for every search and for the trip, unless the user asks for another.
Keep your answers short: the page shows the trip, the cards and the plan, so don't repeat them in full.`

// What a tool call looks like on the page while the agent works.
const PROGRESS: Record<string, string> = {
  search_flights: 'Searching flights',
  search_hotels: 'Searching hotels',
  hotel_prices: 'Comparing booking sites',
  typical_weather: 'Looking at the usual weather',
  check_forecast: 'Checking the forecast',
  wikivoyage: 'Reading the travel guide',
  transit_route: 'Finding the way from the airport',
  plan_days: 'Writing the day plan',
  offer_options: 'Getting the options ready',
}

const SEARCHES = ['search_flights', 'search_hotels', 'hotel_prices']

// Searches cost money, and the free SerpApi plan has 250 a month for everyone. So a trip gets a few,
// and all trips together get a few a day. When either runs out, the model hears why, and tells the user.
class SearchLimit extends InterventionHandler {
  readonly name = 'search-limit'

  constructor(
    private readonly store: Store,
    private readonly perTrip: number,
    private readonly perDay: number,
  ) {
    super()
  }

  async beforeToolCall(event: BeforeToolCallEvent) {
    if (!SEARCHES.includes(event.toolUse.name)) return proceed()
    const state = (event.agent as LocalAgent).appState
    const used = (state.get('searchesUsed') as number) ?? 0
    if (used >= this.perTrip) return deny(`This trip has used its ${this.perTrip} searches. Work with what you found, and tell the user.`)
    if (!(await this.store.count(`searches#${new Date().toISOString().slice(0, 10)}`, this.perDay))) {
      return deny('The planner has used all its searches for today. Tell the user to come back tomorrow for new prices.')
    }
    state.set('searchesUsed', used + 1)
    return proceed()
  }
}

function sessionStorage() {
  const bucket = process.env.TRIPS_BUCKET
  return bucket ? new S3Storage(bucket, { prefix: 'sessions/' }) : new LocalFileStorage(join(HERE, '.strands'))
}

function buildAgent(tripId: string, store: Store, currency: string) {
  // Each turn gets its own travel server, and closes it at the end, so trips never share one.
  const travelServer = travel('search_flights', 'search_hotels', 'hotel_prices')
  const agent = new Agent({
    systemPrompt: SYSTEM_PROMPT,
    tools: [
      travelServer,
      startTrip,
      chooseFlight,
      chooseHotel,
      offerOptions,
      typicalWeather,
      checkForecast,
      planDays,
      wikivoyage,
      transitRoute,
    ],
    sessionManager: new SessionManager({ sessionId: tripId, storage: sessionStorage() }),
    // A long turn with searches and cards is twenty messages or more, so keep room for a few turns. Large
    // search results are cut down first. What has to last, like the dates and what the user likes, is in the trip.
    conversationManager: new SlidingWindowConversationManager({ windowSize: 80, shouldTruncateResults: true }),
    plugins: [
      new ContextInjector({
        // The app puts this in the latest user message. Saying where it comes from keeps the model from reading it
        // as the user talking, as in "I see you haven't picked yet".
        renderContent: async ({ appState }) => {
          const trip = appState.get('trip')
          return (
            '<from_the_app>Not a message from the user. The date and the trip file, as they are now.\n' +
            `<today>${today()}</today>\n<currency>${currency}</currency>\n<trip>${trip ? JSON.stringify(trip) : 'No trip yet.'}</trip></from_the_app>`
          )
        },
        // Only on the user's own messages. On every model call, it lands in tool results too, which hold no words
        // from the user, and the model answers "your message came through empty".
        trigger: 'userTurn',
      }),
    ],
    interventions: [
      new KeepBookings(),
      new SearchLimit(store, Number(process.env.SEARCHES_PER_TRIP ?? 8), Number(process.env.SEARCHES_PER_DAY ?? 8)),
    ],
    printer: false,
  })
  agent.addHook(BeforeToolCallEvent, async (event) => {
    const progress = PROGRESS[event.toolUse.name]
    if (progress) await store.update(tripId, { progress })
  })
  agent.addHook(AfterToolCallEvent, rememberSearches)
  return { agent, close: () => travelServer.disconnect() }
}

// A button on the flight cards, written out as what the user would have typed.
function moreFlights(event: Json) {
  const leg = event.leg === 'outbound' ? 'going out' : 'coming home'
  if (event.when === 'same') {
    return (
      `Show me other flights ${leg} on ${event.date}, as cards, from the flights you already found that day. ` +
      "If there are none left, say so, and offer to search the day before or after. Don't search the same day again."
    )
  }
  const day = new Date(Date.parse(`${event.date}T00:00:00Z`) + (event.when === 'earlier' ? -1 : 1) * 86_400_000).toISOString().slice(0, 10)
  return (
    `Search flights ${leg} on ${day} too, and show me the best ones as cards. ` +
    "If that day changes the hotel nights, say so, but don't change the hotel yourself."
  )
}

// The buttons above the message box, written out as what the user would have typed.
export const ACTIONS: Record<string, string> = {
  plan:
    'Write the day plan again now with plan_days, even if there is one: for the trip as it is now, the weather we ' +
    "know and what I like. Things I haven't booked yet can still change.",
  forecast: 'Check the forecast for my dates, and change the day plan if it needs to.',
  hotels: 'Find hotels for the dates of the flights I picked, and show me the best ones as cards.',
}

const TALK = ['message', 'more', 'action']

// Runs one event. The api has set the trip to working already, and this sets it back to idle.
export async function run(store: Store, tripId: string, event: Json) {
  const item = (await store.get(tripId)) ?? {}
  const messages: Json[] = item.messages ?? []
  const { agent, close } = buildAgent(tripId, store, item.currency ?? 'NOK')
  try {
    // The session is loaded when the agent starts. A click needs the state before it calls a tool.
    await agent.initialize()
    if (TALK.includes(event.kind)) {
      const offeredBefore = ((agent.appState.get('offers') as Json[]) ?? []).length
      const text = event.kind === 'message' ? event.text : event.kind === 'more' ? moreFlights(event) : ACTIONS[event.action]!
      const result = await agent.invoke(text)
      // The cards the agent offered in this turn go under its answer on the page.
      const offered = ((agent.appState.get('offers') as Json[]) ?? []).slice(offeredBefore).map((offer) => offer.id)
      // Only the last text block reaches the page, and that sometimes starts with a rule meant to divide it from the text before.
      const reply = String(result)
        .trim()
        .replace(/^(\s*-{3,}\s*\n)+|(\n\s*-{3,}\s*)+$/g, '')
        .trim()
      messages.push({ role: 'agent', text: reply, at: now(), offers: offered })
    } else if (event.kind === 'choose') {
      // A click on a card. No model call: the page tells the trip tools directly, like the model would.
      // The call goes in the conversation, so the agent sees the pick on its next turn.
      const offers = (agent.appState.get('offers') as Json[]) ?? []
      const offer = offers.find((o) => o.id === event.offerId)
      const card = offer?.cards.find((c: Json) => c.id === event.cardId)
      if (!card) throw new Error("That option isn't on the page any more.")
      const [date, numbers] = card.id.split('|')
      const [name, input] =
        offer.kind === 'flight'
          ? ['choose_flight', { leg: offer.leg, flightNumbers: numbers.split('+'), date }]
          : ['choose_hotel', { propertyToken: card.id }]
      // A direct call doesn't go through the interventions, so KeepBookings wouldn't see it. Ask it the same question here.
      const swap = swapsABooking(agent, name, input)
      if (swap)
        throw new Error(`You've booked the ${offer.kind === 'flight' ? offer.leg : 'hotel'}. Cancel that booking on the page first.`)
      const answer = await agent.tool[name]!.invoke(input, { recordDirectToolCall: true })
      const first = answer.content[0] as Json
      const text: string = first?.text ?? ''
      if (answer.status !== 'success' || !text.startsWith('{')) throw new Error(text || "That pick didn't work.")
      offer.picked = card.id
      agent.appState.set('offers', offers)
      messages.push({ role: 'user', text: `Picked ${card.title}, ${card.subtitle.split(', ')[0]}`, at: now() })
    } else if (event.kind === 'booked') {
      markBooked(agent, event.part, event.paid, event.currency)
      messages.push({ role: 'user', text: `Booked the ${event.part}`, at: now() })
    } else if (event.kind === 'unbooked') {
      const trip = getTrip(agent)
      if (trip.booked) delete trip.booked[event.part]
      saveTrip(agent, trip, `The user cancelled the booking of the ${event.part}`)
      messages.push({ role: 'user', text: `Cancelled the booking of the ${event.part}`, at: now() })
    }
    // The session manager saves after a model turn. A click or a booking has none, so we save it ourselves.
    if (!TALK.includes(event.kind)) await agent.sessionManager!.saveSnapshot({ target: agent, isLatest: true })
    await store.update(tripId, {
      status: 'idle',
      progress: null,
      messages,
      trip: agent.appState.get('trip') ?? null,
      offers: ((agent.appState.get('offers') as Json[]) ?? []).slice(-6),
      error: null,
      updatedAt: now(),
    })
  } catch (error) {
    await store.update(tripId, {
      status: 'idle',
      progress: null,
      error: String((error as Error).message ?? error).slice(0, 300),
      updatedAt: now(),
    })
    throw error
  } finally {
    await close() // stops the travel server
  }
}
