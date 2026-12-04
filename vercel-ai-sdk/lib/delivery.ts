import { z } from 'zod'

const SECOND_MS = 1000
const DAY_MS = 24 * 60 * 60 * SECOND_MS

/** WhatsApp allows free-form replies until 24 hours after the customer's last message; after that, only templates. */
export const SERVICE_WINDOW_MS = DAY_MS

// Watahub adds fields to webhook bodies over time: unknown fields are ignored, never rejected.
const message = z.object({
  id: z.string().min(1),
  timestamp: z.string().regex(/^\d+$/),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  caption: z.string().optional(),
  button: z.object({ text: z.string() }).optional(),
  interactive: z.object({
    button_reply: z.object({ title: z.string() }).optional(),
    list_reply: z.object({ title: z.string() }).optional(),
  }).optional(),
})

const delivery = z.object({
  event: z.string(),
  event_id: z.string().min(1),
  message: message.optional(),
  conversation: z.object({ id: z.string().nullable() }).optional(),
})

export type InboundMessage = {
  /** The delivery's `event_id`, the same value as `X-Idempotency-Key`: one per event and webhook. */
  eventId: string
  conversationId: string
  wamid: string
  /** When the customer sent it, in Unix milliseconds. */
  sentAt: number
  text: string
}

export type Delivery =
  | { kind: 'test' }
  | { kind: 'message', message: InboundMessage }
  | { kind: 'ignored', reason: string }

/** The words a customer's message carries, or a bracketed note for what the agent cannot read. */
function textOf(inbound: z.infer<typeof message>): string | null {
  if (inbound.type === 'reaction') return null
  const said = inbound.text?.body ?? inbound.button?.text ?? inbound.interactive?.button_reply?.title
    ?? inbound.interactive?.list_reply?.title
  if (said) return said
  return inbound.caption ? `[${inbound.type}] ${inbound.caption}` : `[${inbound.type}]`
}

/** Reads a verified delivery body. Only a customer's new message asks for a reply. */
export function readDelivery(body: unknown): Delivery {
  const parsed = delivery.safeParse(body)
  if (!parsed.success) return { kind: 'ignored', reason: 'unexpected body' }
  const { event, event_id: eventId, message: inbound, conversation } = parsed.data
  if (event === 'webhook.test') return { kind: 'test' }
  if (event !== 'whatsapp.message.received') return { kind: 'ignored', reason: event }
  if (!inbound || !conversation?.id) return { kind: 'ignored', reason: 'no message' }
  const text = textOf(inbound)
  if (text === null) return { kind: 'ignored', reason: inbound.type }
  const sentAt = Number(inbound.timestamp) * SECOND_MS
  return { kind: 'message', message: { eventId, conversationId: conversation.id, wamid: inbound.id, sentAt, text } }
}

export function inServiceWindow(lastInboundAt: number, now: number) {
  return now - lastInboundAt < SERVICE_WINDOW_MS
}
