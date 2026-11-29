import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          WATAHUB_API_KEY: 'wata_test',
          WATAHUB_WEBHOOK_SECRET: 'test-secret-with-at-least-32-characters',
          WATAHUB_BASE_URL: 'https://watahub.test',
          BUSINESS_NAME: 'Panadería Lupita',
          BUSINESS_DESCRIPTION: 'Bakery in Bogotá. Open 7:00 to 19:00, Monday to Saturday.',
          ANTHROPIC_API_KEY: 'sk-ant-test',
        },
      },
    }),
  ],
  test: { include: ['test/**/*.test.ts'] },
})
