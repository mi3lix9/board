import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Schema } from "effect";

import { composeApp } from "../src/app.ts";
import { boardLogLayer } from "../src/board-log.ts";
import {
  PUBLIC_URL,
  infrastructureWith,
  newPerson,
  uniqueChannel,
} from "./harness.ts";

type App = Effect.Success<ReturnType<typeof composeApp>>;

class DomainApp extends Context.Service<DomainApp, App>()(
  "@mighty-board/server/test/DomainApp"
) {
  static readonly layer = Layer.effect(
    DomainApp,
    composeApp({ publicUrl: PUBLIC_URL, webDist: "/nonexistent-web-dist" })
  ).pipe(
    Layer.provideMerge(
      infrastructureWith(boardLogLayer({ boardId: "test", kind: "domain" }))
    )
  );
}

const Posted = Schema.Struct({ id: Schema.String, text: Schema.String });

const Thread = Schema.Struct({ root: Posted });

const request = Effect.fnUntraced(function* request(
  operation: string,
  token: string,
  body: Schema.Json
) {
  const app = yield* DomainApp;

  const response = yield* app.handle(
    new Request(`${PUBLIC_URL}/api/v1/${operation}`, {
      body: JSON.stringify(body),
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      method: "POST",
    })
  );

  return yield* Effect.promise(() => response.json());
});

describe("BOARD_LOG=domain", () => {
  it.layer(DomainApp.layer, { excludeTestServices: true })(
    "on the in-memory Domain host",
    (test) => {
      test.effect("serves a post then a read round trip", () =>
        Effect.gen(function* roundTrip() {
          const { token } = yield* newPerson("domain-poster");
          const channel = yield* uniqueChannel("domain");

          const posted = yield* request("message_post", token, {
            channel,
            text: "stored in the domain log",
          }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Posted)));

          const read = yield* request("message_get", token, {
            id: posted.id,
          }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Thread)));

          expect(read.root.text).toBe("stored in the domain log");
        })
      );
    }
  );
});
