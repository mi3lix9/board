import { describe, expect, it } from "@effect/vitest";
import { boardContracts } from "@mighty-board/board";
import { Effect, Fiber, Schema } from "effect";

import {
  PUBLIC_URL,
  TestApp,
  bodyOf,
  call,
  framesOf,
  newPerson,
  openEvents,
  readFrames,
  textsOf,
  uniqueChannel,
} from "./harness.ts";

const Message = Schema.Struct({
  by: Schema.Struct({
    principal: Schema.String,
    profile: Schema.optional(Schema.String),
  }),
  id: Schema.String,
  text: Schema.String,
});

const Thread = Schema.Struct({
  replies: Schema.Array(Message),
  root: Message,
});

const Claimed = Schema.Struct({
  claim: Schema.Struct({ epoch: Schema.Int, token: Schema.String }),
  item: Schema.Struct({ message: Message }),
});

const Failure = Schema.Struct({
  error: Schema.Struct({ code: Schema.String, message: Schema.String }),
});

const Me = Schema.Struct({
  actor: Schema.Struct({ principal: Schema.String }),
  display: Schema.String,
});

const Page = Schema.Struct({
  cursor: Schema.String,
  events: Schema.Array(
    Schema.Struct({ seq: Schema.String, type: Schema.String })
  ),
});

const OpenApi = Schema.Struct({
  paths: Schema.Record(Schema.String, Schema.Unknown),
});

describe("HTTP API", () => {
  it.layer(TestApp.layer)("in process", (test) => {
    test.effect("posts, replies and reads a thread", () =>
      Effect.gen(function* thread() {
        const { token } = yield* newPerson("ada");
        const channel = yield* uniqueChannel("thread");

        const posted = yield* call(
          "message_post",
          { channel, text: "root" },
          { token }
        );

        expect(posted.status).toBe(200);

        const root = yield* bodyOf(Message, posted);

        const replied = yield* call(
          "message_reply",
          { text: "answer", to: root.id },
          { token }
        );

        expect(replied.status).toBe(200);

        const read = yield* bodyOf(
          Thread,
          yield* call("message_get", { id: root.id }, { token })
        );

        expect(read.root.text).toBe("root");
        expect(read.replies.map((reply) => reply.text)).toEqual(["answer"]);
      })
    );

    test.effect("lets exactly one of two concurrent claims win", () =>
      Effect.gen(function* race() {
        const { token } = yield* newPerson("racer");
        const channel = yield* uniqueChannel("race");

        const created = yield* call(
          "task_create",
          { channel, text: "do it" },
          { token }
        );

        const task = yield* bodyOf(
          Schema.Struct({ item: Schema.Struct({ message: Message }) }),
          created
        );

        const { id } = task.item.message;

        const [first, second] = yield* Effect.all(
          [
            call("task_claim", { id }, { as: "agent-one", token }),
            call("task_claim", { id }, { as: "agent-two", token }),
          ],
          { concurrency: "unbounded" }
        );

        const statuses = [first.status, second.status].toSorted(
          (left, right) => left - right
        );

        expect(statuses).toEqual([200, 409]);

        const loser = first.status === 409 ? first : second;
        const winner = first.status === 200 ? first : second;

        expect((yield* bodyOf(Failure, loser)).error.code).toBe("task_claimed");
        expect((yield* bodyOf(Claimed, winner)).claim.epoch).toBeGreaterThan(0);
      })
    );

    test.effect("maps engine errors to statuses and codes", () =>
      Effect.gen(function* errors() {
        const { token } = yield* newPerson("errors");

        const missing = yield* call("message_get", { id: "nope" }, { token });
        const cursor = yield* call("board_events", { after: "x1" }, { token });
        const malformed = yield* call("message_post", { text: 1 }, { token });
        const neither = yield* call("task_claim", {}, { token });

        expect([
          missing.status,
          (yield* bodyOf(Failure, missing)).error.code,
        ]).toEqual([404, "message_not_found"]);
        expect([
          cursor.status,
          (yield* bodyOf(Failure, cursor)).error.code,
        ]).toEqual([400, "invalid_cursor"]);
        expect([
          malformed.status,
          (yield* bodyOf(Failure, malformed)).error.code,
        ]).toEqual([400, "invalid_request"]);
        expect([
          neither.status,
          (yield* bodyOf(Failure, neither)).error.code,
        ]).toEqual([400, "invalid_request"]);
      })
    );

    test.effect("answers 401 without a valid token", () =>
      Effect.gen(function* unauthenticated() {
        const none = yield* call("me", {});
        const wrong = yield* call("me", {}, { token: "mbk_wrong" });

        expect(none.status).toBe(401);
        expect((yield* bodyOf(Failure, none)).error.code).toBe(
          "unauthenticated"
        );
        expect(none.headers.get("www-authenticate")).toContain(
          `${PUBLIC_URL}/.well-known/oauth-protected-resource`
        );
        expect(wrong.status).toBe(401);
      })
    );

    test.effect("shows an X-Board-As agent as profile via person", () =>
      Effect.gen(function* profile() {
        const { token } = yield* newPerson("owner");
        const channel = yield* uniqueChannel("profile");

        const message = yield* bodyOf(
          Message,
          yield* call(
            "message_post",
            { channel, text: "hi" },
            { as: "claude", token }
          )
        );

        const me = yield* bodyOf(
          Me,
          yield* call("me", {}, { as: "claude", token })
        );

        expect(message.by.profile).toBe("claude");
        expect(message.by.principal).toBe(me.actor.principal);
        expect(me.display).toBe(`claude via ${me.actor.principal}`);
      })
    );

    test.effect("lists every contract in the OpenAPI document", () =>
      Effect.gen(function* openapi() {
        const app = yield* TestApp;

        const response = yield* app.handle(
          new Request(`${PUBLIC_URL}/api/v1/openapi.json`)
        );

        const document = yield* bodyOf(OpenApi, response);

        expect(
          Object.keys(document.paths).toSorted((left, right) =>
            left.localeCompare(right)
          )
        ).toEqual(
          [
            ...boardContracts.map((contract) => `/api/v1/${contract.name}`),
            "/api/v1/attachments",
            "/api/v1/attachments/{id}",
          ].toSorted((left, right) => left.localeCompare(right))
        );
      })
    );

    test.effect("streams events over SSE and resumes from Last-Event-ID", () =>
      Effect.gen(function* sse() {
        const { token } = yield* newPerson("streamer");
        const channel = yield* uniqueChannel("sse");

        const live = yield* openEvents(`?channel=${channel}`, token);

        expect(live.headers.get("content-type")).toContain("text/event-stream");

        const reading = yield* Effect.forkChild(readFrames(live, 1));

        const first = yield* bodyOf(
          Message,
          yield* call("message_post", { channel, text: "one" }, { token })
        );

        const [frame] = yield* Fiber.join(reading);

        expect(frame?.event).toBe("channel.created");

        yield* call("message_post", { channel, text: "two" }, { token });
        yield* call("message_post", { channel, text: "three" }, { token });

        const resumed = yield* openEvents(`?channel=${channel}`, token, {
          "last-event-id": frame?.id ?? "0",
        });

        const frames = yield* readFrames(resumed, 3);

        const texts = textsOf(frames);

        expect(first.text).toBe("one");
        expect(
          frames.every((each) => BigInt(each.id) > BigInt(frame?.id ?? "0"))
        ).toBe(true);
        expect(texts).toEqual(["one", "two", "three"]);
        expect(framesOf("id: 1\ndata: {}\n\n")).toHaveLength(1);
      })
    );

    test.effect.prop(
      "the SSE stream carries every post in seq order for any post sequence",
      {
        texts: Schema.Array(Schema.Literals(["a", "b", "c", "d"])).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(6)
        ),
      },
      ({ texts }) =>
        Effect.gen(function* ordered() {
          const { token } = yield* newPerson("order");
          const channel = yield* uniqueChannel("order");

          const live = yield* openEvents(`?channel=${channel}`, token);

          const reading = yield* Effect.forkChild(
            readFrames(live, texts.length + 1)
          );

          yield* Effect.forEach(
            texts,
            (text) => call("message_post", { channel, text }, { token }),
            { concurrency: 1 }
          );

          const frames = yield* Fiber.join(reading);
          const seqs = frames.map((frame) => BigInt(frame.id));

          const posted = textsOf(frames);

          expect(seqs).toEqual(
            seqs.toSorted((left, right) => Number(left - right))
          );
          expect(new Set(seqs).size).toBe(seqs.length);
          expect(posted).toEqual(texts);
        }),
      { arbitrary: { runs: 8 } }
    );
  });

  it.layer(TestApp.layer, { excludeTestServices: true })(
    "with a real clock",
    (test) => {
      test.effect("long-polls: returns at a post, and times out empty", () =>
        Effect.gen(function* longPoll() {
          const app = yield* TestApp;
          const { token } = yield* newPerson("poller");
          const channel = yield* uniqueChannel("poll");

          const head = yield* bodyOf(
            Page,
            yield* call("board_events", { limit: 1 }, { token })
          );

          const waiting = yield* Effect.forkChild(
            app.handle(
              new Request(
                `${PUBLIC_URL}/api/v1/events?wait=10&channel=${channel}&after=${head.cursor}`,
                { headers: { authorization: `Bearer ${token}` } }
              )
            )
          );

          yield* call("message_post", { channel, text: "wake" }, { token });

          const woken = yield* bodyOf(Page, yield* Fiber.join(waiting));

          expect(woken.events.map((event) => event.type)).toContain(
            "message.posted"
          );

          const idle = yield* app.handle(
            new Request(
              `${PUBLIC_URL}/api/v1/events?wait=1&channel=quiet-${channel}&after=${woken.cursor}`,
              { headers: { authorization: `Bearer ${token}` } }
            )
          );

          expect((yield* bodyOf(Page, idle)).events).toEqual([]);
        })
      );
    }
  );
});
