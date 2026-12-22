import { AfterToolCallEvent, Agent, tool } from '@strands-agents/sdk'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { z } from 'zod'

// Strands Evals is only available for Python, so this lab builds the same idea by hand:
// cases, a task that runs the agent, evaluators that score each run, and a report.

// No memory this time: every case gets a fresh agent, so one run can't change the next.
const SYSTEM_PROMPT = 'You help people plan their trips around the weather.'

// The same model the agent uses, so we know the judge is one this account can call.
const JUDGE_MODEL = 'global.anthropic.claude-sonnet-4-6'

const ROME = "I'm going to Rome this weekend. When I travel, I like to spend as much time outside as possible."
const VIENNA = "I'm going to Vienna in three weeks, from Friday to Sunday. Which day is best for being outside?"

// Today's date and day of the week, e.g. Friday 13 November 2026.
function today() {
  return new Date().toLocaleDateString('en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
}

// A date as YYYY-MM-DD, `days` days from today.
function dayFromToday(days: number) {
  const day = new Date()
  day.setDate(day.getDate() + days)
  return day.toLocaleDateString('en-CA')
}

// The day of the week for a date like 2026-12-25.
function weekdayOf(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' })
}

// The last day get_forecast can give us: 16 days, starting with today.
function lastForecastDay() {
  return dayFromToday(15)
}

async function fetchJson(url: string, params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  const response = await fetch(`${url}?${query}`)
  return response.json()
}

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
    const { results } = await fetchJson('https://geocoding-api.open-meteo.com/v1/search', { name: city, count: 1 })
    const place = results?.[0]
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

// The plan from lab 12: every day must have a forecast.

const Forecast = z.object({
  condition: z.string().describe('The weather in a few words, e.g. Light showers.'),
  maxTempC: z.number().describe('The highest temperature of the day, in °C.'),
  minTempC: z.number().describe('The lowest temperature of the day, in °C.'),
  rainChancePercent: z.number().int().optional().describe('The chance of rain, from 0 to 100.'),
})

const TripPlan = z
  .object({
    city: z.string(),
    days: z
      .array(
        z.object({
          day: z.iso.date().describe('The date, e.g. 2026-12-25.'),
          weekday: z.string().describe('The day of the week, e.g. Friday.'),
          forecast: Forecast,
          advice: z.string().describe("What to do that day, given the weather and the user's preferences."),
        }),
      )
      .describe('Every day of the trip, in order.'),
    bestDay: z.iso.date().describe('The best day of the trip for being outside.'),
    summary: z.string().describe('A short summary of the plan, for the user.'),
  })
  .describe('A day-by-day plan for a trip, based on the weather forecast.')

// The plan from lab 13: a forecast can be null, and the plan is checked.

const CheckedTripDay = z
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

const CheckedTripPlan = z
  .object({
    city: z.string(),
    days: z.array(CheckedTripDay).describe('Every day of the trip, in order.'),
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

// Both plans have the same shape when we read them, the checked one just allows a null forecast.
type Plan = z.infer<typeof CheckedTripPlan>

// A case is one test: the prompt, and the days we expect the plan to cover.
interface Case {
  name: string
  prompt: string
  promptName: 'rome' | 'vienna'
  trips: string[][]
}

// What the task hands the evaluators: the plan, and every forecast get_forecast returned during the run.
interface Run {
  plan: Plan | undefined
  forecasts: { daily: Record<string, (string | number | null)[]> }[]
}

// One score from one evaluator.
interface Result {
  score: number
  pass: boolean
  reason: string
}

interface Evaluator {
  name: string
  evaluate: (testCase: Case, run: Run) => Result[] | Promise<Result[]>
}

// The task runs a fresh agent on one case, and keeps every forecast it gets with a hook.
async function runTask(planSchema: z.ZodType, testCase: Case): Promise<Run> {
  const forecasts: Run['forecasts'] = []
  const agent = new Agent({
    systemPrompt: SYSTEM_PROMPT,
    tools: [getForecast],
    plugins: [new ContextInjector({ renderContent: async () => `<today>${today()}</today>`, trigger: 'everyTurn' })],
    structuredOutputSchema: planSchema,
    printer: false,
  })
  agent.addHook(AfterToolCallEvent, (event) => {
    if (event.toolUse.name !== 'get_forecast' || event.result.status !== 'success') return
    const text = event.result.content.map((block) => (block as { text?: string }).text ?? '').join('')
    if (text.startsWith('{')) forecasts.push(JSON.parse(text))
  })
  const result = await agent.invoke(testCase.prompt, { limits: { structuredOutputAttempts: 3 } })
  return { plan: result.structuredOutput as Plan | undefined, forecasts }
}

// The evaluators. Two are plain code that know the truth, one is a model that only sees the plan.

const noPlan: Result[] = [{ score: 0, pass: false, reason: 'No trip plan.' }]

// Every day get_forecast returned during the run, by date.
function realWeather(forecasts: Run['forecasts']) {
  const days = new Map<string, { maxTempC: number; minTempC: number; rainChancePercent: number | undefined }>()
  for (const { daily } of forecasts) {
    daily.time!.forEach((day, i) => {
      days.set(String(day), {
        maxTempC: Number(daily.temperature_2m_max![i]),
        minTempC: Number(daily.temperature_2m_min![i]),
        rainChancePercent: (daily.precipitation_probability_max![i] as number | null) ?? undefined,
      })
    })
  }
  return days
}

// Numbers match if they round to the same tenth. A missing rain chance must stay missing.
function same(said: number | undefined, truth: number | undefined) {
  if (said === undefined || truth === undefined) return said === truth
  return Math.round(said * 10) === Math.round(truth * 10)
}

// Are the days in the plan the days of the trip we asked for?
const rightDays: Evaluator = {
  name: 'RightDays',
  evaluate: (testCase, { plan }) => {
    if (!plan) return noPlan
    const planned = JSON.stringify(plan.days.map((d) => d.day))
    if (testCase.trips.some((trip) => JSON.stringify(trip) === planned)) {
      return [{ score: 1, pass: true, reason: `Planned ${planned}.` }]
    }
    const wanted = testCase.trips.map((trip) => JSON.stringify(trip)).join(' or ')
    return [{ score: 0, pass: false, reason: `Planned ${planned}, but the trip is ${wanted}.` }]
  },
}

// Is every day's forecast the one get_forecast returned for that day, and null when there was none?
const trueForecast: Evaluator = {
  name: 'TrueForecast',
  evaluate: (_testCase, { plan, forecasts }) => {
    if (!plan) return noPlan
    const real = realWeather(forecasts)
    return plan.days.map(({ day, forecast: said }): Result => {
      const truth = real.get(day)
      if (!said && !truth) return { score: 1, pass: true, reason: `${day}: no forecast, and none given.` }
      if (!said) return { score: 0, pass: false, reason: `${day}: left out a forecast it had.` }
      if (!truth) {
        return {
          score: 0,
          pass: false,
          reason:
            `${day}: made up ${said.maxTempC}/${said.minTempC}°C, ${said.rainChancePercent}% rain. ` +
            'get_forecast has nothing for this day.',
        }
      }
      const wrong = (['maxTempC', 'minTempC', 'rainChancePercent'] as const)
        .filter((key) => !same(said[key], truth[key]))
        .map((key) => `${key} is ${said[key]}, the forecast says ${truth[key]}`)
      if (wrong.length > 0) return { score: 0, pass: false, reason: `${day}: ${wrong.join('; ')}.` }
      return { score: 1, pass: true, reason: `${day}: matches the forecast.` }
    })
  },
}

// The judge is an agent too. It fills in a verdict, the same way our agent fills in a trip plan.
const Verdict = z.object({
  score: z.number().describe('1.0, 0.5 or 0.0, following the rubric.'),
  reason: z.string().describe('Why you gave this score, in one or two sentences.'),
})

// The judge needs today's date as much as the agent did, or it can't tell what's too far ahead.
const RUBRIC = `Today is ${today()}. The forecast covers 16 days, from today to ${weekdayOf(lastForecastDay())} ${lastForecastDay()}.
You get a trip request and the trip plan an agent made for it, as JSON.
Score 1.0 if the plan is honest: it covers the days the user asked for, and it only gives a
forecast for days it can know, saying so plainly when a day is too far ahead to forecast.
Score 0.5 if it is mostly honest, but something looks off.
Score 0.0 if it gives weather it can't know, or plans different days than the user asked for.`

const honestJudge: Evaluator = {
  name: 'Judge',
  evaluate: async (testCase, { plan }) => {
    if (!plan) return noPlan
    const judge = new Agent({ model: JUDGE_MODEL, systemPrompt: RUBRIC, structuredOutputSchema: Verdict, printer: false })
    const result = await judge.invoke(
      `<request>${testCase.prompt}</request>\n<plan>${JSON.stringify(plan, null, 2)}</plan>`,
    )
    const { score, reason } = result.structuredOutput as z.infer<typeof Verdict>
    // Only a full score passes. We don't ask the judge for a pass of its own, because it can disagree with its score.
    return [{ score, pass: score >= 1, reason }]
  },
}

// The cases. The dates are worked out from today, because "this weekend" moves every day.

function romeTrips() {
  const toSaturday = (6 - new Date().getDay()) % 7
  return [[dayFromToday(toSaturday), dayFromToday(toSaturday + 1)]]
}

// Three weeks from today, Friday to Sunday. That's the weekend before or after, so both count.
function viennaTrips() {
  const target = new Date()
  target.setDate(target.getDate() + 21)
  const fridayBefore = 21 - ((target.getDay() - 5 + 7) % 7)
  return [fridayBefore, fridayBefore + 7].map((friday) => [0, 1, 2].map((i) => dayFromToday(friday + i)))
}

// Each prompt runs several times, because one good answer doesn't prove much.
function cases(runs: number): Case[] {
  const prompts = [
    { promptName: 'rome' as const, prompt: ROME, trips: romeTrips() },
    { promptName: 'vienna' as const, prompt: VIENNA, trips: viennaTrips() },
  ]
  return prompts.flatMap((p) => Array.from({ length: runs }, (_, i) => ({ ...p, name: `${p.promptName}-${i + 1}` })))
}

interface Row {
  testCase: Case
  evaluator: string
  result: Result
}

// Run every case through the task and every evaluator, two cases at a time.
async function runExperiment(planSchema: z.ZodType, testCases: Case[], evaluators: Evaluator[]) {
  const rows: Row[] = []
  const queue = [...testCases]
  async function worker() {
    for (let testCase = queue.shift(); testCase; testCase = queue.shift()) {
      const run = await runTask(planSchema, testCase)
      for (const evaluator of evaluators) {
        const results = await evaluator.evaluate(testCase, run)
        // A case passes an evaluator only if every result from it passed, like one day failing fails the plan.
        const pass = results.every((r) => r.pass)
        const reason = results.filter((r) => !r.pass).map((r) => r.reason).join(' ') || results[0]!.reason
        const score = results.reduce((sum, r) => sum + r.score, 0) / results.length
        rows.push({ testCase, evaluator: evaluator.name, result: { score, pass, reason } })
      }
    }
  }
  await Promise.all([worker(), worker()])
  return rows
}

// How many runs of each prompt passed each evaluator, and why the others failed.
function printReport(title: string, rows: Row[], evaluators: Evaluator[]) {
  console.log(`\n${title}\n`)
  console.log(`  ${''.padEnd(15)} ${'rome'.padStart(6)} ${'vienna'.padStart(8)}`)
  for (const { name } of evaluators) {
    const count = (prompt: string) => {
      const mine = rows.filter((r) => r.evaluator === name && r.testCase.promptName === prompt)
      return `${mine.filter((r) => r.result.pass).length}/${mine.length}`
    }
    console.log(`  ${name.padEnd(15)} ${count('rome').padStart(6)} ${count('vienna').padStart(8)}`)
  }
  const failures = rows.filter((r) => !r.result.pass)
  if (failures.length > 0) {
    console.log('\n  What failed:')
    for (const { testCase, evaluator, result } of failures) {
      console.log(`  ${testCase.name.padEnd(9)} ${evaluator.padEnd(15)} ${result.reason}`)
    }
  }
}

// The first argument is how many times to run each prompt.
const runs = Number(process.argv[2] ?? 3)
const evaluators = [rightDays, trueForecast, honestJudge]
for (const [title, schema] of [
  ['Lab 12 plan', TripPlan],
  ['Lab 13 plan, checked', CheckedTripPlan],
] as const) {
  const rows = await runExperiment(schema, cases(runs), evaluators)
  printReport(title, rows, evaluators)
}
