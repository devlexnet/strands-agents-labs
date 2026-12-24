import {
  AfterToolCallEvent,
  Agent,
  BeforeToolCallEvent,
  MemoryManager,
  SessionManager,
  tool,
} from '@strands-agents/sdk'
import { LocalFileStorage } from '@strands-agents/sdk/storage'
import { FileMemoryStore } from '@strands-agents/sdk/vended-memory-stores/file-memory-store'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { z } from 'zod'

const DEFAULT_SESSION_ID = 'lisbon'
const DEFAULT_PROMPT = 'Which day of my trip is best for being outside?'
const SESSIONS_DIR = new URL('./sessions', import.meta.url).pathname
const LAB_DIR = new URL('.', import.meta.url).pathname

const SYSTEM_PROMPT = `You help people plan their trips around the weather.
Search your memory for the user's preferences before you give advice.
When the user tells you something about themselves, like what they enjoy doing
on a trip, save it to memory under the heading "# User preferences" before you answer.`

// Today's date and day of the week, e.g. Friday 13 November 2026.
function today() {
  return new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

async function fetchJson(url: string, params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  const response = await fetch(`${url}?${query}`)
  return response.json()
}

// Look up a city's coordinates with Open-Meteo's geocoding API.
async function findCity(city: string) {
  const { results } = await fetchJson('https://geocoding-api.open-meteo.com/v1/search', {
    name: city,
    count: 1,
  })
  return results?.[0]
}

const getWeather = tool({
  name: 'get_weather',
  description: 'Get the current weather for a city, as it is right now.',
  inputSchema: z.object({
    city: z.string().describe('The name of the city, e.g. Lisbon.'),
  }),
  callback: async ({ city }) => {
    const place = await findCity(city)
    if (!place) return `Could not find a city named ${city}.`
    const weather = await fetchJson('https://api.open-meteo.com/v1/forecast', {
      latitude: place.latitude,
      longitude: place.longitude,
      current: 'temperature_2m,precipitation,weather_code,wind_speed_10m',
      timezone: 'auto',
    })
    return JSON.stringify({ city: place.name, country: place.country, ...weather })
  },
})

const getForecast = tool({
  name: 'get_forecast',
  description:
    'Get the daily weather forecast for a city, starting with today. ' +
    'Use this for questions about tomorrow or the coming days.',
  inputSchema: z.object({
    city: z.string().describe('The name of the city, e.g. Lisbon.'),
    days: z
      .number()
      .int()
      .min(1)
      .max(16)
      .default(3)
      .describe('Number of days to forecast. Day 1 is today, day 2 is tomorrow.'),
  }),
  callback: async ({ city, days }) => {
    const place = await findCity(city)
    if (!place) return `Could not find a city named ${city}.`
    const forecast = await fetchJson('https://api.open-meteo.com/v1/forecast', {
      latitude: place.latitude,
      longitude: place.longitude,
      daily:
        'weather_code,temperature_2m_max,temperature_2m_min,' +
        'precipitation_sum,precipitation_probability_max',
      forecast_days: days,
      timezone: 'auto',
    })
    return JSON.stringify({ city: place.name, country: place.country, ...forecast })
  },
})

// The day of the week for a date like 2026-12-25.
function weekdayOf(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })
}

// The last day get_forecast can give us: 16 days, starting with today.
function lastForecastDay() {
  const last = new Date()
  last.setDate(last.getDate() + 15)
  return last.toLocaleDateString('en-CA') // YYYY-MM-DD
}

const Forecast = z.object({
  condition: z.string().describe('The weather in a few words, e.g. Light showers.'),
  maxTempC: z.number().describe('The highest temperature of the day, in °C.'),
  minTempC: z.number().describe('The lowest temperature of the day, in °C.'),
  rainChancePercent: z.number().int().optional().describe('The chance of rain, from 0 to 100.'),
})

// Errors go back to the model, so they say what's wrong and what to do instead.
const TripDay = z
  .object({
    day: z.iso.date().describe('The date, e.g. 2026-12-25.'),
    weekday: z.string().describe('The day of the week, e.g. Friday.'),
    forecast: Forecast.nullable().describe(
      'The forecast for this day, or null when get_forecast has no forecast for it.',
    ),
    advice: z.string().describe("What to do that day, given the weather and the user's preferences."),
  })
  .superRefine((tripDay, ctx) => {
    const actual = weekdayOf(tripDay.day)
    if (tripDay.weekday !== actual) {
      ctx.addIssue({ code: 'custom', message: `${tripDay.day} is a ${actual}, not a ${tripDay.weekday}.` })
    }
    const last = lastForecastDay()
    if (tripDay.forecast !== null && tripDay.day > last) {
      ctx.addIssue({
        code: 'custom',
        message:
          `There is no forecast for ${tripDay.day}. The forecast ends on ${last}. ` +
          "Set forecast to null for this day, and tell the user it's too far ahead to know.",
      })
    }
  })

const TripPlan = z
  .object({
    city: z.string(),
    days: z.array(TripDay).describe('Every day of the trip, in order.'),
    bestDay: z.iso
      .date()
      .nullable()
      .describe('The best day of the trip for being outside, or null if no day has a forecast.'),
    summary: z.string().describe('A short summary of the plan, for the user.'),
  })
  .superRefine((plan, ctx) => {
    const known = plan.days.filter((d) => d.forecast !== null).map((d) => d.day)
    if (plan.bestDay !== null && !known.includes(plan.bestDay)) {
      ctx.addIssue({
        code: 'custom',
        message: `bestDay ${plan.bestDay} has no forecast. Pick one of ${JSON.stringify(known)}, or set it to null.`,
      })
    }
  })
  .describe('A day-by-day plan for a trip, based on the weather forecast.')

type TripPlan = z.infer<typeof TripPlan>

// Our code writes the table now, from the fields the model filled in.
function printPlan(plan: TripPlan) {
  console.log(`\n\nTrip plan for ${plan.city}\n`)
  for (const tripDay of plan.days) {
    const f = tripDay.forecast
    let weather = 'no forecast yet'
    if (f !== null) {
      const rain = f.rainChancePercent !== undefined ? `${f.rainChancePercent}% rain` : 'rain unknown'
      weather = `${f.condition}, ${f.maxTempC}/${f.minTempC}°C, ${rain}`
    }
    console.log(`  ${tripDay.weekday.padEnd(9)} ${tripDay.day}  ${weather}`)
    console.log(`  ${''.padEnd(9)} ${tripDay.advice}`)
  }
  console.log(`\n  Best day: ${plan.bestDay ?? 'too early to tell'}`)
  console.log(`  ${plan.summary}`)
}

// The first argument picks the session, the rest is the prompt.
const sessionId = process.argv[2] || DEFAULT_SESSION_ID
const prompt = process.argv.slice(3).join(' ') || DEFAULT_PROMPT

// The session manager saves the conversation to disk after each run, and loads it again on the next.
const sessionManager = new SessionManager({
  sessionId,
  storage: new LocalFileStorage(SESSIONS_DIR),
})

// The memory store is shared by all sessions, and saves what the agent learns about us in memory/.
const memoryStore = new FileMemoryStore({ name: 'travel', storage: new LocalFileStorage(LAB_DIR) })
const memoryManager = new MemoryManager({ stores: [memoryStore], addToolConfig: true, injection: false })

// The context injector adds today's date to what the model sees, on every call to the model.
const todayInjector = new ContextInjector({
  renderContent: async () => `<today>${today()}</today>`,
  trigger: 'everyTurn',
})

const agent = new Agent({
  systemPrompt: SYSTEM_PROMPT,
  tools: [getWeather, getForecast],
  sessionManager,
  memoryManager,
  plugins: [todayInjector],
  // The model ends every run by filling in a TripPlan, and Strands checks it against the schema.
  structuredOutputSchema: TripPlan,
})

// Print each tool call and its input, before the tool runs.
agent.addHook(BeforeToolCallEvent, (event) => {
  console.log(`\n[hook] ${event.toolUse.name} called with\n${JSON.stringify(event.toolUse.input, null, 2)}`)
})

// Print how each tool call went, and how much it gave back to the model.
agent.addHook(AfterToolCallEvent, (event) => {
  const size = JSON.stringify(event.result.content).length
  console.log(`[hook] ${event.toolUse.name} finished with ${event.result.status}, ${size} characters`)
  // When the trip plan fails our checks, show what the model is told to fix.
  if (event.toolUse.name === 'strands_structured_output' && event.result.status === 'error') {
    console.log(event.result.content.map((block) => (block as { text?: string }).text ?? '').join('\n'))
  }
})

// A failed check goes back to the model as a tool error, and it tries again. Three tries, then we stop.
const result = await agent.invoke(prompt, { limits: { structuredOutputAttempts: 3 } })
if (result.structuredOutput === undefined) {
  console.log(`\n\nNo valid trip plan. The agent stopped with ${result.stopReason}.`)
} else {
  printPlan(result.structuredOutput as TripPlan)
}
