// The trip agent's free tools from labs 15 and 16: the date, the travel guide and public transport. No keys.
import { tool } from '@strands-agents/sdk'
import { z } from 'zod'

// Free services ask us to say who we are, with a way to reach us.
const HEADERS = { 'User-Agent': 'strands-agents-labs/1.0 (https://github.com/devlexnet/strands-agents-labs)' }

export function today() {
  return new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
}

export async function fetchJson(url: string, params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  const response = await fetch(`${url}?${query}`, { headers: HEADERS })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.json()
}

function listings(wikitext: string) {
  const places: string[] = []
  for (const [, body] of wikitext.matchAll(/\{\{(?:see|do|eat|drink|sleep|listing)\s*\|(.*?)\}\}\s*$/gims)) {
    const fields = Object.fromEntries([...body!.matchAll(/(\w+)\s*=\s*([^|]*)/g)].map(([, k, v]) => [k, v!.trim()]))
    if (!fields.name) continue
    const about = (fields.content ?? '').replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1')
    places.push(`- ${fields.name} (${fields.price || 'price not listed'}): ${about.slice(0, 240)}`)
  }
  return places
}

export const wikivoyage = tool({
  name: 'wikivoyage',
  description: 'Read one section of a Wikivoyage travel guide article.',
  inputSchema: z.object({
    article: z.string().describe('The article, a city like Vienna, or a district of a big city like Vienna/Innere Stadt.'),
    section: z.string().describe('The section to read, e.g. Districts, See, Do, Eat, Get in.'),
  }),
  callback: async ({ article, section }) => {
    const api = 'https://en.wikivoyage.org/w/api.php'
    const found = await fetchJson(api, { action: 'parse', page: article, prop: 'sections', redirects: 1, format: 'json' })
    if (found.error) return `Wikivoyage has no article named ${article}.`
    const sections: { index: string; line: string; toclevel: number }[] = found.parse.sections
    const match = sections.find((s) => s.line.toLowerCase() === section.toLowerCase())
    if (!match) {
      const top = sections.filter((s) => s.toclevel === 1).map((s) => s.line)
      return `No section ${section}. The article has: ${top.join(', ')}.`
    }
    const page = await fetchJson(api, {
      action: 'parse',
      page: found.parse.title,
      section: match.index,
      prop: 'wikitext',
      format: 'json',
    })
    const text: string = page.parse.wikitext['*']
    const places = listings(text)
    // Long sections are cut, so one guide doesn't fill the context.
    // No places listed here means a big city, which lists them in its district articles instead.
    const body = places.length ? places.slice(0, 25).join('\n') : text.replace(/\{\{[^}]*\}\}|'''?/g, '').slice(0, 3000)
    return `Wikivoyage, ${article}, ${section} (CC BY-SA):\n${body}`
  },
})

async function findPlace(name: string) {
  const found = await fetchJson('https://api.transitous.org/api/v1/geocode', { text: name })
  return found?.[0] as { name: string; lat: number; lon: number; tz?: string } | undefined
}

export const transitRoute = tool({
  name: 'transit_route',
  description: 'Find public transport routes between two places, with lines, changes and times.',
  inputSchema: z.object({
    fromPlace: z.string().describe('Where to start, e.g. Vienna International Airport.'),
    toPlace: z.string().describe('Where to go, e.g. Stephansplatz, Vienna.'),
    departAt: z.string().describe('Local date and time to leave, as YYYY-MM-DDTHH:MM.'),
  }),
  callback: async ({ fromPlace, toPlace, departAt }) => {
    const [start, end] = await Promise.all([findPlace(fromPlace), findPlace(toPlace)])
    if (!start || !end) return `Could not find ${start ? toPlace : fromPlace}.`
    const zone = start.tz ?? 'UTC'
    // The time the user gives is local to the start. Work out that zone's offset on that day.
    // sv-SE writes dates as YYYY-MM-DD HH:MM:SS, so the clock time in the zone can be read back as if it were UTC.
    const asUtc = new Date(`${departAt}:00Z`)
    const shown = new Date(asUtc.toLocaleString('sv-SE', { timeZone: zone }).replace(' ', 'T') + 'Z')
    const leave = new Date(asUtc.getTime() - (shown.getTime() - asUtc.getTime()))
    const plan = await fetchJson('https://api.transitous.org/api/v5/plan', {
      fromPlace: `${start.lat},${start.lon}`,
      toPlace: `${end.lat},${end.lon}`,
      time: leave.toISOString(),
    })
    const local = (t: string) => new Date(t).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit' })
    const routes = (plan.itineraries ?? []).slice(0, 3).map((route: any) => ({
      leave: local(route.startTime),
      arrive: local(route.endTime),
      minutes: Math.round(route.duration / 60),
      legs: route.legs.map((leg: any) =>
        `${leg.mode.toLowerCase()} ${leg.routeShortName ?? ''} ${leg.from.name} → ${leg.to.name}`.replace('  ', ' '),
      ),
    }))
    return JSON.stringify({ from: start.name, to: end.name, routes })
  },
})
