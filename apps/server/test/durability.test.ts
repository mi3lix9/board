import { BunServices } from "@effect/platform-bun";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, FileSystem, Layer, Path, Schema } from "effect";

import { composeApp } from "../src/app.ts";
import {
  PUBLIC_URL,
  infrastructureWith,
  newPerson,
  sqlLog,
} from "./harness.ts";

type App = Effect.Success<ReturnType<typeof composeApp>>;

class RestartedApp extends Context.Service<RestartedApp, App>()(
  "@mighty-board/server/test/RestartedApp"
) {}

const appOn = (filename: string) =>
  Layer.effect(
    RestartedApp,
    composeApp({ publicUrl: PUBLIC_URL, webDist: "/nonexistent-web-dist" })
  ).pipe(Layer.provideMerge(infrastructureWith(sqlLog(filename), filename)));

const Posted = Schema.Struct({ id: Schema.String });

const Thread = Schema.Struct({ root: Schema.Struct({ text: Schema.String }) });

const callOn = Effect.fnUntraced(function* callOn(
  operation: string,
  token: string,
  body: Schema.Json
) {
  const app = yield* RestartedApp;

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

describe("the board lives in the database", () => {
  it.live(
    "a post survives stopping and starting the server on the same file",
    () =>
      Effect.gen(function* restart() {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped();
        const filename = path.join(directory, "board.db");

        const { id, token } = yield* Effect.gen(function* firstRun() {
          const { token: first } = yield* newPerson("durable");

          const posted = yield* callOn("message_post", first, {
            channel: "durable",
            text: "still here after a restart",
          }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Posted)));

          return { id: posted.id, token: first };
        }).pipe(Effect.provide(appOn(filename)));

        const read = yield* callOn("message_get", token, { id }).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(Thread)),
          Effect.provide(appOn(filename))
        );

        expect(read.root.text).toBe("still here after a restart");
      }).pipe(Effect.scoped, Effect.provide(BunServices.layer))
  );
});
