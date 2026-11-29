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
