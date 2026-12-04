import { anthropic } from '@ai-sdk/anthropic'
import { openai } from '@ai-sdk/openai'
import type { LanguageModel } from 'ai'

export const DEFAULT_MODEL = 'anthropic:claude-sonnet-5-5'

/**
 * `AI_MODEL` names the provider and the model: `anthropic:<model>` reads ANTHROPIC_API_KEY, `openai:<model>` reads
 * OPENAI_API_KEY. Any other AI SDK provider can be added here.
 */
export function languageModel(id: string): LanguageModel {
  const separator = id.indexOf(':')
  const provider = id.slice(0, separator)
  const model = id.slice(separator + 1)
  if (separator > 0 && model && provider === 'anthropic') return anthropic(model)
  if (separator > 0 && model && provider === 'openai') return openai(model)
  throw new Error('AI_MODEL must be anthropic:<model> or openai:<model>')
}
