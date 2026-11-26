import {
  AfterToolCallEvent,
  Agent,
  BeforeToolCallEvent,
  type Interrupt,
  MemoryManager,
  SessionManager,
  tool,
} from '@strands-agents/sdk'
import { createInterface } from 'node:readline/promises'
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
})

// Pause the agent before it saves anything to memory, and ask us first.
agent.addHook(BeforeToolCallEvent, (event) => {
  if (event.toolUse.name !== 'add_memory') return
  const { entries } = event.toolUse.input as { entries: string[] }
  // The first time, this stops the agent. When we resume it, it returns our answer.
  const answer = event.interrupt<string>({ name: 'approve_memory', reason: entries })
  if (answer !== 'yes') {
    event.cancel =
      'Not saved. The user said no to saving this to memory, ' +
      "so don't tell them it was saved or that you'll remember it next time."
  }
})

// Print each tool call and its input, before the tool runs.
agent.addHook(BeforeToolCallEvent, (event) => {
  console.log(`\n[hook] ${event.toolUse.name} called with ${JSON.stringify(event.toolUse.input)}`)
})

// Print how each tool call went, and how much it gave back to the model.
agent.addHook(AfterToolCallEvent, (event) => {
  const size = JSON.stringify(event.result.content).length
  console.log(`[hook] ${event.toolUse.name} finished with ${event.result.status}, ${size} characters`)
})

// Show what the agent wants to save, and send our answer back to it.
async function askUser(interrupt: Interrupt) {
  console.log('\n\nThe agent wants to save this to memory:')
  for (const entry of interrupt.reason as string[]) {
    for (const line of entry.split('\n')) console.log(`  ${line}`)
  }
  const terminal = createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await terminal.question('Save it? (yes/no) ')).trim().toLowerCase()
  terminal.close()
  return { interruptResponse: { interruptId: interrupt.id, response: answer } }
}

let result = await agent.invoke(prompt)

// An interrupt stops the agent and hands the question to us. We answer, and the agent picks up where it left off.
while (result.stopReason === 'interrupt') {
  const answers = []
  for (const interrupt of result.interrupts ?? []) answers.push(await askUser(interrupt))
  result = await agent.invoke(answers)
}
