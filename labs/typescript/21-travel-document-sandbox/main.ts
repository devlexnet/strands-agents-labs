import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { AfterToolCallEvent, Agent, BeforeToolCallEvent } from '@strands-agents/sdk'
import { DockerSandbox } from '@strands-agents/sdk/sandbox/docker'

const CONTAINER = 'trip-document-sandbox'

const SYSTEM_PROMPT = `You turn a trip file into a travel document that a traveller can print and take with them.
You work in a sandbox with Python 3.13 and its standard library, and no internet.
Write a Python script, run it, and check its output. Fix it until it works.`

const TASK = `The trip file is in /work/trip.json. Write /work/make_document.py, which reads it and writes
/work/travel-document.html: one printable page with the flights, the hotel and its booking sites, the way to and from
the airport, a plan for each day with what to do if the weather is bad, the weather and where it came from, the budget,
and when the prices were found. Use only what's in the trip file, and keep every link.
Run the script, and check that the page has all of it.`

const docker = (...args: string[]) => execFileSync('docker', args, { stdio: 'pipe' }).toString()

function startContainer() {
  // No network: the code the model writes can only see what we put in the container.
  try {
    docker('rm', '-f', CONTAINER)
  } catch {}
  docker('run', '-d', '--name', CONTAINER, '--network', 'none', '--memory', '512m', '-w', '/work', 'python:3.13-slim', 'sleep', 'infinity')
  docker('exec', CONTAINER, 'mkdir', '-p', '/work')
}

// The trip file from lab 20 in Python says google_flights_url, the one from TypeScript googleFlightsUrl.
const pick = (item: any, ...keys: string[]) => item[keys.find((key) => key in item)!]

// What must be on the page, straight from the trip file. The model doesn't get to decide this.
function check(document: string, trip: any) {
  const text = document.replaceAll('&amp;', '&')
  const flights = [trip.flights.outbound, trip.flights.return]
  const missing: string[] = []
  // Flight numbers, like "Norwegian DY 1632" in the trip file. DY 1632 and DY1632 both count.
  for (const name of flights.flatMap((flight) => flight.flights as string[])) {
    const [airline, number] = name.split(' ').slice(-2)
    if (!new RegExp(`${airline}\\s?${number}`).test(text)) missing.push(`${airline} ${number}`)
  }
  const mustHave: string[] = flights.map((flight) => pick(flight, 'google_flights_url', 'googleFlightsUrl'))
  mustHave.push(trip.hotel.name, trip.hotel.website)
  // Each day, written the way people write dates, like 8 January or 8 Jan.
  for (const day of trip.days) {
    const date = new Date(`${day.date}T12:00:00Z`)
    mustHave.push(`${date.getUTCDate()} ${date.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })}`)
  }
  return [...missing, ...mustHave.filter((item) => !text.includes(item))]
}

startContainer()
try {
  const sandbox = new DockerSandbox({ container: CONTAINER, workingDir: '/work' })
  const tripText = await readFile(new URL('./trip.json', import.meta.url), 'utf8')
  await sandbox.writeText('/work/trip.json', tripText)

  // The sandbox brings its own tools: a shell and a file editor, both inside the container.
  const agent = new Agent({ systemPrompt: SYSTEM_PROMPT, sandbox, printer: false })
  agent.addHook(BeforeToolCallEvent, (event) => {
    const input = event.toolUse.input as { command?: string }
    console.log(`[tool] ${event.toolUse.name}(${JSON.stringify(input.command ?? input).slice(0, 160)})`)
  })
  agent.addHook(AfterToolCallEvent, (event) => {
    console.log(`[tool] ${event.toolUse.name} finished with ${event.result.status}, ${JSON.stringify(event.result.content).length} characters`)
  })

  const result = await agent.invoke(TASK)
  console.log(`\n${result}`)

  const document = await sandbox.readText('/work/travel-document.html')
  await writeFile('travel-document.html', document)
  await writeFile('make_document.py', await sandbox.readText('/work/make_document.py'))

  const missing = check(document, JSON.parse(tripText))
  console.log(`\nSaved travel-document.html (${document.length} characters) and make_document.py.`)
  console.log('Check against the trip file:', missing.length ? `missing ${missing.join(', ')}` : 'all there')
  const usage = result.metrics?.accumulatedUsage
  console.log(`Tokens: ${usage?.inputTokens} in, ${usage?.outputTokens} out, ${result.metrics?.cycleCount} cycles`)
} finally {
  docker('rm', '-f', CONTAINER)
}
