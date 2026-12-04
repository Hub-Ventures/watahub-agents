import { z } from 'zod'

export type Watahub = { baseUrl: string, apiKey: string, fetch: typeof fetch }

const RETRY_DEFAULT_MS = 2000
const REQUEST_TIMEOUT_MS = 15_000

const threadPage = z.object({
  items: z.array(z.object({
    wamid: z.string().nullable().optional(),
    direction: z.enum(['inbound', 'outbound']),
    type: z.string(),
    body: z.string().nullable().optional(),
    caption: z.string().nullable().optional(),
    createdAt: z.number(),
  })),
})

export type ThreadMessage = z.infer<typeof threadPage>['items'][number]

// A gateway error is `{ error, code, retryable }`; Meta's is `{ error: { message, code, category, retryable } }`.
const failure = z.object({
  error: z.union([z.string(), z.object({ category: z.string().optional(), retryable: z.boolean().optional() })]),
  code: z.string().optional(),
  retryable: z.boolean().optional(),
})

export type ReplyOutcome =
  | { status: 'sent' }
  | { status: 'retry', afterMs: number }
  | { status: 'failed', code: string }

function request(watahub: Watahub, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  headers.set('authorization', `Bearer ${watahub.apiKey}`)
  return watahub.fetch(new URL(path, watahub.baseUrl), {
    ...init, headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

function messagesPath(conversationId: string) {
  return `/v1/conversations/${encodeURIComponent(conversationId)}/messages`
}

/** The newest `limit` messages of the conversation, oldest first: inbound and outbound, from every sender. */
export async function readThread(watahub: Watahub, conversationId: string, limit: number) {
  const response = await request(watahub, `${messagesPath(conversationId)}?limit=${limit}`)
  if (!response.ok) throw new Error(`Watahub answered ${response.status} reading the thread`)
  return threadPage.parse(await response.json()).items
}

function retryAfterMs(response: Response) {
  const seconds = Number(response.headers.get('retry-after'))
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : RETRY_DEFAULT_MS
}

async function classify(response: Response): Promise<ReplyOutcome> {
  if (response.ok) return { status: 'sent' }
  const body = failure.safeParse(await response.json().catch(() => null))
  const code = body.success ? body.data.code : undefined
  // An earlier attempt with this key was sent; this one carried a different text.
  if (code === 'idempotency_key_reused') return { status: 'sent' }
  // Meta may have sent it, and Watahub does not deduplicate this case: retrying could send twice.
  const meta = body.success && typeof body.data.error === 'object' ? body.data.error : undefined
  if (meta?.category === 'unknown_outcome') return { status: 'failed', code: 'unknown_outcome' }
  const retryable = body.success ? (body.data.retryable ?? meta?.retryable) : response.status >= 500
  if (retryable || code === 'idempotency_in_progress') return { status: 'retry', afterMs: retryAfterMs(response) }
  return { status: 'failed', code: code ?? `http_${response.status}` }
}

/**
 * Sends `text` in the conversation. The same `idempotencyKey` never sends twice within 24 hours, so a retry, or a
 * second delivery of the same event, is safe.
 */
export async function reply(watahub: Watahub, conversationId: string, text: string, idempotencyKey: string) {
  const response = await request(watahub, messagesPath(conversationId), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': idempotencyKey },
    body: JSON.stringify({ text }),
  })
  return classify(response)
}
