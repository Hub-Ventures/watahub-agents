# WhatsApp agent on Vercel (AI SDK)

A Next.js app with one route, `POST /webhook`, that answers your WhatsApp customers for one business. Watahub delivers
each customer message to it; the agent replies with the [AI SDK](https://ai-sdk.dev) and Claude or OpenAI.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FHub-Ventures%2Fwatahub-agents%2Ftree%2Fmain%2Fvercel-ai-sdk&project-name=whatsapp-agent&repository-name=whatsapp-agent&env=WATAHUB_API_KEY,WATAHUB_WEBHOOK_SECRET,BUSINESS_NAME,BUSINESS_DESCRIPTION,ANTHROPIC_API_KEY&envDescription=A%20Watahub%20API%20key%20(read%20and%20send)%2C%20a%20webhook%20secret%2C%20your%20business%20and%20an%20Anthropic%20API%20key.&envLink=https%3A%2F%2Fgithub.com%2FHub-Ventures%2Fwatahub-agents%2Fblob%2Fmain%2Fvercel-ai-sdk%2FREADME.md%23environment-variables)

After deploying, create the Watahub webhook (step 4 of the [setup](../README.md#set-it-up)) with your production
domain: `https://<project>.vercel.app/webhook`. Preview deployments sit behind Vercel's Deployment Protection, which
answers Watahub with 401.

## Environment variables

| Name | Required | Value |
|---|---|---|
| `WATAHUB_API_KEY` | yes | A Watahub API key with the `read` and `send` scopes (app.watahub.dev → API keys → *Read and send*) |
| `WATAHUB_WEBHOOK_SECRET` | yes | The signing secret of the Watahub webhook that points at `/webhook` (32 characters or more) |
| `BUSINESS_NAME` | yes | Who the agent works for |
| `BUSINESS_DESCRIPTION` | yes | What the business does: hours, prices, policies, frequent questions. The agent answers only from this |
| `ANTHROPIC_API_KEY` | with `anthropic:` models | Your Anthropic API key |
| `AI_MODEL` | no | `anthropic:<model>` (default `anthropic:claude-sonnet-5-5`) or `openai:<model>` |
| `OPENAI_API_KEY` | with `openai:` models | Your OpenAI API key |
| `WATAHUB_BASE_URL` | no | Another Watahub, like the local stand-in of `pnpm simulate` |

While a required variable is missing, `/webhook` answers 503 and Watahub keeps retrying the delivery.

## How it works

1. [`app/webhook/route.ts`](app/webhook/route.ts) hands the request to [`lib/webhook.ts`](lib/webhook.ts), which
   verifies `X-Webhook-Signature-V2` ([`lib/signature.ts`](lib/signature.ts)), reads the event
   ([`lib/delivery.ts`](lib/delivery.ts)) and answers 200. Only `whatsapp.message.received` asks for a reply.
2. The reply runs in Next's [`after()`](https://nextjs.org/docs/app/api-reference/functions/after), within the route's
   `maxDuration` (60 s). [`lib/respond.ts`](lib/respond.ts) reads the conversation's last 30 messages from Watahub
   (`GET /v1/conversations/{id}/messages`): that thread is the agent's memory, so the template needs no database.
3. It skips the delivery when the message was already answered (by this agent on an earlier delivery, or by a person
   from the Inbox or the WhatsApp Business app) or when a newer customer message exists, whose own delivery answers
   both.
4. [`lib/agent.ts`](lib/agent.ts) writes the reply with the business's instructions; the window is checked again; the
   reply goes to `POST /v1/conversations/{id}/messages` with the delivery's `X-Idempotency-Key` as
   `Idempotency-Key`. A retryable failure is retried up to three times with the same key; an `unknown_outcome` from
   Meta is not, because it may already have been sent.

A redelivery of the same event, even one that runs at the same time and words its reply differently, sends once:
Watahub answers the second send with the first result or with `idempotency_key_reused`.

## Run it locally

```bash
pnpm install
cp .env.example .env.local   # fill in BUSINESS_*, AI_MODEL and the model's API key
pnpm dev
```

Without WhatsApp, chat with it through a local stand-in for Watahub. Put `WATAHUB_BASE_URL=http://localhost:4010`, any
`WATAHUB_API_KEY` and a `WATAHUB_WEBHOOK_SECRET` in `.env.local`, start `pnpm dev`, and in another terminal:

```bash
pnpm simulate
```

## Checks

```bash
pnpm check   # next typegen, tsc and the tests
```

The tests ([`test/webhook.test.ts`](test/webhook.test.ts)) post signed deliveries to the handler, with
[`scripts/mock-watahub.mjs`](scripts/mock-watahub.mjs) as Watahub and the AI SDK's mock model.

## Limits

- Text only: images, audio and other media reach the model as a note like `[image]`.
- After the 24-hour window the agent stays silent; re-engaging a customer takes an approved template.
- Two messages handled at the same instant can each get a reply; one that arrives later is answered together with the
  earlier ones.
