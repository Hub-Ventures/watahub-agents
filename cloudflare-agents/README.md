# WhatsApp agent on Cloudflare Agents

A Worker that answers your WhatsApp customers for one business. Each conversation is a
[Cloudflare Agent](https://developers.cloudflare.com/agents/), a Durable Object with its own SQLite: it remembers the
conversation, takes each delivery once and retries a failed reply, even after a restart.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/Hub-Ventures/watahub-agents/tree/main/cloudflare-agents)

After deploying, create the Watahub webhook (step 4 of the [setup](../README.md#set-it-up)) with the Worker's URL:
`https://watahub-agent.<subdomain>.workers.dev/webhook`.

## Variables and secrets

| Name | Kind | Value |
|---|---|---|
| `WATAHUB_API_KEY` | secret | A Watahub API key with the `read` and `send` scopes (app.watahub.dev → API keys → *Read and send*) |
| `WATAHUB_WEBHOOK_SECRET` | secret | The signing secret of the Watahub webhook that points at `/webhook` (32 characters or more) |
| `BUSINESS_NAME` | secret | Who the agent works for |
| `BUSINESS_DESCRIPTION` | secret | What the business does: hours, prices, policies, frequent questions. The agent answers only from this |
| `ANTHROPIC_API_KEY` | secret | With `anthropic:` models |
| `OPENAI_API_KEY` | secret | With `openai:` models |
| `AI_MODEL` | var (`wrangler.jsonc`) | `anthropic:<model>` (default `anthropic:claude-sonnet-5-5`) or `openai:<model>` |
| `WATAHUB_BASE_URL` | var, optional | Another Watahub, like the local stand-in of `pnpm simulate` |

Set a secret with `npx wrangler secret put <NAME>`. While a required one is missing, `/webhook` answers 503 and Watahub
keeps retrying the delivery.

## How it works

1. [`src/index.ts`](src/index.ts) serves `POST /webhook` and nothing else that touches a conversation: the Agents SDK's
   `/agents/*` routes are not mounted, because each Durable Object holds a customer's messages.
2. [`src/webhook.ts`](src/webhook.ts) verifies `X-Webhook-Signature-V2` ([`src/signature.ts`](src/signature.ts)), reads
   the event ([`src/delivery.ts`](src/delivery.ts)) and calls `receive()` on the conversation's agent, named by its
   Watahub conversation ID. Then it answers 200.
3. [`Conversation.receive()`](src/conversation.ts) stores the message once per `event_id` (the delivery's
   `X-Idempotency-Key`) and once per `wamid`, and schedules `respond()` two seconds later, so a customer who writes in
   several messages gets one reply.
4. `respond()` writes the reply with the business's instructions ([`src/agent.ts`](src/agent.ts)) from the last 40
   messages, saves it as a draft, checks the window again and sends it to `POST /v1/conversations/{id}/messages` with
   the customer message's `event_id` as `Idempotency-Key`. A failure is retried up to five times, from 10 seconds to a
   few minutes apart, with the same draft and the same key, so the customer gets those words once.

## Run it locally

```bash
pnpm install
cp .dev.vars.example .dev.vars   # fill it in
pnpm dev
```

Without WhatsApp, chat with it through a local stand-in for Watahub: add `WATAHUB_BASE_URL=http://localhost:4010` to
`.dev.vars`, start `pnpm dev`, and in another terminal:

```bash
pnpm simulate
```

## Checks

```bash
pnpm check   # wrangler types, tsc and the tests
```

The tests ([`test/conversation.test.ts`](test/conversation.test.ts)) run the Worker and its Durable Objects in workerd
with [`@cloudflare/vitest-plugin`](https://developers.cloudflare.com/workers/testing/vitest-integration/), with
[`scripts/mock-watahub.mjs`](scripts/mock-watahub.mjs) as Watahub and a stand-in for Anthropic's Messages API.

## Limits

- Text only: images, audio and other media reach the model as a note like `[image]`.
- The agent remembers what it received and sent since it was deployed. Replies a person sends from Watahub's Inbox or
  the WhatsApp Business app are not in its memory, and Watahub does not pause an agent when a person replies.
- After the 24-hour window the agent stays silent; re-engaging a customer takes an approved template.
