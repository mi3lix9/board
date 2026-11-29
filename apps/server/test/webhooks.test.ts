import { describe, expect, it } from "@effect/vitest";
import { Board, BoardLog } from "@mighty-board/board";
import type { Actor } from "@mighty-board/board";
import { verifyWebhook } from "@mighty-board/client";
import { makeSlack } from "@mighty-board/sync/slack";
import { Duration, Effect, Layer, Redacted, Schema, Semaphore } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HttpClient from "effect/http/HttpClient";

import { cryptoLayer } from "../src/crypto.ts";
import { startOutboundSync } from "../src/integrations/outbound.ts";
import { noIntegrations } from "../src/integrations/settings.ts";
import type { IntegrationSettings } from "../src/integrations/settings.ts";
import { Sync } from "../src/integrations/sync.ts";
import { startWebhookDelivery } from "../src/integrations/webhooks.ts";
import {
  PUBLIC_URL,
  TestApp,
  bodyOf,
  call,
  newPerson,
  uniqueChannel,
} from "./harness.ts";
import { fakePlatform } from "./platform.ts";
import type { Recorded } from "./platform.ts";

const script = new Map<string, number[]>();

const platform = fakePlatform((request) => ({
  body: {},
  status: script.get(request.url)?.shift() ?? 200,
}));

const settings: IntegrationSettings = {
  ...noIntegrations(PUBLIC_URL),
  webhookBackoff: Duration.millis(2),
  webhookRetries: 3,
};

const Created = Schema.Struct({ id: Schema.String, secret: Schema.String });

const Listed = Schema.Array(
  Schema.Struct({ id: Schema.String, url: Schema.String })
);

const Delivered = Schema.fromJsonString(
  Schema.Struct({ text: Schema.optional(Schema.String), type: Schema.String })
);

const hookUrl = Effect.gen(function* freshUrl() {
  const random = yield* SecureRandom.SecureRandom;

  return `https://hooks.example.test/${(yield* random.ulid).toLowerCase()}`;
});

const to = (url: string): readonly Recorded[] =>
  platform.requests.filter((request) => request.url === url);

const settle = Effect.flatMap(Effect.service(Sync), (sync) => sync.settled);

const register = (token: string, url: string, filter: Schema.Json = {}) =>
  call("webhook_create", { filter, url }, { token }).pipe(
    Effect.flatMap((response) => bodyOf(Created, response))
  );

describe("outbound app webhooks", () => {
  it.layer(TestApp.layerWith(settings, platform.layer), {
    excludeTestServices: true,
  })("through the API", (test) => {
    test.effect(
      "delivers a matching post once, signed so verifyWebhook accepts it, and ignores a non-matching post",
      () =>
        Effect.gen(function* matching() {
          const { token } = yield* newPerson("hooker");
          const channel = yield* uniqueChannel("hook");
          const other = yield* uniqueChannel("other");
          const url = yield* hookUrl;

          const created = yield* register(token, url, {
            channel,
            types: ["message.posted"],
          });

          const listed = yield* bodyOf(
            Listed,
            yield* call("webhook_list", {}, { token })
          );

          expect(listed.map((entry) => entry.id)).toContain(created.id);
          expect(JSON.stringify(listed)).not.toContain(created.secret);

          yield* call(
            "message_post",
            { channel: other, text: "elsewhere" },
            { token }
          );
          yield* call(
            "message_post",
            { channel, text: "for the hook" },
            { token }
          );
          yield* settle;

          const received = to(url);

          expect(received).toHaveLength(1);

          const [delivery] = received;
          const body = delivery?.body ?? "";
          const decoded = yield* Schema.decodeEffect(Delivered)(body);

          expect(decoded).toEqual({
            text: "for the hook",
            type: "message.posted",
          });
          expect(delivery?.headers["x-mighty-board-event"]).toBe(
            "message.posted"
          );
          expect(delivery?.headers["x-mighty-board-delivery"]).toMatch(
            /^[0-9a-f-]{36}$/u
          );
          expect(
            yield* Effect.promise(() =>
              verifyWebhook(
                created.secret,
                body,
                delivery?.headers["x-mighty-board-signature"]
              )
            )
          ).toBe(true);
          expect(
            yield* Effect.promise(() =>
              verifyWebhook(
                created.secret,
                `${body} `,
                delivery?.headers["x-mighty-board-signature"]
              )
            )
          ).toBe(false);
        })
    );

    test.effect("retries after a 500 and delivers once after the 200", () =>
      Effect.gen(function* retried() {
        const { token } = yield* newPerson("retrier");
        const channel = yield* uniqueChannel("retry");
        const url = yield* hookUrl;

        script.set(url, [500, 200]);
        yield* register(token, url, { channel, types: ["message.posted"] });
        yield* call(
          "message_post",
          { channel, text: "flaky receiver" },
          { token }
        );
        yield* settle;

        const received = to(url);

        expect(received).toHaveLength(2);
        expect(received[0]?.headers["x-mighty-board-delivery"]).toBe(
          received[1]?.headers["x-mighty-board-delivery"]
        );

        yield* call("message_post", { channel, text: "next" }, { token });
        yield* settle;

        expect(to(url)).toHaveLength(3);
      })
    );

    test.effect(
      "gives up after the bounded retries and still moves on to the next event",
      () =>
        Effect.gen(function* abandoned() {
          const { token } = yield* newPerson("abandoner");
          const channel = yield* uniqueChannel("giveup");
          const url = yield* hookUrl;

          script.set(url, [500, 500, 500, 500]);
          yield* register(token, url, { channel, types: ["message.posted"] });
          yield* call("message_post", { channel, text: "lost" }, { token });
          yield* settle;

          expect(to(url)).toHaveLength(4);

          yield* call("message_post", { channel, text: "found" }, { token });
          yield* settle;

          expect(to(url)).toHaveLength(5);
          expect(to(url)[4]?.body).toContain("found");
        })
    );

    test.effect("filters by type and label, and delete stops deliveries", () =>
      Effect.gen(function* filtered() {
        const { token } = yield* newPerson("filterer");
        const channel = yield* uniqueChannel("filtered");
        const url = yield* hookUrl;

        const created = yield* register(token, url, {
          channel,
          labels: { env: "prod" },
          types: ["message.posted"],
        });

        yield* call("message_post", { channel, text: "no label" }, { token });
        yield* call(
          "message_post",
          { channel, labels: { env: "prod" }, text: "labeled" },
          { token }
        );
        yield* settle;

        expect(to(url)).toHaveLength(1);
        expect(to(url)[0]?.body).toContain("labeled");

        const removed = yield* call(
          "webhook_delete",
          { id: created.id },
          { token }
        );

        expect(removed.status).toBe(200);

        yield* call(
          "message_post",
          { channel, labels: { env: "prod" }, text: "after delete" },
          { token }
        );
        yield* settle;

        expect(to(url)).toHaveLength(1);
      })
    );

    test.effect("refuses another person's delete and a bad url", () =>
      Effect.gen(function* guarded() {
        const owner = yield* newPerson("owner");
        const stranger = yield* newPerson("stranger");
        const created = yield* register(owner.token, yield* hookUrl);

        const refused = yield* call(
          "webhook_delete",
          { id: created.id },
          { token: stranger.token }
        );

        const bad = yield* call(
          "webhook_create",
          { url: "ftp://nope" },
          { token: owner.token }
        );

        expect(refused.status).toBe(403);
        expect(bad.status).toBe(400);
      })
    );
  });
});

const ada: Actor = { principal: "ada" };

const restartLayer = Board.layer().pipe(
  Layer.provide(BoardLog.memory),
  Layer.provideMerge(cryptoLayer)
);

describe("restarts resume from the stored cursor", () => {
  it.layer(restartLayer)("workers", (test) => {
    test.effect(
      "a new webhook worker delivers only what the old one did not",
      () =>
        Effect.gen(function* resumed() {
          const board = yield* Board;
          const fake = fakePlatform(() => ({ body: {}, status: 200 }));

          const http = yield* HttpClient.HttpClient.pipe(
            Effect.provide(fake.layer)
          );

          const options = {
            backoff: Duration.millis(1),
            board,
            http,
            retries: 1,
          };

          yield* board.webhookCreate(ada, {
            url: "https://hooks.example.test/resume",
          });

          yield* Effect.scoped(
            Effect.gen(function* first() {
              const worker = yield* startWebhookDelivery(options);

              yield* board.post(ada, { channel: "resume", text: "one" });
              yield* worker.caughtUp;
            })
          );

          yield* board.post(ada, { channel: "resume", text: "two" });

          yield* Effect.scoped(
            Effect.gen(function* second() {
              const worker = yield* startWebhookDelivery(options);

              yield* worker.caughtUp;
            })
          );

          // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
          const decoded = yield* Effect.forEach(fake.requests, (request) =>
            Schema.decodeEffect(Delivered)(request.body ?? "")
          );

          const texts = decoded.map((entry) => entry.text);

          expect(texts.filter((text) => text !== undefined)).toEqual([
            "one",
            "two",
          ]);
        })
    );

    test.effect(
      "matches label filters at each event's time and never sends private uploads",
      () =>
        Effect.gen(function* eventTime() {
          const board = yield* Board;
          const fake = fakePlatform(() => ({ body: {}, status: 200 }));

          const http = yield* HttpClient.HttpClient.pipe(
            Effect.provide(fake.layer)
          );

          const labeledUrl = "https://hooks.example.test/labeled";
          const uploadsUrl = "https://hooks.example.test/uploads";

          yield* board.webhookCreate(ada, {
            filter: { labels: { env: "prod" } },
            url: labeledUrl,
          });
          yield* board.webhookCreate(ada, {
            filter: { types: ["attachment.uploaded"] },
            url: uploadsUrl,
          });

          const posted = yield* board.post(ada, {
            channel: "event-time",
            labels: { env: "prod" },
            text: "labeled then unset",
          });

          yield* board.label(ada, { id: posted.id, unset: ["env"] });
          yield* board.post(ada, { channel: "event-time", text: "plain" });
          yield* board.attachmentRecord(ada, {
            id: "AAAAAAAAAAAAAAAAAAAAAA",
            mediaType: "text/plain",
            name: "secret.txt",
            size: 3,
          });

          yield* Effect.scoped(
            Effect.gen(function* lagging() {
              const worker = yield* startWebhookDelivery({
                backoff: Duration.millis(1),
                board,
                http,
                retries: 1,
              });

              yield* worker.caughtUp;
            })
          );

          const sentTo = (url: string) =>
            // oxlint-disable-next-line unicorn/no-array-method-this-argument -- `Effect.forEach` is not `Array#forEach`; its second argument is the effectful mapper.
            Effect.forEach(
              fake.requests.filter((request) => request.url === url),
              (request) => Schema.decodeEffect(Delivered)(request.body ?? "")
            );

          const labeled = yield* sentTo(labeledUrl);
          const uploads = yield* sentTo(uploadsUrl);

          expect(
            labeled
              .filter((entry) => entry.type === "message.posted")
              .map((entry) => entry.text)
          ).toEqual(["labeled then unset"]);
          expect(uploads).toEqual([]);
        })
    );

    test.effect(
      "a new outbound worker delivers only what the old one did not",
      () =>
        Effect.gen(function* resumed() {
          const board = yield* Board;

          const fake = fakePlatform(() => ({
            body: { channel: "C1", ok: true, ts: "1727000500.000001" },
            status: 200,
          }));

          const http = yield* HttpClient.HttpClient.pipe(
            Effect.provide(fake.layer)
          );

          const locks = new Map([["slack", yield* Semaphore.make(1)]]);

          const provider = makeSlack({
            botToken: Redacted.make("xoxb-token"),
            key: "slack",
            signingSecret: Redacted.make("s"),
          });

          const options = {
            backoff: Duration.millis(1),
            board,
            http,
            locks,
            providers: new Map([["slack", provider]]),
            retries: 1,
          };

          yield* board.integrationLink(ada, {
            channel: "relay",
            external: "C1",
            provider: "slack",
          });

          yield* Effect.scoped(
            Effect.gen(function* first() {
              const worker = yield* startOutboundSync(options);

              yield* board.post(ada, { channel: "relay", text: "one" });
              yield* worker.caughtUp;
            })
          );

          yield* board.post(ada, { channel: "relay", text: "two" });

          yield* Effect.scoped(
            Effect.gen(function* second() {
              const worker = yield* startOutboundSync(options);

              yield* worker.caughtUp;
            })
          );

          const sent = fake.requests.map((request) =>
            JSON.stringify(request.json)
          );

          expect(sent).toHaveLength(2);
          expect(sent[0]).toContain("one");
          expect(sent[1]).toContain("two");
        })
    );
  });
});
