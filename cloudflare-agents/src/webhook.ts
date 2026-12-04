import { getAgentByName } from 'agents'
import { readConfig } from './config'
import { inServiceWindow, readDelivery } from './delivery'
import { textBindings } from './env'
import { verifySignature } from './signature'

const MAX_BODY_BYTES = 1_000_000

function answer(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status })
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Handles one Watahub delivery: verifies it and hands the customer's message to its conversation's Durable Object,
 * which answers it after this 200. Any other status makes Watahub retry the delivery later.
 */
export async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const config = readConfig(textBindings(env))
  if (!config.ok) {
    console.error(`Agent not configured. Missing or invalid: ${config.invalid.join(', ')}`)
    return answer(503, { error: 'Agent not configured' })
  }
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return answer(413, { error: 'Too large' })
  const raw = await request.text()
  if (!(await verifySignature(raw, request.headers, config.config.webhookSecret, Date.now()))) {
    return answer(401, { error: 'Invalid signature' })
  }
  const delivery = readDelivery(parse(raw))
  if (delivery.kind !== 'message') return answer(200, { ok: true })
  const { message } = delivery
  if (!inServiceWindow(message.sentAt, Date.now())) {
    console.info(`event ${message.eventId}: window_closed`)
    return answer(200, { ok: true })
  }
  const conversation = await getAgentByName(env.CONVERSATIONS, message.conversationId)
  console.info(`event ${message.eventId}: ${await conversation.receive(message)}`)
  return answer(200, { ok: true })
}
