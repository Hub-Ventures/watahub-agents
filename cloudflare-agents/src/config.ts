import type { Business } from './agent'
import { DEFAULT_MODEL } from './model'

export const DEFAULT_WATAHUB_URL = 'https://cloud.watahub.dev'

const REQUIRED = ['WATAHUB_API_KEY', 'WATAHUB_WEBHOOK_SECRET', 'BUSINESS_NAME', 'BUSINESS_DESCRIPTION'] as const
const MODEL_ID = /^(anthropic|openai):\S+$/

export type Config = {
  watahubUrl: string
  apiKey: string
  webhookSecret: string
  business: Business
  modelId: string
}

export type ConfigResult = { ok: true, config: Config } | { ok: false, invalid: string[] }

/** Fails closed: without every required variable, or with an unknown AI_MODEL, the agent answers nothing. */
export function readConfig(env: Record<string, string | undefined>): ConfigResult {
  const modelId = env.AI_MODEL?.trim() || DEFAULT_MODEL
  const invalid: string[] = REQUIRED.filter((name) => !env[name]?.trim())
  if (!MODEL_ID.test(modelId)) invalid.push('AI_MODEL')
  if (invalid.length > 0) return { ok: false, invalid }
  const value = (name: (typeof REQUIRED)[number]) => env[name]?.trim() ?? ''
  return {
    ok: true,
    config: {
      watahubUrl: env.WATAHUB_BASE_URL?.trim() || DEFAULT_WATAHUB_URL,
      apiKey: value('WATAHUB_API_KEY'),
      webhookSecret: value('WATAHUB_WEBHOOK_SECRET'),
      business: { name: value('BUSINESS_NAME'), description: value('BUSINESS_DESCRIPTION') },
      modelId,
    },
  }
}
