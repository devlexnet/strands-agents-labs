// One trip agent, two hosts. Lambda and AgentCore both call runTurn, with the same code and the same sessions.
//
// The session (the conversation and the trip) goes to S3 when TRIPS_BUCKET is set, and to .strands/ when it isn't.
// So a turn can land on any copy of the agent, on either host, and pick up where the last one stopped.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AfterToolCallEvent, Agent, BeforeToolCallEvent, SessionManager } from '@strands-agents/sdk'
import { LocalFileStorage, S3Storage } from '@strands-agents/sdk/storage'
import { ContextInjector } from '@strands-agents/sdk/vended-plugins/context-injector'
import { checkForecast, planDays, startTrip, typicalWeather } from './trip.js'
import { today, transitRoute, wikivoyage } from './trip-tools.js'

const SYSTEM_PROMPT = `You plan one trip with the user, over many conversations. The trip file is the plan, so keep it up to date.
Use the trip tools to change it: start_trip, typical_weather, check_forecast and plan_days.
This planner doesn't search flights or hotels. Plan the days from the arrival day to the day home.
Plan the days for the weather you have, and give each outdoor day an indoor alternative.
When a forecast comes in, plan the days again for it.
Every price, time and place comes from a tool. Never guess one. If a tool has no answer, say so.`

const HERE = dirname(fileURLToPath(import.meta.url))

// How many tool calls may fail in one turn before the agent has to stop and answer.
const MAX_FAILED_TOOL_CALLS = 5

function storage() {
  const bucket = process.env.TRIPS_BUCKET
  return bucket ? new S3Storage(bucket, { prefix: 'sessions/' }) : new LocalFileStorage(join(HERE, '.strands'))
}

// Stop a turn that keeps calling tools that fail. Without this, a forecast for a date in the past failed 19 times
// and a transit route 24 times in one turn, and the model kept trying. Each try sends the whole conversation again.
function limitFailedTools(agent: Agent) {
  let failed = 0
  agent.addHook(AfterToolCallEvent, (event) => {
    if (event.result.status === 'error') failed++
  })
  agent.addHook(BeforeToolCallEvent, (event) => {
    if (failed >= MAX_FAILED_TOOL_CALLS) {
      event.cancel =
        `Not run: ${failed} tool calls have failed in this turn. ` +
        'Stop calling tools now, and tell the user what failed and what they can do about it.'
    }
  })
}

export function buildAgent(sessionId: string) {
  const agent = new Agent({
    ...(process.env.MODEL_ID ? { model: process.env.MODEL_ID } : {}),
    systemPrompt: SYSTEM_PROMPT,
    tools: [startTrip, typicalWeather, checkForecast, planDays, wikivoyage, transitRoute],
    sessionManager: new SessionManager({ sessionId, storage: storage() }),
    // Today's date and the trip file, at the start of every turn, so the model always works on the latest.
    plugins: [
      new ContextInjector({
        renderContent: async ({ appState }) => {
          const trip = appState.get('trip')
          return `<today>${today()}</today>\n<trip>${trip ? JSON.stringify(trip) : 'No trip yet.'}</trip>`
        },
        trigger: 'everyTurn',
      }),
    ],
    // A host has no terminal to print to. The reply goes back in the answer.
    printer: false,
  })
  limitFailedTools(agent)
  return agent
}

// One turn: load the session, answer, save it. What comes back is the same on both hosts.
export async function runTurn(sessionId: string, prompt: string) {
  const agent = buildAgent(sessionId)
  const result = await agent.invoke(prompt)
  return {
    sessionId,
    reply: String(result),
    usage: result.metrics?.accumulatedUsage,
    messages: agent.messages.length,
    trip: agent.appState.get('trip') ?? null,
  }
}
