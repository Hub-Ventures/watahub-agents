import type { LanguageModel } from 'ai'
import type { Config, ConfigResult } from './config'
import { inServiceWindow, readDelivery, type InboundMessage } from './delivery'
import { languageModel } from './model'
import { respond, type Responder } from './respond'
import { verifySignature } from './signature'

const MAX_BODY_BYTES = 1_000_000

export type WebhookDeps = {
  config: ConfigResult
  /** Runs work after the response is sent (Next's `after`): Watahub waits only a few seconds for the answer. */
  schedule: (task: () => Promise<void>) => void
  model?: LanguageModel
  fetch?: typeof fetch
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

function answer(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status })
}

function responder(config: Config, deps: WebhookDeps, now: () => number): Responder {
  const send = deps.fetch ?? ((url, init) => fetch(url, init))
  return {
    watahub: { baseUrl: config.watahubUrl, apiKey: config.apiKey, fetch: send },
    model: deps.model ?? languageModel(config.modelId),
    business: config.business,
    now,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
  }
}

// Logs carry event IDs and outcomes, never what the customer or the agent wrote.
function replyLater(config: Config, deps: WebhookDeps, now: () => number, message: InboundMessage) {
  deps.schedule(async () => {
    try {
      console.info(`event ${message.eventId}: ${await respond(responder(config, deps, now), message)}`)
    } catch (error) {
      console.error(`event ${message.eventId}: no reply`, error instanceof Error ? error.message : error)
    }
  })
}

function parse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Handles one Watahub delivery: verifies it, answers 200 at once, and replies to the customer afterwards. Any other
 * status makes Watahub retry the delivery later.
 */
export async function handleWebhook(request: Request, deps: WebhookDeps): Promise<Response> {
  if (!deps.config.ok) {
    console.error(`Agent not configured. Missing or invalid: ${deps.config.invalid.join(', ')}`)
    return answer(503, { error: 'Agent not configured' })
  }
  const { config } = deps.config
  const now = deps.now ?? Date.now
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return answer(413, { error: 'Too large' })
  const raw = await request.text()
  if (!(await verifySignature(raw, request.headers, config.webhookSecret, now()))) {
    return answer(401, { error: 'Invalid signature' })
  }
  const delivery = readDelivery(parse(raw))
  if (delivery.kind !== 'message') return answer(200, { ok: true })
  if (!inServiceWindow(delivery.message.sentAt, now())) {
    console.info(`event ${delivery.message.eventId}: window_closed`)
    return answer(200, { ok: true })
  }
  replyLater(config, deps, now, delivery.message)
  return answer(200, { ok: true })
}
