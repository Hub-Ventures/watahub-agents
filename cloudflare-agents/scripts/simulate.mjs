// Chat with your agent locally, without WhatsApp or a real Watahub account.
//
// It starts a mock Watahub on http://localhost:4010 (MOCK_WATAHUB_PORT), then turns every line you type into a signed
// `whatsapp.message.received` delivery to the agent and prints the reply the agent sends back. Run the agent with
// WATAHUB_BASE_URL=http://localhost:4010 and the same WATAHUB_WEBHOOK_SECRET. Type /test for a `webhook.test` delivery.
//
//   node scripts/simulate.mjs <agent webhook URL>
import { createServer } from 'node:http'
import { createInterface } from 'node:readline/promises'
import { createMockWatahub } from './mock-watahub.mjs'

const DEFAULT_PORT = 4010
const REPLY_WAIT_MS = 60_000
const POLL_MS = 250

const agentUrl = process.argv[2]
const secret = process.env.WATAHUB_WEBHOOK_SECRET
if (!agentUrl || !secret) {
  console.error('Usage: WATAHUB_WEBHOOK_SECRET=<secret> node scripts/simulate.mjs <agent webhook URL>')
  process.exit(1)
}
const port = Number(process.env.MOCK_WATAHUB_PORT ?? DEFAULT_PORT)
const mock = createMockWatahub({ secret })

async function toRequest(incoming) {
  const chunks = []
  for await (const chunk of incoming) chunks.push(chunk)
  const body = ['GET', 'HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks)
  const headers = new Headers()
  for (const [name, value] of Object.entries(incoming.headers)) headers.set(name, String(value))
  return new Request(`http://localhost:${port}${incoming.url}`, { method: incoming.method, headers, body })
}

const server = createServer(async (incoming, outgoing) => {
  const response = await mock.handle(await toRequest(incoming))
  outgoing.writeHead(response.status, Object.fromEntries(response.headers))
  outgoing.end(Buffer.from(await response.arrayBuffer()))
})

async function deliver({ headers, body }) {
  const response = await fetch(agentUrl, { method: 'POST', headers, body })
  if (!response.ok) console.log(`agent answered the delivery with HTTP ${response.status}`)
  return response.ok
}

async function waitForReply(seen) {
  const deadline = Date.now() + REPLY_WAIT_MS
  while (Date.now() < deadline) {
    const reply = mock.thread.slice(seen).find((message) => message.direction === 'outbound')
    if (reply) return reply.body
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
  return null
}

async function chat() {
  const prompt = createInterface({ input: process.stdin, output: process.stdout })
  console.log(`Mock Watahub on http://localhost:${port}. Delivering to ${agentUrl}. Type a message (Ctrl-D quits).`)
  for await (const line of prompt) {
    const text = line.trim()
    if (text === '/test') {
      await deliver(await mock.testDelivery())
      continue
    }
    if (!text) continue
    const seen = mock.thread.length
    if (!(await deliver(await mock.delivery(text)))) continue
    const reply = await waitForReply(seen)
    console.log(reply === null ? '(no reply: see the agent logs)' : `agent: ${reply}`)
  }
  server.close()
}

server.listen(port, chat)
