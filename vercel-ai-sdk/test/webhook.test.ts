import { MockLanguageModelV4 } from 'ai/test'
import { beforeEach, describe, expect, it } from 'vitest'
import { readConfig } from '@/lib/config'
import { handleWebhook, type WebhookDeps } from '@/lib/webhook'
import { createMockWatahub } from '../scripts/mock-watahub.mjs'

const SECRET = 'test-secret-with-at-least-32-characters'
const HOUR_S = 60 * 60

type Mock = ReturnType<typeof createMockWatahub>
type Signed = { headers: Record<string, string>, body: string }

function modelSaying(...texts: string[]) {
  let call = 0
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: 'text', text: texts[Math.min(call++, texts.length - 1)] }],
      finishReason: { unified: 'stop', raw: undefined },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    }),
  })
}

const env = {
  WATAHUB_API_KEY: 'wata_test',
  WATAHUB_WEBHOOK_SECRET: SECRET,
  WATAHUB_BASE_URL: 'https://watahub.test',
  BUSINESS_NAME: 'Panadería Lupita',
  BUSINESS_DESCRIPTION: 'Bakery in Bogotá. Open 7:00 to 19:00, Monday to Saturday.',
}

let mock: Mock
let tasks: Array<() => Promise<void>>
let sentKeys: string[]

function deps(model: MockLanguageModelV4, overrides: Partial<WebhookDeps> = {}): WebhookDeps {
  return {
    config: readConfig(env),
    schedule: (task) => tasks.push(task),
    model,
    fetch: async (url, init) => {
      const request = new Request(url, init)
      if (request.method === 'POST') sentKeys.push(request.headers.get('idempotency-key') ?? '')
      return mock.handle(request)
    },
    sleep: async () => undefined,
    ...overrides,
  }
}

function post(signed: Signed, using: WebhookDeps) {
  const init = { method: 'POST', headers: signed.headers, body: signed.body }
  return handleWebhook(new Request('https://agent.test/webhook', init), using)
}

async function runScheduled() {
  const pending = tasks.splice(0)
  await Promise.all(pending.map((task) => task()))
}

const outbound = () => mock.thread.filter((message: { direction: string }) => message.direction === 'outbound')

beforeEach(() => {
  mock = createMockWatahub({ secret: SECRET })
  tasks = []
  sentKeys = []
})

describe('a customer message', () => {
  it('is answered in its conversation, for the business, with the thread as history', async () => {
    const model = modelSaying('Abrimos a las 7:00.')
    const delivery = await mock.delivery('¿A qué hora abren?')
    const response = await post(delivery, deps(model))
    expect(response.status).toBe(200)
    await runScheduled()
    expect(outbound().map((message: { body: string }) => message.body)).toEqual(['Abrimos a las 7:00.'])
    expect(sentKeys).toEqual([delivery.headers['X-Idempotency-Key']])
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt)
    expect(prompt).toContain('WhatsApp assistant of Panadería Lupita')
    expect(prompt).toContain('Politely decline')
    expect(prompt).toContain('¿A qué hora abren?')
  })

  it('carries the earlier turns of the conversation to the model', async () => {
    const model = modelSaying('Abrimos a las 7:00.', 'Sí, el sábado también.')
    await post(await mock.delivery('¿A qué hora abren?'), deps(model))
    await runScheduled()
    await post(await mock.delivery('¿Y el sábado?'), deps(model))
    await runScheduled()
    const messages = model.doGenerateCalls[1].prompt.filter((message) => message.role !== 'system')
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'user'])
    expect(JSON.stringify(messages)).toContain('Abrimos a las 7:00.')
  })
})

describe('deduplication', () => {
  it('sends once when the same delivery arrives twice', async () => {
    const model = modelSaying('Hola, ¿en qué te ayudo?')
    const delivery = await mock.delivery('Hola')
    await post(delivery, deps(model))
    await runScheduled()
    await post(delivery, deps(model))
    await runScheduled()
    expect(outbound()).toHaveLength(1)
    expect(model.doGenerateCalls).toHaveLength(1)
  })

  it('sends once when two copies run at the same time and the model words them differently', async () => {
    const model = modelSaying('Hola, ¿en qué te ayudo?', 'Hola. ¿Qué necesitas?')
    const delivery = await mock.delivery('Hola')
    await post(delivery, deps(model))
    await post(delivery, deps(model))
    await runScheduled()
    expect(outbound()).toHaveLength(1)
    expect(sentKeys).toEqual([delivery.headers['X-Idempotency-Key'], delivery.headers['X-Idempotency-Key']])
  })

  it('answers two quick messages once, from the delivery of the newer one', async () => {
    const model = modelSaying('Sí, tenemos pan integral.')
    await post(await mock.delivery('Hola'), deps(model))
    await post(await mock.delivery('¿Tienen pan integral?'), deps(model))
    await runScheduled()
    expect(outbound()).toHaveLength(1)
    expect(JSON.stringify(model.doGenerateCalls[0].prompt)).toContain('Hola\\n¿Tienen pan integral?')
  })

  it('retries a retryable failure with the same key', async () => {
    const model = modelSaying('Abrimos a las 7:00.')
    mock.failNextReply(Response.json({ error: 'Too many requests', code: 'rate_limited', retryable: true },
      { status: 429, headers: { 'retry-after': '1' } }))
    const delivery = await mock.delivery('¿A qué hora abren?')
    await post(delivery, deps(model))
    await runScheduled()
    expect(outbound()).toHaveLength(1)
    expect(new Set(sentKeys)).toEqual(new Set([delivery.headers['X-Idempotency-Key']]))
    expect(sentKeys).toHaveLength(2)
  })

  it('does not retry when Meta may already have sent the message', async () => {
    const model = modelSaying('Abrimos a las 7:00.')
    mock.failNextReply(Response.json({ error: { message: 'Timeout', category: 'unknown_outcome', retryable: false } },
      { status: 504 }))
    await post(await mock.delivery('¿A qué hora abren?'), deps(model))
    await runScheduled()
    expect(sentKeys).toHaveLength(1)
  })
})

describe('the 24-hour window', () => {
  it('sends no free-form reply to a message older than 24 hours', async () => {
    const model = modelSaying('Hola')
    const response = await post(await mock.delivery('Hola', { ageSeconds: 25 * HOUR_S }), deps(model))
    expect(response.status).toBe(200)
    expect(tasks).toHaveLength(0)
    expect(model.doGenerateCalls).toHaveLength(0)
  })

  it('sends nothing when the window closes while the model writes', async () => {
    const model = modelSaying('Hola')
    let clock = Date.now()
    await post(await mock.delivery('Hola', { ageSeconds: 24 * HOUR_S - 1 }), deps(model, { now: () => clock }))
    clock += 2000
    await runScheduled()
    expect(outbound()).toHaveLength(0)
  })
})

describe('what is refused', () => {
  it('rejects a delivery with a wrong signature', async () => {
    const delivery = await mock.delivery('Hola')
    const forged = { ...delivery, body: delivery.body.replace('Hola', 'Hola!') }
    expect((await post(forged, deps(modelSaying('x')))).status).toBe(401)
    expect(tasks).toHaveLength(0)
  })

  it('rejects a delivery signed with another secret', async () => {
    const other = createMockWatahub({ secret: 'another-secret-with-at-least-32-characters' })
    expect((await post(await other.delivery('Hola'), deps(modelSaying('x')))).status).toBe(401)
  })

  it('rejects a captured delivery replayed after five minutes', async () => {
    const delivery = await mock.delivery('Hola')
    const later = deps(modelSaying('x'), { now: () => Date.now() + 6 * 60 * 1000 })
    expect((await post(delivery, later)).status).toBe(401)
  })

  it('answers 503 and replies to nothing while a variable is missing', async () => {
    const missing = deps(modelSaying('x'), { config: readConfig({ ...env, BUSINESS_DESCRIPTION: '' }) })
    expect((await post(await mock.delivery('Hola'), missing)).status).toBe(503)
    expect(tasks).toHaveLength(0)
  })
})

describe('other deliveries', () => {
  it('acknowledges the webhook test without replying', async () => {
    expect((await post(await mock.testDelivery(), deps(modelSaying('x')))).status).toBe(200)
    expect(tasks).toHaveLength(0)
  })
})
