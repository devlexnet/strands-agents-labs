// The agent on AgentCore Runtime: a plain HTTP server on port 8080 with POST /invocations and GET /ping.
//
// That's the whole contract for the HTTP protocol. AgentCore gives each session its own microVM,
// and sends the session id in a header.
import { createServer } from 'node:http'
import { runTurn } from './agent.js'

const SESSION_HEADER = 'x-amzn-bedrock-agentcore-runtime-session-id'
let working = 0
let lastChange = Math.floor(Date.now() / 1000)

const server = createServer(async (request, response) => {
  const send = (status: number, body: unknown) => {
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  if (request.method === 'GET' && request.url === '/ping') {
    // HealthyBusy tells AgentCore the session is still working on something, so it isn't idle.
    return send(200, { status: working ? 'HealthyBusy' : 'Healthy', time_of_last_update: lastChange })
  }
  if (request.method !== 'POST' || request.url !== '/invocations') return send(404, { error: 'Not found' })

  let body = ''
  for await (const chunk of request) body += chunk
  working++
  lastChange = Math.floor(Date.now() / 1000)
  try {
    const payload = JSON.parse(body)
    // Locally there's no header unless you send one, so the payload can name the session too.
    const sessionId = (request.headers[SESSION_HEADER] as string | undefined) ?? payload.sessionId ?? 'local-trip'
    send(200, await runTurn(sessionId, payload.prompt))
  } catch (error) {
    console.error(error)
    send(500, { error: String(error) })
  } finally {
    working--
    lastChange = Math.floor(Date.now() / 1000)
  }
})

server.listen(Number(process.env.PORT ?? 8080), () => console.log(`Listening on ${process.env.PORT ?? 8080}`))
