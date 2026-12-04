import type { LanguageModel } from 'ai'
import { draftReply, type Business, type Turn } from './agent'
import { inServiceWindow, type InboundMessage } from './delivery'
import { readThread, reply, type ThreadMessage, type Watahub } from './watahub'

/** How much of the conversation the model sees. Watahub keeps the whole thread. */
const THREAD_LIMIT = 30
const SEND_ATTEMPTS = 3
const MAX_WAIT_MS = 10_000

export type Responder = {
  watahub: Watahub
  model: LanguageModel
  business: Business
  now: () => number
  sleep: (ms: number) => Promise<void>
}

export type Outcome = 'sent' | 'answered' | 'superseded' | 'empty' | 'window_closed' | `failed:${string}`

/**
 * Why this delivery needs no reply. A message already followed by an outbound one was answered: by this agent on an
 * earlier delivery of the same event, or by a person from the Inbox or the WhatsApp Business app. A later customer
 * message has its own delivery, and the reply to it answers both.
 */
function skipReason(thread: ThreadMessage[], message: InboundMessage): Outcome | null {
  const index = thread.findIndex((item) => item.wamid === message.wamid)
  const later = index >= 0 ? thread.slice(index + 1) : thread.filter((item) => item.createdAt > message.sentAt)
  if (later.some((item) => item.direction === 'outbound')) return 'answered'
  if (later.some((item) => item.direction === 'inbound' && item.type !== 'reaction')) return 'superseded'
  return null
}

function contentOf(item: ThreadMessage) {
  if (item.body) return item.body
  return item.caption ? `[${item.type}] ${item.caption}` : `[${item.type}]`
}

/** The thread as model turns. The delivery's own text wins: it also carries button and list titles. */
function turnsFrom(thread: ThreadMessage[], message: InboundMessage): Turn[] {
  const turns: Turn[] = thread.filter((item) => item.type !== 'reaction').map((item) => ({
    role: item.direction === 'inbound' ? 'user' : 'assistant',
    content: item.wamid === message.wamid ? message.text : contentOf(item),
  }))
  if (!thread.some((item) => item.wamid === message.wamid)) turns.push({ role: 'user', content: message.text })
  return turns
}

async function send(responder: Responder, message: InboundMessage, text: string): Promise<Outcome> {
  for (let attempt = 1; ; attempt += 1) {
    // The delivery's idempotency key makes every attempt, and every redelivery of this event, send at most once.
    const outcome = await reply(responder.watahub, message.conversationId, text, message.eventId)
    if (outcome.status === 'sent') return 'sent'
    if (outcome.status === 'failed') return `failed:${outcome.code}`
    if (attempt === SEND_ATTEMPTS) return 'failed:retries_exhausted'
    await responder.sleep(Math.min(outcome.afterMs, MAX_WAIT_MS))
  }
}

/** Answers the customer's message, unless it needs no answer or the 24-hour window has closed. */
export async function respond(responder: Responder, message: InboundMessage): Promise<Outcome> {
  const thread = await readThread(responder.watahub, message.conversationId, THREAD_LIMIT)
  const skip = skipReason(thread, message)
  if (skip) return skip
  const text = await draftReply(responder.model, responder.business, turnsFrom(thread, message))
  if (!text) return 'empty'
  // The model can take a while: the window is checked again right before sending.
  if (!inServiceWindow(message.sentAt, responder.now())) return 'window_closed'
  return send(responder, message, text)
}
