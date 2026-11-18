import { Agent, tool } from '@strands-agents/sdk'
import { z } from 'zod'

const DEFAULT_PROMPT = 'Should I pack an umbrella for my trip to Lisbon this weekend?'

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

const prompt = process.argv.slice(2).join(' ') || DEFAULT_PROMPT

// Two tools: the agent picks the right one from its name, description and parameters.
const agent = new Agent({ tools: [getWeather, getForecast] })

await agent.invoke(prompt)
