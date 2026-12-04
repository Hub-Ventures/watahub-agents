import { handleWebhook } from './webhook'

export { Conversation } from './conversation'

// Only the signed webhook reaches the conversations: the Agents SDK's /agents/* routes are not mounted, because each
// Durable Object holds a customer's messages.
export default {
  fetch(request, env) {
    const { pathname } = new URL(request.url)
    if (pathname === '/webhook' && request.method === 'POST') return handleWebhook(request, env)
    if (pathname === '/' && request.method === 'GET') {
      return new Response('WhatsApp agent on Watahub. Point a Watahub webhook at /webhook.\n')
    }
    return new Response('Not found', { status: 404 })
  },
} satisfies ExportedHandler<Env>
