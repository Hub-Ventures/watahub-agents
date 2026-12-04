// Watahub signs every developer-webhook delivery with HMAC-SHA256, using the webhook's secret as text.
// `X-Webhook-Signature-V2` covers `<X-Webhook-Timestamp>.<raw body>`, so refusing an old timestamp stops a captured
// delivery from being replayed later. The older `X-Webhook-Signature` covers the body alone and is not checked here.

/** How far the delivery's timestamp may be from this server's clock. Every retry is signed again with a new one. */
const TOLERANCE_SECONDS = 300
const SHA256_HEX = /^[0-9a-f]{64}$/

const encoder = new TextEncoder()

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (!SHA256_HEX.test(hex)) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

/** True when the raw body was signed with `secret` in the last few minutes. */
export async function verifySignature(rawBody: string, headers: Headers, secret: string, nowMs: number) {
  const timestamp = headers.get('x-webhook-timestamp') ?? ''
  const signature = hexToBytes(headers.get('x-webhook-signature-v2') ?? '')
  if (!signature || !/^\d+$/.test(timestamp)) return false
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' },
    false, ['verify'])
  // crypto.subtle.verify compares in constant time.
  return crypto.subtle.verify('HMAC', key, signature, encoder.encode(`${timestamp}.${rawBody}`))
}
