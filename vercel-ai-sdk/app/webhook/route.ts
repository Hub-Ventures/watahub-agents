import { after } from 'next/server'
import { readConfig } from '@/lib/config'
import { handleWebhook } from '@/lib/webhook'

// The reply runs after the 200, inside this function's time: the model call and the send must fit in it.
export const maxDuration = 60

export function POST(request: Request) {
  return handleWebhook(request, { config: readConfig(process.env), schedule: after })
}
