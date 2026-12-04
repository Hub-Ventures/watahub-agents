// A stand-in for the part of Watahub this agent talks to, for local runs and tests. It follows the public contract
// (https://cloud.watahub.dev/openapi.json and the README's "Receiving deliveries"): signed developer-webhook deliveries
// in; a conversation's thread and replies with Idempotency-Key out. It is not Watahub: one business number, one
// customer, no Meta, nothing persisted. Web APIs only, so it runs in Node and in the Workers runtime.

const PHONE_NUMBER_ID = '111'
const DEFAULT_CUSTOMER = '15559876543'
const SECOND_MS = 1000
const THREAD_PAGE_DEFAULT = 50

const encoder = new TextEncoder()

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' },
    false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text)))
  return Array.from(signature, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function error(status, message, code, extra = {}) {
  return Response.json({ error: message, code, retryable: status === 429 || status >= 500, ...extra }, { status })
}

/** `customer` is the customer's phone; the conversation ID is `111:<customer>`. */
export function createMockWatahub({ secret, customer = DEFAULT_CUSTOMER, now = () => Date.now() }) {
  const conversationId = `${PHONE_NUMBER_ID}:${customer}`
  const thread = []
  const replies = new Map()
  const injected = []
  let sequence = 0

  function record(direction, body, wamid, createdAt = now()) {
    sequence += 1
    const message = { id: `msg_${sequence}`, conversationId, wamid, direction, phoneNumberId: PHONE_NUMBER_ID,
      contactWaId: customer, type: 'text', body, createdAt }
    thread.push(message)
    return message
  }

  function readThread(url) {
    const limit = Number(url.searchParams.get('limit') ?? THREAD_PAGE_DEFAULT)
    return Response.json({ items: thread.slice(-limit), previousCursor: null })
  }

  async function reply(request) {
    const key = request.headers.get('idempotency-key')
    const raw = await request.text()
    let input
    try {
      input = JSON.parse(raw)
    } catch {
      return error(400, 'Invalid JSON', 'invalid_request')
    }
    const valid = input && typeof input.text === 'string' && input.text.length > 0 && input.text.length <= 4096
    if (!valid || Object.keys(input).length !== 1) {
      return error(400, 'Invalid fields', 'invalid_request', { fields: ['text'] })
    }
    const stored = key ? replies.get(key) : undefined
    if (stored && stored.raw !== raw) return error(422, 'Idempotency key reused', 'idempotency_key_reused')
    if (stored) return Response.json(stored.result, { headers: { 'Idempotent-Replayed': 'true' } })
    if (injected.length > 0) return injected.shift()
    const message = record('outbound', input.text, `wamid.MOCK.OUT.${sequence + 1}`)
    const result = { success: true, messageId: message.wamid, recipient: customer, phoneNumberId: PHONE_NUMBER_ID }
    if (key) replies.set(key, { raw, result })
    return Response.json(result)
  }

  /** Answers a `/v1` request the way Watahub would, for the routes the agent uses. */
  async function handle(request) {
    if (!/^Bearer \S+$/.test(request.headers.get('authorization') ?? '')) {
      return error(401, 'Unauthorized', 'unauthorized')
    }
    const url = new URL(request.url)
    const match = url.pathname.match(/^\/v1\/conversations\/([^/]+)\/messages$/)
    if (!match || decodeURIComponent(match[1]) !== conversationId) return error(404, 'Not found', 'not_found')
    if (request.method === 'GET') return readThread(url)
    if (request.method === 'POST') return reply(request)
    return error(405, 'Method not allowed', 'method_not_allowed')
  }

  async function signed(body, eventId, event) {
    const timestamp = String(Math.floor(now() / SECOND_MS))
    const headers = {
      'content-type': 'application/json',
      'X-Webhook-Event': event,
      'X-Webhook-Signature': await hmacHex(secret, body),
      'X-Webhook-Timestamp': timestamp,
      'X-Webhook-Signature-V2': await hmacHex(secret, `${timestamp}.${body}`),
      'X-Idempotency-Key': eventId,
    }
    return { headers, body }
  }

  /**
   * Records an inbound text in the thread and returns its signed `whatsapp.message.received` delivery: the headers
   * and body a developer webhook receives. `ageSeconds` backdates the customer's message.
   */
  async function delivery(text, { ageSeconds = 0, eventId = crypto.randomUUID() } = {}) {
    const sentAt = now() - ageSeconds * SECOND_MS
    const wamid = `wamid.MOCK.IN.${sequence + 1}`
    record('inbound', text, wamid, sentAt)
    const body = JSON.stringify({
      phone_number_id: PHONE_NUMBER_ID,
      message: {
        id: wamid, timestamp: String(Math.floor(sentAt / SECOND_MS)), type: 'text', from: customer,
        text: { body: text }, direction: 'inbound', status: 'received',
      },
      conversation: {
        id: conversationId, phone_number: customer, contact_name: 'Ana', phone_number_id: PHONE_NUMBER_ID,
      },
      event: 'whatsapp.message.received',
      event_id: eventId,
    })
    return signed(body, eventId, 'whatsapp.message.received')
  }

  /** The `webhook.test` delivery that `POST /v1/phones/{id}/webhooks/{webhookId}/test` queues. */
  async function testDelivery() {
    const eventId = crypto.randomUUID()
    const body = JSON.stringify({ event: 'webhook.test', event_id: eventId, test: true, webhook_id: 'wh_mock',
      phone_number_id: PHONE_NUMBER_ID })
    return signed(body, eventId, 'webhook.test')
  }

  /** Makes the next new reply answer `response` instead of sending: a failure to recover from. */
  function failNextReply(response) {
    injected.push(response)
  }

  return { conversationId, handle, delivery, testDelivery, failNextReply, thread }
}
