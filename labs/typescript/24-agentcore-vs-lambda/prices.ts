// Unit prices for Lambda and AgentCore Runtime, from the public AWS price list. No key, no account.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PRICE_LIST = 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/{service}/current/{region}/index.json'
const CACHE = join(dirname(fileURLToPath(import.meta.url)), 'prices.json')

// The usage types we need, by the end of their name. The start is the region, like EUN1- for Stockholm.
const WANTED: Record<string, Record<string, string>> = {
  AWSLambda: {
    'Lambda-GB-Second-ARM': 'lambdaGbSecond',
    'Request-ARM': 'lambdaRequest',
  },
  // AgentCore lists two generations. Platform version V2 is the default for new runtimes, and the stack sets it.
  AmazonBedrockAgentCore: {
    'Runtime:Consumption-based:vCPU-v2': 'agentcoreVcpuHour',
    'Runtime:Consumption-based:Memory-v2': 'agentcoreGbHour',
  },
}

export type Prices = {
  region: string
  versions: Record<string, string>
  lambdaGbSecond: number
  lambdaRequest: number
  agentcoreVcpuHour: number
  agentcoreGbHour: number
}

// Dollars per unit: GB-second and request for Lambda on arm64, vCPU-hour and GB-hour for AgentCore.
export async function loadPrices(region = process.env.AWS_REGION ?? 'eu-north-1'): Promise<Prices> {
  if (existsSync(CACHE) && Date.now() - statSync(CACHE).mtimeMs < 7 * 86_400_000) {
    const cached = JSON.parse(readFileSync(CACHE, 'utf8'))
    if (cached.region === region) return cached
  }
  const prices: any = { region, versions: {} }
  for (const [service, wanted] of Object.entries(WANTED)) {
    const offer: any = await (await fetch(PRICE_LIST.replace('{service}', service).replace('{region}', region))).json()
    prices.versions[service] = offer.publicationDate
    for (const [sku, product] of Object.entries<any>(offer.products)) {
      const usageType: string = product.attributes.usagetype ?? ''
      const name = wanted[usageType.split('-').slice(1).join('-')]
      if (!name) continue
      for (const term of Object.values<any>(offer.terms.OnDemand[sku])) {
        for (const dimension of Object.values<any>(term.priceDimensions)) {
          // Lambda's GB-seconds get cheaper past billions of seconds a month. A lab is in the first tier.
          if ((dimension.beginRange ?? '0') === '0') prices[name] = Number(dimension.pricePerUnit.USD)
        }
      }
    }
  }
  const missing = Object.values(WANTED).flatMap(Object.values).filter((name) => !(name in prices))
  if (missing.length) throw new Error(`The price list for ${region} has no ${missing.join(', ')}`)
  writeFileSync(CACHE, JSON.stringify(prices, null, 2))
  return prices
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await loadPrices(), null, 2))
