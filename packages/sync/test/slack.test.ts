import { expect, it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import * as TestClock from "effect/testing/TestClock";

import { Challenge } from "../src/challenge.ts";
import { ExternalRef } from "../src/external-ref.ts";
import { markdownToSlack } from "../src/markdown.ts";
import { OutboundMessage } from "../src/outbound-message.ts";
import { makeSlack, slackEndpoint } from "../src/slack.ts";
import join from "./fixtures/slack/channel_join.json" with { type: "json" };
import message from "./fixtures/slack/message.json" with { type: "json" };
import changed from "./fixtures/slack/message_changed.json" with { type: "json" };
import deleted from "./fixtures/slack/message_deleted.json" with { type: "json" };
import otherBot from "./fixtures/slack/other_bot_message.json" with { type: "json" };
import ownBot from "./fixtures/slack/own_bot_message.json" with { type: "json" };
import reactionAdded from "./fixtures/slack/reaction_added.json" with { type: "json" };
import reactionRemoved from "./fixtures/slack/reaction_removed.json" with { type: "json" };
import reply from "./fixtures/slack/thread_reply.json" with { type: "json" };
import verification from "./fixtures/slack/url_verification.json" with { type: "json" };
import { eventsOf, fakePlatform, flipChar, hmac, webhook } from "./support.ts";

const secret = "signing-secret";

const token = "xoxb-very-secret";

const slack = makeSlack({
  botId: "B999",
  botToken: Redacted.make(token),
  botUserId: "U999",
  key: "slack",
  signingSecret: Redacted.make(secret),
});

const nowSeconds = 1_727_000_000;

const signed = (
  body: string,
  seconds = nowSeconds,
  signingSecret = secret
) => ({
  headers: {
    "x-slack-request-timestamp": String(seconds),
    "x-slack-signature": `v0=${hmac(signingSecret, `v0:${seconds}:${body}`)}`,
  },
  rawBody: body,
});

const at = (seconds: number) => TestClock.setTime(seconds * 1000);

it.effect.prop(
  "a body signed with the secret verifies and any single mutated byte fails",
  {
    body: Schema.NonEmptyString,
    index: Schema.Int,
    secret: Schema.NonEmptyString,
  },
  ({ body, index, secret: key }) =>
    Effect.gen(function* check() {
      const provider = makeSlack({
        botToken: Redacted.make(token),
        key: "slack",
        signingSecret: Redacted.make(key),
      });

      yield* at(nowSeconds);
      yield* provider.verify(signed(body, nowSeconds, key));

      const failure = yield* Effect.flip(
        provider.verify({
          ...signed(body, nowSeconds, key),
          rawBody: flipChar(body, Math.abs(index)),
        })
      );

      expect(failure._tag).toBe("SignatureInvalid");
    }),
  { arbitrary: { runs: 60 } }
);

it.effect("rejects missing and malformed signature headers", () =>
  Effect.gen(function* check() {
    yield* at(nowSeconds);
    const missing = yield* Effect.flip(slack.verify(webhook("{}")));

    const malformed = yield* Effect.flip(
      slack.verify(
        webhook("{}", {
          "x-slack-request-timestamp": "soon",
          "x-slack-signature": "v0=00",
        })
      )
    );

    expect(missing).toMatchObject({
      reason: "missing",
    });
    expect(malformed).toMatchObject({
      reason: "malformed",
    });
  })
);

it.effect(
  "rejects a correctly signed request older than five minutes, or from the future",
  () =>
    Effect.gen(function* check() {
      yield* at(nowSeconds + 301);
      const old = yield* Effect.flip(slack.verify(signed("{}")));
      expect(old).toMatchObject({ provider: "slack" });
      yield* at(nowSeconds - 301);
      const early = yield* Effect.flip(slack.verify(signed("{}")));
      expect(early._tag).toBe("StaleTimestamp");
      yield* at(nowSeconds + 299);
      yield* slack.verify(signed("{}"));
    })
);

it.effect(
  "error messages follow the what, why, fix grammar and never carry the secret",
  () =>
    Effect.gen(function* check() {
      yield* at(nowSeconds);

      const failure = yield* Effect.flip(
        slack.verify(signed("{}", nowSeconds, "other"))
      );

      expect(failure.message).toMatch(/\. .*\. Fix: .*`/u);
      expect(failure.message).not.toContain(secret);
    })
);

it.effect("answers url_verification with the challenge", () =>
  Effect.gen(function* check() {
    const result = yield* slack.parse(webhook(verification));
    expect(result).toEqual(
      new Challenge({
        body: verification.challenge,
        contentType: "text/plain",
      })
    );
  })
);

it.effect("maps a channel message to markdown", () =>
  Effect.gen(function* check() {
    const [event, ...rest] = eventsOf(yield* slack.parse(webhook(message)));
    expect(rest).toHaveLength(0);
    expect(event).toMatchObject({
      author: { id: "U111", isBot: false },
      channel: "C0123",
      dedupeId: "Ev001",
      key: "slack",
      kind: "message",
      messageId: "1727000000.000100",
      occurredAt: 1_727_000_000_000,
      provider: "slack",
      text: "**deploy** is [green](https://example.test/run) for @U222",
    });
    expect(event?.thread).toBeUndefined();
  })
);

it.effect("maps a thread reply with its root", () =>
  Effect.gen(function* check() {
    const [event] = eventsOf(yield* slack.parse(webhook(reply)));
    expect(event).toMatchObject({
      kind: "message",
      messageId: "1727000005.000200",
      thread: "1727000000.000100",
    });
    expect(event?.replyToExternal).toMatchObject({
      channel: "C0123",
      message: "1727000000.000100",
    });
  })
);

it.effect(
  "maps message_changed to an edit and message_deleted to a delete",
  () =>
    Effect.gen(function* check() {
      const [edit] = eventsOf(yield* slack.parse(webhook(changed)));
      const [removal] = eventsOf(yield* slack.parse(webhook(deleted)));
      expect(edit).toMatchObject({
        kind: "edit",
        messageId: "1727000005.000200",
        text: "ship it now",
        thread: "1727000000.000100",
      });
      expect(removal).toMatchObject({
        kind: "delete",
        messageId: "1727000005.000200",
        thread: "1727000000.000100",
      });
    })
);

it.effect("maps reactions, including removal", () =>
  Effect.gen(function* check() {
    const [added] = eventsOf(yield* slack.parse(webhook(reactionAdded)));
    const [removed] = eventsOf(yield* slack.parse(webhook(reactionRemoved)));
    expect(added).toMatchObject({
      channel: "C0123",
      emoji: "white_check_mark",
      kind: "reaction",
      messageId: "1727000000.000100",
    });
    expect(added?.reactionRemoved).toBe(false);
    expect(removed?.reactionRemoved).toBe(true);
  })
);

it.effect("ignores our own bot and keeps other bots flagged as bots", () =>
  Effect.gen(function* check() {
    expect(eventsOf(yield* slack.parse(webhook(ownBot)))).toHaveLength(0);
    const [other] = eventsOf(yield* slack.parse(webhook(otherBot)));
    expect(other?.author.isBot).toBe(true);
  })
);

it.effect("reports unsupported and malformed payloads by name", () =>
  Effect.gen(function* check() {
    const unsupported = yield* Effect.flip(slack.parse(webhook(join)));
    const malformed = yield* Effect.flip(slack.parse(webhook("not json")));
    expect(unsupported._tag).toBe("UnsupportedEvent");
    expect(malformed._tag).toBe("MalformedPayload");
  })
);

const target = new ExternalRef({
  channel: "C0123",
  key: "slack",
  provider: "slack",
  thread: "1727000000.000100",
});

it.effect(
  "posts to chat.postMessage with the bearer token, thread and mrkdwn",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({
        body: { channel: "C0123", ok: true, ts: "1727000099.000900" },
        status: 200,
      }));

      const ref = yield* slack
        .deliver(
          new OutboundMessage({
            author: "claude via ada",
            target,
            text: "**done** & [log](https://example.test/l)",
          })
        )
        .pipe(Effect.provide(platform.layer));

      expect(platform.requests).toHaveLength(1);
      const [request] = platform.requests;
      expect(request?.method).toBe("POST");
      expect(request?.url).toBe(slackEndpoint);
      expect(request?.headers.authorization).toBe(`Bearer ${token}`);
      expect(request?.body).toEqual({
        channel: "C0123",
        mrkdwn: true,
        text: "*claude via ada*\n\n*done* &amp; <https://example.test/l|log>",
        thread_ts: "1727000000.000100",
      });
      expect(ref).toMatchObject({
        channel: "C0123",
        key: "slack",
        message: "1727000099.000900",
        thread: "1727000000.000100",
      });
    })
);

it.effect(
  "posts a channel root without thread_ts and names its own ts as the thread",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({
        body: { channel: "C0123", ok: true, ts: "1727000100.000100" },
        status: 200,
      }));

      const ref = yield* slack
        .deliver(
          new OutboundMessage({
            author: "claude via ada",
            target: new ExternalRef({
              channel: "C0123",
              key: "slack",
              provider: "slack",
            }),
            text: "hi",
          })
        )
        .pipe(Effect.provide(platform.layer));

      expect(platform.requests[0]?.body).not.toHaveProperty("thread_ts");
      expect(ref.thread).toBe("1727000100.000100");
    })
);

it.effect("fails with the platform error when Slack says ok false", () =>
  Effect.gen(function* check() {
    const platform = fakePlatform(() => ({
      body: { error: "channel_not_found", ok: false },
      status: 200,
    }));

    const failure = yield* Effect.flip(
      slack
        .deliver(new OutboundMessage({ author: "a", target, text: "x" }))
        .pipe(Effect.provide(platform.layer))
    );

    expect(failure).toMatchObject({
      platformError: "channel_not_found",
      status: 200,
    });
    expect(failure.message).toMatch(/Fix: /u);
    expect(failure.message).not.toContain(token);
  })
);

it.effect("fails on a server error with a non-JSON body", () =>
  Effect.gen(function* check() {
    const platform = fakePlatform(() => ({ body: "bad gateway", status: 502 }));

    const failure = yield* Effect.flip(
      slack
        .deliver(new OutboundMessage({ author: "a", target, text: "x" }))
        .pipe(Effect.provide(platform.layer))
    );

    expect(failure._tag).toBe("DeliveryFailed");
    expect(failure).toMatchObject({ status: 502 });
  })
);

it("formats bold, italics, strike, links and code as mrkdwn", () => {
  expect(markdownToSlack("**b** *i* ~~s~~ `c` [t](https://x.test)")).toBe(
    "*b* _i_ ~s~ `c` <https://x.test|t>"
  );
  expect(markdownToSlack("# Title\n- one\n- two")).toBe(
    "*Title*\n• one\n• two"
  );
  expect(markdownToSlack("```\n<b>&\n```")).toBe("```\n&lt;b&gt;&amp;\n```");
});
