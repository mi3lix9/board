import { describe, expect, it } from "@effect/vitest";
import { Board, displayActor, inboundKey } from "@mighty-board/board";
import type { Actor } from "@mighty-board/board";
import { Author } from "@mighty-board/sync/author";
import { InboundEvent } from "@mighty-board/sync/inbound-event";
import { makeSlack } from "@mighty-board/sync/slack";
import {
  Deferred,
  Duration,
  Effect,
  Layer,
  Predicate,
  Redacted,
  Schema,
  Semaphore,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { cryptoLayer } from "../src/crypto.ts";
import {
  encodeInbound,
  inboundConsumer,
  startInboundSync,
} from "../src/integrations/inbound.ts";
import { startOutboundSync } from "../src/integrations/outbound.ts";
import { startWebhookDelivery } from "../src/integrations/webhooks.ts";
import { sqlLog } from "./harness.ts";

const ada: Actor = { principal: "ada" };

const layer = Board.layer().pipe(
  Layer.provide(sqlLog()),
  Layer.provideMerge(cryptoLayer)
);

const PLATFORM_TS = "1727000500.000001";

const respond = (
  request: Parameters<Parameters<typeof HttpClient.make>[0]>[0],
  status: number,
  body: Schema.Json
) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(request, Response.json(body, { status }))
  );

const suffix = Effect.gen(function* freshSuffix() {
  const random = yield* SecureRandom.SecureRandom;

  return (yield* random.ulid).toLowerCase();
});

interface Draft {
  readonly authorId?: string;
  readonly bot?: boolean;
  readonly channel: string;
  readonly id: string;
  readonly key: string;
  readonly text: string;
}

const inboundMessage = (draft: Draft) =>
  new InboundEvent({
    author: new Author({
      id: draft.authorId ?? "U123",
      isBot: draft.bot ?? false,
      name: "Ada Lovelace",
    }),
    channel: draft.channel,
    dedupeId: draft.id,
    key: draft.key,
    kind: "message",
    messageId: draft.id,
    occurredAt: 1_727_000_000_000,
    provider: draft.key.startsWith("telegram") ? "telegram" : "slack",
    text: draft.text,
  });

const store = (event: InboundEvent) =>
  Effect.gen(function* storeEvent() {
    const board = yield* Board;
    const payload = yield* encodeInbound(event).pipe(Effect.orDie);

    return yield* board.inboundReceive({
      dedupeId: event.dedupeId,
      key: event.key,
      payload,
    });
  });

const textsFrom = (key: string) =>
  Effect.gen(function* collect() {
    const board = yield* Board;

    return yield* board.inspect((state) =>
      [...state.messages.values()].flatMap((message) =>
        message.origin === key ? [message.text] : []
      )
    );
  });

const linkTo = (key: string, channel: string, external: string) =>
  Effect.gen(function* link() {
    const board = yield* Board;

    yield* board.integrationLink(ada, { channel, external, provider: key });
  });

const slackProvider = (key: string) =>
  makeSlack({
    botToken: Redacted.make("xoxb-token"),
    key,
    signingSecret: Redacted.make("secret"),
  });

describe("inbound events are durable before they are acknowledged", () => {
  it.layer(layer)("restarts", (test) => {
    test.effect(
      "a worker stopped mid-queue loses nothing and duplicates nothing when restarted",
      () =>
        Effect.gen(function* restarted() {
          const board = yield* Board;
          const id = yield* suffix;
          const key = `slack-${id}`;
          const channel = `restart-${id}`;

          yield* linkTo(key, channel, "C-R");

          const events = ["one", "two", "three"].map((text) =>
            inboundMessage({ channel: "C-R", id: `${id}-${text}`, key, text })
          );

          const blocked = yield* Semaphore.make(1);
          yield* Semaphore.take(blocked, 1);

          yield* Effect.scoped(
            Effect.gen(function* firstRun() {
              yield* startInboundSync({ board, key, lock: blocked });

              for (const event of events) {
                expect(yield* store(event)).toBe(true);
              }
            })
          );

          expect(yield* textsFrom(key)).toEqual([]);

          const second = yield* Semaphore.make(1);

          yield* Effect.scoped(
            Effect.gen(function* secondRun() {
              const worker = yield* startInboundSync({
                board,
                key,
                lock: second,
              });

              yield* worker.caughtUp;
            })
          );

          expect(yield* textsFrom(key)).toEqual(["one", "two", "three"]);

          for (const event of events) {
            expect(yield* store(event)).toBe(false);
          }

          yield* Effect.scoped(
            Effect.gen(function* thirdRun() {
              const worker = yield* startInboundSync({
                board,
                key,
                lock: second,
              });

              yield* worker.caughtUp;
            })
          );

          expect(yield* textsFrom(key)).toEqual(["one", "two", "three"]);

          const cursor = yield* board.inspect(
            (state) => state.cursors.get(inboundConsumer(key)) ?? 0n
          );

          const head = yield* board.inspect((state) => state.head);

          expect(cursor).toBeGreaterThan(0n);
          expect(cursor).toBeLessThanOrEqual(head);

          const remembered = yield* board.inspect((state) =>
            events.every((event) =>
              state.inbound.has(inboundKey(key, event.dedupeId))
            )
          );

          expect(remembered).toBe(true);
        })
    );
  });
});

describe("platform authors are attributed to the platform user", () => {
  it.layer(layer)("posts", (test) => {
    test.effect.prop(
      "any platform user shows as `<key>:<id> via <key>`, with the display name kept",
      {
        id: Schema.String.check(Schema.isPattern(/^[A-Z0-9]{3,12}$/u)),
      },
      ({ id }) =>
        Effect.gen(function* attributed() {
          const board = yield* Board;
          const run = yield* suffix;
          const key = `slack-${run}`;
          const lock = yield* Semaphore.make(1);

          yield* linkTo(key, `attr-${run}`, "C-A");

          yield* Effect.scoped(
            Effect.gen(function* work() {
              const worker = yield* startInboundSync({ board, key, lock });

              yield* store(
                inboundMessage({
                  authorId: id,
                  channel: "C-A",
                  id: run,
                  key,
                  text: "who am I",
                })
              );

              yield* worker.caughtUp;
            })
          );

          const posted = yield* board.inspect((state) =>
            [...state.messages.values()].filter(
              (message) => message.origin === key
            )
          );

          expect(posted).toHaveLength(1);
          expect(posted[0]?.by).toEqual({
            principal: key,
            profile: `${key}:${id}`,
          });
          expect(displayActor(posted[0]?.by ?? ada)).toBe(
            `${key}:${id} via ${key}`
          );
          expect(posted[0]?.labels.get("sync.author")).toBe("Ada Lovelace");
        })
    );
  });
});

describe("echo prevention holds at every interleaving", () => {
  it.layer(layer)("outbound against its own echo", (test) => {
    test.effect.prop(
      "an echo arriving before, during or after the delivery is recorded never posts again",
      {
        spins: Schema.Int.check(Schema.isBetween({ maximum: 25, minimum: 0 })),
        when: Schema.Literals(["during", "right-after", "settled"]),
      },
      ({ spins, when }) =>
        Effect.gen(function* interleaved() {
          const board = yield* Board;
          const run = yield* suffix;
          const key = `slack-${run}`;
          const channel = `echo-${run}`;
          const lock = yield* Semaphore.make(1);
          const inFlight = yield* Deferred.make<boolean>();
          const gate = yield* Deferred.make<boolean>();
          let sent = 0;

          const http = HttpClient.make((request) =>
            Effect.gen(function* platform() {
              sent += 1;
              yield* Deferred.succeed(inFlight, true);
              yield* Deferred.await(gate);

              return yield* respond(request, 200, {
                channel: "C-E",
                ok: true,
                ts: PLATFORM_TS,
              });
            })
          );

          yield* linkTo(key, channel, "C-E");

          const echo = inboundMessage({
            bot: true,
            channel: "C-E",
            id: PLATFORM_TS,
            key,
            text: "from the board",
          });

          yield* Effect.scoped(
            Effect.gen(function* work() {
              const outbound = yield* startOutboundSync({
                backoff: Duration.millis(1),
                board,
                http,
                locks: new Map([[key, lock]]),
                providers: new Map([[key, slackProvider(key)]]),
                retries: 0,
              });

              const inbound = yield* startInboundSync({ board, key, lock });

              yield* board.post(ada, { channel, text: "from the board" });
              yield* Deferred.await(inFlight);

              const spin = Effect.forEach(
                Array.from({ length: spins }),
                () => Effect.yieldNow,
                { discard: true }
              );

              if (when === "during") {
                yield* store(echo);
                yield* spin;
                yield* Deferred.succeed(gate, true);
              } else if (when === "right-after") {
                yield* Deferred.succeed(gate, true);
                yield* spin;
                yield* store(echo);
              } else {
                yield* Deferred.succeed(gate, true);
                yield* outbound.caughtUp;
                yield* store(echo);
              }

              yield* outbound.caughtUp;
              yield* inbound.caughtUp;
            })
          );

          const inChannel = yield* board.inspect((state) =>
            [...state.messages.values()].filter(
              (message) => message.channel === channel
            )
          );

          expect(inChannel).toHaveLength(1);
          expect(inChannel[0]?.text).toBe("from the board");
          expect(sent).toBe(1);
        })
    );
  });
});

describe("one slow platform does not block another", () => {
  it.layer(layer, { excludeTestServices: true })("providers", (test) => {
    test.effect(
      "a Slack outage that hangs delivery does not delay Telegram inbound",
      () =>
        Effect.gen(function* isolated() {
          const board = yield* Board;
          const run = yield* suffix;
          const slackKey = `slack-${run}`;
          const telegramKey = `telegram-${run}`;
          const slackLock = yield* Semaphore.make(1);
          const telegramLock = yield* Semaphore.make(1);
          const hung = yield* Deferred.make<boolean>();

          const http = HttpClient.make(() =>
            Deferred.succeed(hung, true).pipe(Effect.andThen(Effect.never))
          );

          yield* linkTo(slackKey, `out-slack-${run}`, "C-S");
          yield* linkTo(telegramKey, `out-telegram-${run}`, "-100");

          yield* Effect.scoped(
            Effect.gen(function* work() {
              yield* startOutboundSync({
                backoff: Duration.millis(1),
                board,
                http,
                locks: new Map([[slackKey, slackLock]]),
                providers: new Map([[slackKey, slackProvider(slackKey)]]),
                retries: 0,
              });

              const slackInbound = yield* startInboundSync({
                board,
                key: slackKey,
                lock: slackLock,
              });

              const telegramInbound = yield* startInboundSync({
                board,
                key: telegramKey,
                lock: telegramLock,
              });

              yield* board.post(ada, {
                channel: `out-slack-${run}`,
                text: "stuck behind a dead Slack",
              });

              yield* Deferred.await(hung);

              yield* store(
                inboundMessage({
                  channel: "C-S",
                  id: "s1",
                  key: slackKey,
                  text: "slack side",
                })
              );

              yield* store(
                inboundMessage({
                  channel: "-100",
                  id: "t1",
                  key: telegramKey,
                  text: "telegram side",
                })
              );

              yield* telegramInbound.caughtUp.pipe(
                Effect.timeout(Duration.seconds(5))
              );

              expect(yield* textsFrom(telegramKey)).toEqual(["telegram side"]);
              expect(yield* textsFrom(slackKey)).toEqual([]);

              const stillWaiting = yield* slackInbound.caughtUp.pipe(
                Effect.timeout(Duration.millis(50)),
                Effect.flip
              );

              expect(Predicate.isTagged(stillWaiting, "TimeoutError")).toBe(
                true
              );
            })
          );
        })
    );

    test.effect(
      "inbound runs while outbound waits between retries, because the lock is not held across them",
      () =>
        Effect.gen(function* retrying() {
          const board = yield* Board;
          const run = yield* suffix;
          const key = `slack-${run}`;
          const lock = yield* Semaphore.make(1);
          const failed = yield* Deferred.make<boolean>();
          let attempts = 0;

          const http = HttpClient.make((request) =>
            Effect.suspend(() => {
              attempts += 1;

              return Deferred.succeed(failed, true).pipe(
                Effect.andThen(
                  respond(request, 500, { error: "boom", ok: false })
                )
              );
            })
          );

          yield* linkTo(key, `retry-${run}`, "C-RT");

          yield* Effect.scoped(
            Effect.gen(function* work() {
              yield* startOutboundSync({
                backoff: Duration.seconds(30),
                board,
                http,
                locks: new Map([[key, lock]]),
                providers: new Map([[key, slackProvider(key)]]),
                retries: 3,
              });

              const inbound = yield* startInboundSync({ board, key, lock });

              yield* board.post(ada, {
                channel: `retry-${run}`,
                text: "will fail",
              });

              yield* Deferred.await(failed);

              yield* store(
                inboundMessage({
                  channel: "C-RT",
                  id: "r1",
                  key,
                  text: "arrives mid-backoff",
                })
              );

              yield* inbound.caughtUp.pipe(Effect.timeout(Duration.seconds(5)));

              expect(yield* textsFrom(key)).toEqual(["arrives mid-backoff"]);
              expect(attempts).toBe(1);
            })
          );
        })
    );
  });
});

describe("one dead webhook does not delay another", () => {
  it.layer(layer, { excludeTestServices: true })("webhooks", (test) => {
    test.effect(
      "a hanging endpoint delays only itself, and a deleted webhook stops receiving",
      () =>
        Effect.gen(function* independent() {
          const board = yield* Board;
          const run = yield* suffix;
          const channel = `hooks-${run}`;
          const dead = `https://dead.example.test/${run}`;
          const live = `https://live.example.test/${run}`;
          const deadBodies: string[] = [];
          const liveBodies: string[] = [];
          const firstSeen = yield* Deferred.make<boolean>();
          const secondSeen = yield* Deferred.make<boolean>();

          const http = HttpClient.make((request) => {
            const body = Predicate.isTagged(request.body, "Uint8Array")
              ? new TextDecoder().decode(request.body.body)
              : "";

            if (request.url === dead) {
              deadBodies.push(body);

              return Effect.never;
            }

            liveBodies.push(body);

            return Effect.gen(function* answer() {
              if (body.includes('"first"')) {
                yield* Deferred.succeed(firstSeen, true);
              }

              if (body.includes('"second"')) {
                yield* Deferred.succeed(secondSeen, true);
              }

              return yield* respond(request, 200, {});
            });
          });

          const slow = yield* board.webhookCreate(ada, { url: dead });

          yield* Effect.scoped(
            Effect.gen(function* work() {
              yield* startWebhookDelivery({
                backoff: Duration.seconds(30),
                board,
                http,
                retries: 3,
              });

              yield* board.webhookCreate(ada, { url: live });
              yield* board.post(ada, { channel, text: "first" });

              yield* Deferred.await(firstSeen).pipe(
                Effect.timeout(Duration.seconds(5))
              );

              expect(deadBodies).toHaveLength(1);
              expect(liveBodies.some((body) => body.includes("first"))).toBe(
                true
              );

              yield* board.webhookDelete(ada, { id: slow.id });
              yield* board.post(ada, { channel, text: "second" });
              yield* Deferred.await(secondSeen).pipe(
                Effect.timeout(Duration.seconds(5))
              );

              expect(deadBodies).toHaveLength(1);
              expect(liveBodies.some((body) => body.includes("second"))).toBe(
                true
              );
            })
          );
        })
    );
  });
});
