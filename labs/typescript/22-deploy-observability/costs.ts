// What a model call costs, with prices from the public AWS price list. No key, no account.
import { existsSync, statSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'

const PRICE_LIST = (region: string) =>
  `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonBedrockFoundationModels/current/${region}/index.json`
// On Lambda only /tmp can be written to, so the worker points PRICES_CACHE there.
const CACHE = process.env.PRICES_CACHE ?? new URL('./prices.json', import.meta.url)

export type Usage = { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheWriteInputTokens: number }
type PerMillion = Partial<Record<keyof Usage, number>>
export type Prices = { region: string; version: string; models: Record<string, Record<'global' | 'regional', PerMillion>> }

// The price list names the token kinds like this. Usage from Strands names them like the right side.
const KINDS: Record<string, keyof Usage> = {
  'Input tokens': 'inputTokens',
  'Output tokens': 'outputTokens',
  'Prompt cache read input tokens': 'cacheReadInputTokens',
  'Prompt cache write input tokens': 'cacheWriteInputTokens',
}

/** global.anthropic.claude-sonnet-4-6 -> Claude Sonnet 4.6 */
export function modelName(modelId: string): string {
  const found = modelId.match(/claude-([a-z]+)-(\d+)-(\d)/)
  if (!found) throw new Error(`Don't know the price list name for ${modelId}`)
  const [, family = '', major, minor] = found
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}.${minor}`
}

/** Dollars per million tokens, by model, endpoint (global or regional) and token kind. Cached in prices.json. */
export async function loadPrices(region = process.env.AWS_REGION ?? 'eu-north-1'): Promise<Prices> {
  // Prices change, so the cache is good for a week.
  if (existsSync(CACHE) && Date.now() - statSync(CACHE).mtimeMs < 7 * 86_400_000) {
    const cached = JSON.parse(await readFile(CACHE, 'utf8')) as Prices
    if (cached.region === region) return cached
  }
  const offer = (await (await fetch(PRICE_LIST(region))).json()) as any
  const prices: Prices = { region, version: offer.publicationDate, models: {} }
  for (const [sku, product] of Object.entries<any>(offer.products)) {
    const attributes = product.attributes
    const usageType: string = attributes.usagetype ?? ''
    const kind = KINDS[attributes.inferenceType ?? '']
    // Only pay-as-you-go: no batch, no provisioned throughput, and the 5 minute cache.
    if (attributes.feature !== 'On-demand Inference' || !kind || usageType.includes('Batch') || usageType.includes('1h')) continue
    const endpoint = usageType.includes('_Global') ? 'global' : 'regional'
    const model = prices.models[attributes.model] ?? { global: {}, regional: {} }
    prices.models[attributes.model] = model
    for (const term of Object.values<any>(offer.terms.OnDemand[sku])) {
      for (const dimension of Object.values<any>(term.priceDimensions)) {
        model[endpoint][kind] = Number(dimension.pricePerUnit.USD)
      }
    }
  }
  await writeFile(CACHE, JSON.stringify(prices, null, 2))
  return prices
}

/** Dollars for one model call. */
export function cost(modelId: string, usage: Usage, prices: Prices): number {
  const perMillion = prices.models[modelName(modelId)]![modelId.startsWith('global.') ? 'global' : 'regional']
  return Object.entries(usage).reduce((sum, [kind, tokens]) => sum + tokens * (perMillion[kind as keyof Usage] ?? 0), 0) / 1_000_000
}
