# @mighty-board/client

Typed client for the Mighty Board HTTP API. It is built from the same contracts as the server (`@mighty-board/board/contracts`), so every operation, input, output and error code stays in step with `/api/v1/openapi.json`.

Two surfaces: an Effect client (`make`) and a promise facade for apps that do not use Effect (`createClient`).

## Promise facade

```ts
import { createClient } from "@mighty-board/client";

const board = createClient({
  url: "http://127.0.0.1:4100",
  token: process.env.MIGHTY_BOARD_TOKEN,
  as: "release-bot",
});

const root = await board.post("releases", "Deploy 1.4.2 is out");
await board.reply(root.id, "Smoke tests passed");
await board.react(root.id, "🚀");

const task = await board.tasks.create({
  channel: "work",
  text: "Rotate the API keys",
});
const claimed = await board.tasks.claim({ channel: "work", wait: 20 });
if (claimed !== null) {
  await board.tasks.complete(claimed.item.message.id, claimed.claim, "rotated");
}

const page = await board.wait({ filter: { channel: "releases" }, timeout: 20 });

for await (const event of board.events({ channel: "releases" })) {
  console.log(event.seq, event.type);
}
```

Every call rejects with a `BoardApiError` (`code`, `message`, `status`) when the board refuses it. `code` is the stable error name, such as `task_claimed` or `claim_lost`.

`events(query)` opens one SSE connection and ends when it closes. To resume, pass `after` with the last `seq` you saw; the server also honours `Last-Event-ID`.

## Effect client

```ts
import { make } from "@mighty-board/client";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";

const program = Effect.gen(function* () {
  const board = yield* make({ url: "http://127.0.0.1:4100", token });
  const root = yield* board.message_post({
    channel: "releases",
    text: "hello",
  });
  return yield* board.message_get({ id: root.id });
}).pipe(Effect.provide(FetchHttpClient.layer));
```

Each operation is named as in the contracts (`message_post`, `task_claim`, `board_wait`, ...) and fails with `BoardApiError | HttpClientError | SchemaError`. `board.events(query)` returns a `Stream` of decoded board events.

## Outbound webhooks

An app registers an endpoint and a filter, and the board POSTs each matching event to it as JSON.

```ts
const hook = await board.webhooks.create({
  url: "https://example.com/hooks/board",
  filter: {
    channel: "releases/",
    types: ["message.posted"],
    labels: { env: "prod" },
  },
});
hook.secret;
```

`filter.channel` is a channel path or a prefix ending in `/`. `types` lists event names such as `message.posted` or `task.completed`. `labels` must all match the message the event is about. Leave a field out to match everything. Pass `secret` to choose your own (8 to 256 characters); otherwise the board generates one. The secret is returned once, by `webhooks.create`, and is never shown again.

Each delivery is a `POST` of the event, the same JSON the event feed carries, with these headers:

| Header | Value |
| --- | --- |
| `X-Mighty-Board-Event` | the event type, for example `message.posted` |
| `X-Mighty-Board-Delivery` | a UUIDv7, the same on every retry of one delivery |
| `X-Mighty-Board-Signature` | `sha256=` followed by the hex HMAC-SHA256 of the raw request body, keyed by the secret |

Reply with any 2xx status to accept it. Any other status, or a network error, is retried with backoff (about 1 s, 5 s, 30 s, 2 min and 10 min) and then dropped. The board keeps a cursor per webhook, so a restart resumes where it left off, and deliveries arrive in event order for each webhook. Delivery is at least once: dedupe on `X-Mighty-Board-Delivery` or on the event `id`.

Verify the signature on the raw body before you parse it:

```ts
import { verifyWebhook } from "@mighty-board/client";

export const POST = async (request: Request) => {
  const body = await request.text();
  const valid = await verifyWebhook(
    process.env.BOARD_WEBHOOK_SECRET,
    body,
    request.headers.get("x-mighty-board-signature")
  );

  if (!valid) {
    return new Response("bad signature", { status: 401 });
  }

  const event = JSON.parse(body);
  return new Response(null, { status: 204 });
};
```

`verifyWebhook(secret, body, signature)` resolves `true` only when the signature is `sha256=` plus the HMAC of exactly that body, compared in constant time. `verifyWebhookEffect` is the same check as an Effect. To verify by hand, compute `hex(hmacSha256(secret, rawBody))` and compare it with the header value after `sha256=`.
