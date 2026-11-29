import { describe, expect, it } from "@effect/vitest";
import { createClient, make } from "@mighty-board/client";
import { Data, Effect, Fiber, Stream } from "effect";
import { FetchHttpClient } from "effect/http";

import { TestApp, newPerson, serveApp, uniqueChannel } from "./harness.ts";

class FacadeRefusal extends Data.TaggedError("FacadeRefusal")<{
  readonly cause: unknown;
}> {}

const facadeFor = Effect.fnUntraced(function* facadeFor(
  name: string,
  as?: string
) {
  const { token } = yield* newPerson(name);
  const url = yield* serveApp;

  return createClient({ as, token, url });
});

describe("@mighty-board/client", () => {
  it.layer(TestApp.layer, { excludeTestServices: true })(
    "against an in-process server",
    (test) => {
      test.effect("posts, replies and reads a thread through the facade", () =>
        Effect.gen(function* thread() {
          const board = yield* facadeFor("facade", "scribe");
          const channel = yield* uniqueChannel("client");

          const root = yield* Effect.promise(() =>
            board.post(channel, "hello")
          );

          yield* Effect.promise(() => board.reply(root.id, "world"));

          const read = yield* Effect.promise(() => board.thread(root.id));
          const me = yield* Effect.promise(() => board.me());

          expect(read.replies.map((reply) => reply.text)).toEqual(["world"]);
          expect(root.by.profile).toBe("scribe");
          expect(me.display).toBe(`scribe via ${me.actor.principal}`);
        })
      );

      test.effect(
        "runs a task from create to complete, and rejects with a typed error",
        () =>
          Effect.gen(function* tasks() {
            const board = yield* facadeFor("worker");
            const channel = yield* uniqueChannel("tasks");

            const created = yield* Effect.promise(() =>
              board.tasks.create({ channel, text: "ship it" })
            );

            const claimed = yield* Effect.promise(() =>
              board.tasks.claim({ id: created.item.message.id })
            );

            expect(claimed?.item.task.state).toBe("claimed");

            const done = yield* Effect.promise(() =>
              board.tasks.complete(
                created.item.message.id,
                claimed?.claim ?? { epoch: 0, token: "" },
                "ok"
              )
            );

            expect(done.task.state).toBe("completed");

            const refusal = yield* Effect.flip(
              Effect.tryPromise({
                catch: (cause) => new FacadeRefusal({ cause }),
                try: () => board.tasks.claim({ id: created.item.message.id }),
              })
            );

            expect(refusal.cause).toMatchObject({ code: "task_finished" });
          })
      );

      test.effect("waits for a post, and streams events with resume", () =>
        Effect.gen(function* live() {
          const board = yield* facadeFor("watcher");
          const channel = yield* uniqueChannel("watch");

          const head = yield* Effect.promise(() => board.wait({ timeout: 0 }));

          const waiting = yield* Effect.forkChild(
            Effect.promise(() =>
              board.wait({
                after: head.cursor,
                filter: { channel },
                timeout: 10,
              })
            )
          );

          yield* Effect.promise(() => board.post(channel, "one"));

          const woken = yield* Fiber.join(waiting);

          expect(woken.events.map((event) => event.type)).toContain(
            "message.posted"
          );

          yield* Effect.promise(() => board.post(channel, "two"));

          const seen = yield* Stream.fromAsyncIterable(
            board.events({ after: head.cursor, channel }),
            (cause) => cause
          ).pipe(
            Stream.take(3),
            Stream.map((event) => event.type),
            Stream.runCollect,
            Effect.orDie
          );

          expect(seen).toEqual([
            "channel.created",
            "message.posted",
            "message.posted",
          ]);
        })
      );

      test.effect(
        "serves the Effect client with typed operations and link management",
        () =>
          Effect.gen(function* effectClient() {
            const { token } = yield* newPerson("effect");
            const url = yield* serveApp;
            const board = yield* make({ token, url });
            const channel = yield* uniqueChannel("links");

            yield* board.channel_create({ path: channel });

            const link = yield* board.integration_link({
              channel,
              external: "C123",
              provider: "slack",
            });

            const listed = yield* board.integration_list({});
            yield* board.integration_unlink({
              external: "C123",
              provider: "slack",
            });
            const after = yield* board.integration_list({});

            expect(link.external).toBe("C123");
            expect(listed.map((each) => each.external)).toContain("C123");
            expect(after.map((each) => each.external)).not.toContain("C123");
          }).pipe(Effect.provide(FetchHttpClient.layer))
      );
    }
  );
});
