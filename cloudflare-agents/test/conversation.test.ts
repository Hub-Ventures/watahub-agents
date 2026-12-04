import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conversation } from '../src/conversation'
import { createMockWatahub } from '../scripts/mock-watahub.mjs'

const SECRET = 'test-secret-with-at-least-32-characters'
const HOUR_S = 60 * 60

type Mock = ReturnType<typeof createMockWatahub>
type Signed = { headers: Record<string, string>, body: string }
type ModelRequest = { system?: unknown, messages: Array<{ role: string, content: unknown }> }

let customers = 0
let mock: Mock
let modelRequests: ModelRequest[]
let modelTexts: string[]
let sentKeys: string[]

function anthropicReply(text: string) {
  return Response.json({
    type: 'message', id: `msg_${modelRequests.length}`, model: 'claude-sonnet-5-5', role: 'assistant',
    content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  })
}

// The Worker and its Durable Objects run in the test's isolate, so this stands in for every outbound call.
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.host === 'api.anthropic.com') {
    modelRequests.push(await request.json())
    return anthropicReply(modelTexts[Math.min(modelRequests.length - 1, modelTexts.length - 1)])
  }
  if (url.host === 'watahub.test') {
    if (request.method === 'POST') sentKeys.push(request.headers.get('idempotency-key') ?? '')
    return mock.handle(request)
  }
  throw new Error(`Unexpected request to ${url.host}`)
}

function post(signed: Signed) {
  const init = { method: 'POST', headers: signed.headers, body: signed.body }
  return exports.default.fetch('https://agent.test/webhook', init)
}

/** Runs the conversation's next scheduled reply now, as the Agents scheduler does once it is due. */
function runScheduledReply() {
  return runInDurableObject(env.CONVERSATIONS.getByName(mock.conversationId), async (agent: Conversation) => {
    const [next] = await agent.listSchedules()
    if (!next) return false
    await agent.cancelSchedule(next.id)
    // `respond` is the only callback this agent schedules, always with an `{ attempt }` payload.
    await agent.respond(next.payload as { attempt: number })
    return true
  })
}

function scheduledPayloads() {
  return runInDurableObject(env.CONVERSATIONS.getByName(mock.conversationId), async (agent: Conversation) => {
    return (await agent.listSchedules()).map((schedule) => schedule.payload)
  })
}

const outbound = () => mock.thread.filter((message: { direction: string }) => message.direction === 'outbound')

beforeEach(() => {
  // Storage is isolated per test file, not per test: each test talks to its own customer's conversation.
  customers += 1
  mock = createMockWatahub({ secret: SECRET, customer: `1555000000${customers}` })
  modelRequests = []
  modelTexts = ['Abrimos a las 7:00.']
  sentKeys = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(fakeFetch)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('a customer message', () => {
  it('is answered by its conversation object, for the business, with the delivery key', async () => {
    const delivery = await mock.delivery('¿A qué hora abren?')
    expect((await post(delivery)).status).toBe(200)
    expect(await runScheduledReply()).toBe(true)
    expect(outbound().map((message: { body: string }) => message.body)).toEqual(['Abrimos a las 7:00.'])
    expect(sentKeys).toEqual([delivery.headers['X-Idempotency-Key']])
    expect(JSON.stringify(modelRequests[0].system)).toContain('WhatsApp assistant of Panadería Lupita')
    expect(JSON.stringify(modelRequests[0].messages)).toContain('¿A qué hora abren?')
  })

  it('remembers the conversation: the next reply sees the earlier turns', async () => {
    modelTexts = ['Abrimos a las 7:00.', 'Sí, el sábado también.']
    await post(await mock.delivery('¿A qué hora abren?'))
    await runScheduledReply()
    await post(await mock.delivery('¿Y el sábado?'))
    await runScheduledReply()
    expect(modelRequests[1].messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
    expect(outbound()).toHaveLength(2)
  })

  it('answers two quick messages with one reply', async () => {
    await post(await mock.delivery('Hola'))
    await post(await mock.delivery('¿Tienen pan integral?'))
    expect(await scheduledPayloads()).toEqual([{ attempt: 1 }])
    await runScheduledReply()
    expect(modelRequests).toHaveLength(1)
    expect(JSON.stringify(modelRequests[0].messages)).toContain('Hola\\n¿Tienen pan integral?')
    expect(outbound()).toHaveLength(1)
  })
})

describe('deduplication and retries', () => {
  it('takes a redelivered event once', async () => {
    const delivery = await mock.delivery('Hola')
    await post(delivery)
    await post(delivery)
    expect(await runScheduledReply()).toBe(true)
    expect(await runScheduledReply()).toBe(false)
    expect(modelRequests).toHaveLength(1)
    expect(JSON.stringify(modelRequests[0].messages).match(/Hola/g)).toHaveLength(1)
    expect(outbound()).toHaveLength(1)
  })

  it('does not answer again when the event is redelivered after the reply', async () => {
    const delivery = await mock.delivery('Hola')
    await post(delivery)
    await runScheduledReply()
    expect((await post(delivery)).status).toBe(200)
    expect(await runScheduledReply()).toBe(false)
    expect(outbound()).toHaveLength(1)
  })

  it('retries a failed send later with the same words and the same key', async () => {
    mock.failNextReply(Response.json({ error: 'Unavailable', code: 'unavailable', retryable: true }, { status: 503 }))
    const delivery = await mock.delivery('¿A qué hora abren?')
    await post(delivery)
    await runScheduledReply()
    expect(outbound()).toHaveLength(0)
    expect(await scheduledPayloads()).toEqual([{ attempt: 2 }])
    modelTexts = ['Different words on a second try.']
    await runScheduledReply()
    expect(outbound().map((message: { body: string }) => message.body)).toEqual(['Abrimos a las 7:00.'])
    expect(modelRequests).toHaveLength(1)
    expect(sentKeys).toEqual([delivery.headers['X-Idempotency-Key'], delivery.headers['X-Idempotency-Key']])
  })
})

describe('what is refused', () => {
  it('sends no free-form reply to a message older than 24 hours', async () => {
    expect((await post(await mock.delivery('Hola', { ageSeconds: 25 * HOUR_S }))).status).toBe(200)
    expect(await runScheduledReply()).toBe(false)
    expect(modelRequests).toHaveLength(0)
  })

  it('rejects a delivery with a wrong signature', async () => {
    const delivery = await mock.delivery('Hola')
    expect((await post({ ...delivery, body: delivery.body.replace('Hola', 'Hola!') })).status).toBe(401)
    expect(await runScheduledReply()).toBe(false)
  })

  it('does not expose the conversation objects over HTTP', async () => {
    const response = await exports.default.fetch(`https://agent.test/agents/conversation/${mock.conversationId}`)
    expect(response.status).toBe(404)
  })

  it('acknowledges the webhook test without replying', async () => {
    expect((await post(await mock.testDelivery())).status).toBe(200)
    expect(modelRequests).toHaveLength(0)
  })
})
