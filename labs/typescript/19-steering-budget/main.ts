import { createInterface } from 'node:readline/promises'
import {
  Agent,
  BeforeToolCallEvent,
  InterventionActions,
  InterventionHandler,
  tool,
  type AfterModelCallEvent,
  type AfterToolCallEvent,
} from '@strands-agents/sdk'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { HumanInTheLoop } from '@strands-agents/sdk/vended-interventions/hitl'
import { z } from 'zod'
import { closeAll, convertCurrency, fetchJson, today, travel } from './trip-tools.js'

const { proceed, deny, guide } = InterventionActions

// Our rule, not the user's: what a hotel may cost for the whole stay. Like a company's travel policy.
const HOTEL_LIMIT_NOK = 2000

const SYSTEM_PROMPT = `You help people find and book hotels.
Every price you mention comes from a tool, with its currency. Never guess a price.`

// What the agent booked in this run, so we know if it still has a question for us.
const booked: string[] = []

const bookHotel = tool({
  name: 'book_hotel',
  description: 'Book a hotel room.',
  inputSchema: z.object({
    hotel: z.string().describe("The hotel's name."),
    checkIn: z.string().describe('The check-in date, as YYYY-MM-DD.'),
    checkOut: z.string().describe('The check-out date, as YYYY-MM-DD.'),
    pricePerNight: z.number().describe('The price per night, from search_hotels or hotel_prices.'),
    currency: z.string().describe('The currency of the price, e.g. NOK.'),
  }),
  // This lab books nothing. A real agent would call a booking service here.
  callback: ({ hotel, checkIn, checkOut }) => {
    booked.push(hotel)
    return `Booked ${hotel} from ${checkIn} to ${checkOut}. (Not really: this lab books nothing.)`
  },
})

const nights = (checkIn: string, checkOut: string) => Math.round((Date.parse(checkOut) - Date.parse(checkIn)) / 86_400_000)

// Stops a booking that costs more than our limit, and tells the model why.
class StayInBudget extends InterventionHandler {
  readonly name = 'stay-in-budget'

  async beforeToolCall(event: BeforeToolCallEvent) {
    if (event.toolUse.name !== 'book_hotel') return proceed()
    const booking = event.toolUse.input as { hotel: string; checkIn: string; checkOut: string; pricePerNight: number; currency: string }
    const stay = nights(booking.checkIn, booking.checkOut)
    const total = booking.pricePerNight * stay
    const currency = booking.currency.toUpperCase()
    const rate =
      currency === 'NOK' ? 1 : (await fetchJson('https://api.frankfurter.dev/v1/latest', { base: currency, symbols: 'NOK' })).rates.NOK
    const totalNok = Math.round(total * rate)
    if (totalNok > HOTEL_LIMIT_NOK) {
      console.log(`[stay-in-budget] deny: ${booking.hotel} is ${totalNok} NOK for ${stay} nights, the limit is ${HOTEL_LIMIT_NOK} NOK`)
      return deny(
        `${booking.hotel} costs ${totalNok} NOK for ${stay} nights, and the limit for a hotel is ${HOTEL_LIMIT_NOK} NOK. ` +
          "Pick a hotel within the limit, or tell the user why you can't.",
      )
    }
    console.log(`[stay-in-budget] ok: ${booking.hotel} is ${totalNok} NOK for ${stay} nights`)
    return proceed()
  }
}

// The amounts of money in a text, like €54, 54 EUR or 1,363.65 NOK.
function amounts(text: string) {
  const found = new Set<number>()
  for (const match of text.matchAll(/(?:€|EUR|NOK|kr)\s?(\d[\d,. ]*\d|\d)|(\d[\d,. ]*\d|\d)\s?(?:€|EUR|NOK|kr)/g)) {
    const value = Number((match[1] ?? match[2])!.replaceAll(' ', '').replaceAll(',', ''))
    if (!Number.isNaN(value)) found.add(Math.round(value * 100) / 100)
  }
  return found
}

// Sends the answer back if it has a price that no tool gave us.
// A price can also be a tool's price times a number of nights, or rounded. Anything else, the model made up.
class NoMadeUpPrices extends InterventionHandler {
  readonly name = 'no-made-up-prices'
  private seen: number[] = []
  private retries = 0

  constructor(private readonly maxRetries = 2) {
    super()
  }

  beforeInvocation() {
    this.seen = []
    this.retries = 0
    return proceed()
  }

  afterToolCall(event: AfterToolCallEvent) {
    for (const number of JSON.stringify(event.result.content).match(/\d+(?:\.\d+)?/g) ?? []) {
      for (let stay = 1; stay <= 14; stay++) this.seen.push(Number(number) * stay)
    }
    return proceed()
  }

  afterModelCall(event: AfterModelCallEvent) {
    if (event.stopData?.stopReason !== 'endTurn') return proceed()
    const text = event.stopData.message.content.map((block) => ('text' in block ? block.text : '')).join('')
    // Rounding is fine: 3,111 NOK for 3,110.82 NOK isn't made up.
    const madeUp = [...amounts(text)].filter((amount) => !this.seen.some((seen) => Math.abs(amount - seen) < 1)).sort((a, b) => a - b)
    if (madeUp.length === 0) return proceed()
    if (this.retries >= this.maxRetries) {
      console.log(`[no-made-up-prices] still ${madeUp} after ${this.retries} tries, letting it through`)
      return proceed()
    }
    this.retries++
    console.log(`[no-made-up-prices] guide: ${madeUp} are in no tool result`)
    return guide(
      `These amounts aren't in any tool result: ${madeUp.join(', ')}. ` +
        'Remove them, or get them from a tool. For a price in another currency, use convert_currency.',
    )
  }
}

// Asks in the terminal. --yes or --no answer for you, so the lab can run on its own.
async function askUser(prompt: string) {
  console.log(`\n[human-in-the-loop] ${prompt}`)
  if (process.argv.includes('--yes') || process.argv.includes('--no')) {
    const answer = process.argv.includes('--yes') ? 'yes' : 'no'
    console.log(`[human-in-the-loop] answered ${answer}`)
    return answer
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await terminal.question('Approve? (y/n) ')
  terminal.close()
  return answer
}

const agent = new Agent({
  systemPrompt: SYSTEM_PROMPT,
  tools: [travel('search_hotels', 'hotel_prices'), convertCurrency, bookHotel],
  plugins: [new ContextInjector({ renderContent: async () => `<today>${today()}</today>`, trigger: 'everyTurn' })],
  // In order: the budget is checked before a human is asked to approve the booking.
  interventions: [
    new StayInBudget(),
    new NoMadeUpPrices(),
    new HumanInTheLoop({ allowedTools: ['search_hotels', 'hotel_prices', 'convert_currency'], ask: askUser }),
  ],
})

agent.addHook(BeforeToolCallEvent, (event) => {
  console.log(`\n[tool] ${event.toolUse.name}(${JSON.stringify(event.toolUse.input).slice(0, 140)})`)
})

const prompt = process.argv.slice(2).filter((arg) => !arg.startsWith('--')).join(' ')
await agent.invoke(prompt || 'Book the best-rated hotel you can find in Vienna, from Friday 8 to Sunday 10 January 2027.')

// After a denied booking, the agent usually asks what to do next. We answer, like a user would.
if (!booked.length && !prompt && !process.argv.includes('--no')) {
  console.log('\n> Yes, please book the best-rated one within the limit.\n')
  await agent.invoke('Yes, please book the best-rated one within the limit.')
}
await closeAll()
