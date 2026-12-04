import { Agent } from 'agents'
import { draftReply, type Turn } from './agent'
import { readConfig, type Config } from './config'
import { inServiceWindow, type InboundMessage } from './delivery'
import { textBindings } from './env'
import { languageModel } from './model'
import { reply } from './watahub'

const SECOND_MS = 1000
const DAY_MS = 24 * 60 * 60 * SECOND_MS
/** A short wait lets a customer who writes in several messages get one reply. */
const DEBOUNCE_SECONDS = 2
const MAX_ATTEMPTS = 5
const RETRY_BASE_SECONDS = 10
/** How much of the conversation the agent remembers and the model sees. */
const MEMORY_MESSAGES = 40
/** Watahub retries a delivery for about an hour; a week also covers a delivery an administrator retries. */
const DELIVERY_MEMORY_MS = 7 * DAY_MS

type Row = { position: number, role: 'user' | 'assistant', content: string, event_id: string | null, sent_at: number }
type Attempt = { attempt: number }

/**
 * One WhatsApp conversation, named by its Watahub conversation ID (`<phoneNumberId>:<customer>`). It remembers the
 * conversation, takes each delivery once, and replies with retries that survive restarts.
 */
export class Conversation extends Agent<Env> {
  private replying = false

  onStart() {
    this.sql`CREATE TABLE IF NOT EXISTS deliveries (event_id TEXT PRIMARY KEY, received_at INTEGER NOT NULL)`
    // A reply sits at its message's position + 0.5, so a message that arrived while the model wrote comes after it.
    this.sql`CREATE TABLE IF NOT EXISTS messages (position REAL PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL,
      event_id TEXT, wamid TEXT UNIQUE, sent_at INTEGER NOT NULL)`
    // The text being sent for a message: a retry sends the same words with the same idempotency key.
    this.sql`CREATE TABLE IF NOT EXISTS drafts (event_id TEXT PRIMARY KEY, content TEXT NOT NULL)`
  }

  /** Remembers the customer's message once per delivery (`event_id`) and message (`wamid`); schedules the reply. */
  async receive(message: InboundMessage): Promise<'stored' | 'duplicate'> {
    const now = Date.now()
    this.sql`DELETE FROM deliveries WHERE received_at < ${now - DELIVERY_MEMORY_MS}`
    if (this.sql`SELECT 1 FROM deliveries WHERE event_id = ${message.eventId}`.length > 0) return 'duplicate'
    this.sql`INSERT INTO deliveries (event_id, received_at) VALUES (${message.eventId}, ${now})`
    if (this.sql`SELECT 1 FROM messages WHERE wamid = ${message.wamid}`.length > 0) return 'duplicate'
    const [{ next }] = this.sql<{ next: number }>`
      SELECT COALESCE(CAST(MAX(position) AS INTEGER), 0) + 1 AS next FROM messages`
    this.sql`INSERT INTO messages (position, role, content, event_id, wamid, sent_at)
      VALUES (${next}, 'user', ${message.text}, ${message.eventId}, ${message.wamid}, ${message.sentAt})`
    this.sql`DELETE FROM messages WHERE position NOT IN
      (SELECT position FROM messages ORDER BY position DESC LIMIT ${MEMORY_MESSAGES})`
    await this.schedule(DEBOUNCE_SECONDS, 'respond', { attempt: 1 }, { idempotent: true })
    return 'stored'
  }

  /** Scheduled: answers the customer's latest message. A failed attempt is scheduled again with a longer wait. */
  async respond({ attempt }: Attempt) {
    if (this.replying) return
    this.replying = true
    try {
      await this.replyToLatest(attempt)
    } catch (error) {
      await this.retryLater(attempt, error instanceof Error ? error.message : 'unknown error', 0)
    } finally {
      this.replying = false
    }
  }

  private async replyToLatest(attempt: number) {
    const config = readConfig(textBindings(this.env))
    if (!config.ok) return console.error(`Agent not configured. Missing or invalid: ${config.invalid.join(', ')}`)
    const rows = this.sql<Row>`SELECT position, role, content, event_id, sent_at FROM messages ORDER BY position`
    const latest = rows.at(-1)
    if (!latest || latest.role !== 'user' || !latest.event_id) return
    const key = latest.event_id
    if (!inServiceWindow(latest.sent_at, Date.now())) return this.finish(key, 'window_closed')
    const text = this.draft(key) ?? await this.writeDraft(config.config, rows, key)
    if (!text) return this.finish(key, 'empty')
    // The model can take a while: the window is checked again right before sending.
    if (!inServiceWindow(latest.sent_at, Date.now())) return this.finish(key, 'window_closed')
    const watahub = { baseUrl: config.config.watahubUrl, apiKey: config.config.apiKey, fetch: (url: URL | RequestInfo,
      init?: RequestInit) => fetch(url, init) }
    const outcome = await reply(watahub, this.name, text, key)
    if (outcome.status === 'retry') return this.retryLater(attempt, 'send failed', outcome.afterMs / SECOND_MS)
    if (outcome.status === 'failed') return this.finish(key, `failed:${outcome.code}`)
    this.sql`INSERT INTO messages (position, role, content, sent_at)
      VALUES (${latest.position + 0.5}, 'assistant', ${text}, ${Date.now()})`
    this.finish(key, 'sent')
    const newer = this.sql`SELECT 1 FROM messages WHERE position > ${latest.position + 0.5}`
    if (newer.length > 0) await this.schedule(DEBOUNCE_SECONDS, 'respond', { attempt: 1 }, { idempotent: true })
  }

  private draft(key: string) {
    return this.sql<{ content: string }>`SELECT content FROM drafts WHERE event_id = ${key}`[0]?.content
  }

  private async writeDraft(config: Config, rows: Row[], key: string) {
    const turns: Turn[] = rows.map((row) => ({ role: row.role, content: row.content }))
    const text = await draftReply(languageModel(config.modelId), config.business, turns)
    if (text) this.sql`INSERT INTO drafts (event_id, content) VALUES (${key}, ${text})`
    return text
  }

  // Logs carry event IDs and outcomes, never what the customer or the agent wrote.
  private finish(key: string, outcome: string) {
    this.sql`DELETE FROM drafts WHERE event_id = ${key}`
    console.info(`event ${key}: ${outcome}`)
  }

  private async retryLater(attempt: number, reason: string, afterSeconds: number) {
    if (attempt >= MAX_ATTEMPTS) {
      console.error(`reply failed after ${attempt} attempts: ${reason}`)
      return
    }
    const wait = Math.max(afterSeconds, RETRY_BASE_SECONDS * 2 ** (attempt - 1))
    console.warn(`reply attempt ${attempt} failed (${reason}); retrying in ${wait}s`)
    await this.schedule(wait, 'respond', { attempt: attempt + 1 })
  }
}
