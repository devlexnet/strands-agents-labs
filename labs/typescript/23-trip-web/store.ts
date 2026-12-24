// Where the web app keeps its trips: what the page shows, who may change a trip, and the daily limits.
//
// The agent's own session, conversation and state, lives in Strands' session storage. This store holds what the page
// needs to draw a trip quickly: the chat, a progress line while the agent works, the latest trip file and the cards.
//
// Two stores with the same methods: files on our machine for building the page, and DynamoDB on AWS.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConditionalCheckFailedException, DynamoDBClient } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'

type Item = Record<string, any>

// The agent is working on this trip already. One message at a time.
export class Busy extends Error {}

// A turn takes at most 5 minutes, the worker's timeout. A trip that says working for longer lost its worker.
const STUCK_AFTER = 6 * 60
const seconds = () => Math.floor(Date.now() / 1000)

export interface Store {
  create(tripId: string, item: Item): Promise<void>
  get(tripId: string): Promise<Item | undefined>
  update(tripId: string, values: Item): Promise<void>
  // idle -> working, or Busy. Without this, two tabs could load the same session, and the last to save wins.
  startWork(tripId: string): Promise<void>
  // Add one to a counter, unless it has reached the limit. True if it was added.
  count(key: string, limit: number, ttlDays?: number): Promise<boolean>
}

// One JSON file per trip in .trips/. Node runs one thing at a time, so reading and writing in one go,
// with no await in between, does what DynamoDB's conditions do on AWS.
export class LocalStore implements Store {
  constructor(private readonly folder: string) {
    mkdirSync(folder, { recursive: true })
  }

  private path(key: string) {
    return join(this.folder, `${key.replaceAll('/', '_').replaceAll('#', '_')}.json`)
  }

  private read(key: string): Item | undefined {
    const path = this.path(key)
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
  }

  private write(key: string, item: Item) {
    writeFileSync(this.path(key), JSON.stringify(item))
  }

  async create(tripId: string, item: Item) {
    this.write(tripId, item)
  }

  async get(tripId: string) {
    return this.read(tripId)
  }

  async update(tripId: string, values: Item) {
    this.write(tripId, { ...this.read(tripId), ...values })
  }

  async startWork(tripId: string) {
    const item = this.read(tripId)
    if (!item || (item.status === 'working' && seconds() - (item.workingSince ?? 0) < STUCK_AFTER)) throw new Busy()
    this.write(tripId, { ...item, status: 'working', workingSince: seconds() })
  }

  async count(key: string, limit: number) {
    const item = this.read(`count#${key}`) ?? { n: 0 }
    if (item.n >= limit) return false
    this.write(`count#${key}`, { n: item.n + 1 })
    return true
  }
}

// A DynamoDB table with the key tripId. Counters live in the same table, as count#<what>#<day>.
export class DynamoStore implements Store {
  private readonly db = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } })

  constructor(private readonly table: string) {}

  async create(tripId: string, item: Item) {
    await this.db.send(new PutCommand({ TableName: this.table, Item: { tripId, ...item } }))
  }

  async get(tripId: string) {
    const { Item } = await this.db.send(new GetCommand({ TableName: this.table, Key: { tripId } }))
    return Item
  }

  async update(tripId: string, values: Item) {
    const keys = Object.keys(values)
    await this.db.send(
      new UpdateCommand({
        TableName: this.table,
        Key: { tripId },
        UpdateExpression: 'SET ' + keys.map((_, i) => `#k${i} = :v${i}`).join(', '),
        ExpressionAttributeNames: Object.fromEntries(keys.map((key, i) => [`#k${i}`, key])),
        // DynamoDB has no undefined, so a value we clear is stored as null.
        ExpressionAttributeValues: Object.fromEntries(keys.map((key, i) => [`:v${i}`, values[key] ?? null])),
      }),
    )
  }

  async startWork(tripId: string) {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { tripId },
          UpdateExpression: 'SET #s = :working, workingSince = :now',
          ConditionExpression: 'attribute_exists(tripId) AND (#s <> :working OR workingSince < :stuck)',
          ExpressionAttributeNames: { '#s': 'status' },
          ExpressionAttributeValues: { ':working': 'working', ':now': seconds(), ':stuck': seconds() - STUCK_AFTER },
        }),
      )
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) throw new Busy()
      throw error
    }
  }

  async count(key: string, limit: number, ttlDays = 2) {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.table,
          Key: { tripId: `count#${key}` },
          UpdateExpression: 'ADD n :one SET expiresAt = :expires',
          ConditionExpression: 'attribute_not_exists(n) OR n < :limit',
          ExpressionAttributeValues: { ':one': 1, ':limit': limit, ':expires': seconds() + ttlDays * 86_400 },
        }),
      )
      return true
    } catch (error) {
      if (error instanceof ConditionalCheckFailedException) return false
      throw error
    }
  }
}

export function openStore(folder: string): Store {
  const table = process.env.TRIPS_TABLE
  return table ? new DynamoStore(table) : new LocalStore(folder)
}
