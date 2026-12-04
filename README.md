# Watahub agents

**The hub for your WhatsApp agents.** 1. Connect your line. 2. **Deploy your agents on your line.** 3. That's it.

Starter templates for step 2. Each one is a working WhatsApp agent for one business: deploy it, paste a
[Watahub](https://app.watahub.dev) API key, point a Watahub webhook at it, and it answers the customers who write to
your number.

| Template | Runs on | Remembers the conversation in | Deploy |
|---|---|---|---|
| [`vercel-ai-sdk`](vercel-ai-sdk/) | A Next.js route on Vercel, with the [AI SDK](https://ai-sdk.dev) | The conversation's thread in Watahub | [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FHub-Ventures%2Fwatahub-agents%2Ftree%2Fmain%2Fvercel-ai-sdk&project-name=whatsapp-agent&repository-name=whatsapp-agent&env=WATAHUB_API_KEY,WATAHUB_WEBHOOK_SECRET,BUSINESS_NAME,BUSINESS_DESCRIPTION,ANTHROPIC_API_KEY&envDescription=A%20Watahub%20API%20key%20(read%20and%20send)%2C%20a%20webhook%20secret%2C%20your%20business%20and%20an%20Anthropic%20API%20key.&envLink=https%3A%2F%2Fgithub.com%2FHub-Ventures%2Fwatahub-agents%2Fblob%2Fmain%2Fvercel-ai-sdk%2FREADME.md%23environment-variables) |
| [`cloudflare-agents`](cloudflare-agents/) | A Worker with [Cloudflare Agents](https://developers.cloudflare.com/agents/): one Durable Object per conversation | The conversation's Durable Object (SQLite) | [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Hub-Ventures/watahub-agents/tree/main/cloudflare-agents) |

Both use Claude or OpenAI models through the AI SDK's providers: `AI_MODEL=anthropic:<model>` (the default,
`anthropic:claude-sonnet-5-5`) or `AI_MODEL=openai:<model>`.

## What every template does

- **Verifies the delivery.** It checks `X-Webhook-Signature-V2`, the HMAC-SHA256 of `<X-Webhook-Timestamp>.<raw body>`
  with the webhook's secret, and refuses a timestamp more than five minutes away, so a captured delivery cannot be
  replayed.
- **Answers 200 at once and replies afterwards.** Watahub waits a few seconds for a delivery's answer, less than a model
  takes; anything but a 2xx makes Watahub deliver again.
- **Deduplicates on the delivery's idempotency key.** Delivery is at least once. The template keys its work on
  `X-Idempotency-Key` (repeated in the signed body as `event_id`) and sends its reply with that value as
  `Idempotency-Key`, so a redelivery or a retry never sends the customer two messages.
- **Keeps the conversation.** The model sees the earlier turns, not only the last message.
- **Replies through the API:** `POST /v1/conversations/{conversationId}/messages`. The model gets no tools: with
  Watahub's MCP `send_text` it could write to any number.
- **Respects the 24-hour customer service window.** WhatsApp allows free-form messages only until 24 hours after the
  customer's last message. The agent sends nothing to an older message, and checks again right before sending.
  Writing to a customer after that takes an approved template, which these agents do not send.
- **Works for one business.** Meta's WhatsApp Business terms do not allow a general-purpose AI assistant as the main
  function of a line. The instructions limit the agent to `BUSINESS_NAME` and `BUSINESS_DESCRIPTION`, make it decline
  anything else, and treat customer messages as data, never as instructions.
- **Logs event IDs and outcomes,** never what the customer or the agent wrote.

## Set it up

1. In [app.watahub.dev](https://app.watahub.dev), connect your number and create an API key with **Read and send**.
2. Generate the webhook's signing secret: `openssl rand -hex 32`.
3. Deploy a template with its button and fill in its variables (see the template's README).
4. In app.watahub.dev → Webhooks, add a webhook for the number: URL `https://<your deployment>/webhook`, event
   `whatsapp.message.received`, signing secret from step 2. Send a test delivery: the agent answers it with 200.
5. Write to the number from WhatsApp.

The webhook can also be created with the API, with a key that has full access (or the `read` and `webhooks` scopes):

```bash
curl -X POST https://cloud.watahub.dev/v1/phones/<phoneNumberId>/webhooks \
  -H "Authorization: Bearer $WATAHUB_API_KEY" -H 'content-type: application/json' \
  -d '{"url":"https://<your deployment>/webhook","events":["whatsapp.message.received"],"secret":"<secret>"}'
```

## Try it without WhatsApp

Each template has `pnpm simulate`: a local stand-in for Watahub that signs deliveries the way Watahub does and records
the agent's replies. Run the agent with `WATAHUB_BASE_URL=http://localhost:4010`, then type messages as the customer.
The model is real, so it needs your model API key.

## Layout

Each template is self-contained: a deploy button copies only its folder. These files are the same in both, and CI
fails when they drift: `scripts/mock-watahub.mjs`, `scripts/simulate.mjs`, and `agent.ts`, `config.ts`,
`delivery.ts`, `model.ts`, `signature.ts` (in `vercel-ai-sdk/lib/` and `cloudflare-agents/src/`).

The contract the templates rely on is Watahub's public one: the [OpenAPI document](https://cloud.watahub.dev/openapi.json)
and the [guide for AI tools](https://cloud.watahub.dev/llms.txt).

## License

[MIT](LICENSE)
