// Runs the web app on our machine: the page from web/, the api under /api, and the worker in the same process.
//
//   SERPAPI_REPLAY=.serpapi npm start
//
// With SERPAPI_REPLAY, searches come from saved answers and cost nothing. Without it, set SERPAPI_API_KEY.
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'

process.env.TRIPS_PER_VISITOR_PER_DAY ??= '100' // on our machine, every trip comes from the same address
if (process.env.SERPAPI_REPLAY) process.env.SEARCHES_PER_DAY ??= '1000' // saved answers cost nothing

const { handle } = await import('./api.js')
const { run } = await import('./planner.js')
const { LocalStore } = await import('./store.js')

const HERE = dirname(fileURLToPath(import.meta.url))
const WEB = join(HERE, 'web')
const PORT = Number(process.env.PORT ?? 8023)
const store = new LocalStore(join(HERE, '.trips'))
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}

// On AWS this invokes the worker function. Here, the turn runs in the background of this process.
async function send(tripId: string, event: unknown) {
  run(store, tripId, event).catch((error) => console.error(`The turn on ${tripId} failed:`, error))
}

createServer(async (request, response) => {
  const url = request.url ?? '/'
  if (url.startsWith('/api/')) {
    let raw = ''
    for await (const chunk of request) raw += chunk
    let body: unknown = {}
    try {
      body = raw ? JSON.parse(raw) : {}
    } catch {}
    const [status, payload] = await handle(store, send, request.method!, url.slice(4), body ?? {}, request.socket.remoteAddress ?? '')
    response.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(payload))
    return
  }
  // A trip's link opens the same page. Anything else is a file in web/, and nothing outside it.
  const wanted = url === '/' || url.startsWith('/trip/') ? '/index.html' : url.split('?')[0]!
  const file = normalize(join(WEB, wanted))
  if (!file.startsWith(WEB) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end('Not found')
    return
  }
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(response)
}).listen(PORT, '127.0.0.1', () => console.log(`http://localhost:${PORT}`))
