import { Agent, tool } from '@strands-agents/sdk'
import { z } from 'zod'

const DEFAULT_PROMPT = 'What is the weather in Lisbon right now?'

async function fetchJson(url: string, params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]))
  const response = await fetch(`${url}?${query}`)
  return response.json()
}

const getWeather = tool({
  name: 'get_weather',
  description: 'Get the current weather for a city.',
  inputSchema: z.object({
    city: z.string().describe('The name of the city, e.g. Lisbon.'),
  }),
  callback: async ({ city }) => {
    // Open-Meteo is free and needs no API key. First look up the city's coordinates...
    const { results } = await fetchJson('https://geocoding-api.open-meteo.com/v1/search', {
      name: city,
      count: 1,
    })
    if (!results?.length) return `Could not find a city named ${city}.`
    const place = results[0]

    // ...then fetch the current weather for those coordinates.
    const weather = await fetchJson('https://api.open-meteo.com/v1/forecast', {
      latitude: place.latitude,
      longitude: place.longitude,
      current: 'temperature_2m,precipitation,weather_code,wind_speed_10m',
      timezone: 'auto',
    })
    return JSON.stringify({ city: place.name, country: place.country, ...weather })
  },
})

const prompt = process.argv.slice(2).join(' ') || DEFAULT_PROMPT

// The agent decides on its own when to call the tool.
const agent = new Agent({ tools: [getWeather] })

await agent.invoke(prompt)
