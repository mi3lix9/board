import { expect, it } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";

import { ExternalRef } from "../src/external-ref.ts";
import { OutboundMessage } from "../src/outbound-message.ts";
import {
  makeTelegram,
  setWebhook,
  setWebhookRequest,
  telegramAllowedUpdates,
} from "../src/telegram.ts";
import channelPost from "./fixtures/telegram/channel_post.json" with { type: "json" };
import edited from "./fixtures/telegram/edited_message.json" with { type: "json" };
import topicMessage from "./fixtures/telegram/forum_topic_message.json" with { type: "json" };
import topicReply from "./fixtures/telegram/forum_topic_reply.json" with { type: "json" };
import message from "./fixtures/telegram/message.json" with { type: "json" };
import ownBot from "./fixtures/telegram/own_bot_message.json" with { type: "json" };
import poll from "./fixtures/telegram/poll.json" with { type: "json" };
import reply from "./fixtures/telegram/reply.json" with { type: "json" };
import { eventsOf, fakePlatform, flipChar, webhook } from "./support.ts";
import type { Json } from "./support.ts";

const botToken = "123456:ABC-secret-token";

const secretToken = "hook-secret";

const telegram = makeTelegram({
  botToken: Redacted.make(botToken),
  key: "telegram",
  secretToken: Redacted.make(secretToken),
});

const withSecret = (body: Json, value = secretToken) =>
  webhook(body, { "x-telegram-bot-api-secret-token": value });

it.effect.prop(
  "only the exact secret token verifies",
  { index: Schema.Int, secret: Schema.NonEmptyString },
  ({ index, secret }) =>
    Effect.gen(function* check() {
      const provider = makeTelegram({
        botToken: Redacted.make(botToken),
        key: "telegram",
        secretToken: Redacted.make(secret),
      });

      yield* provider.verify(withSecret({}, secret));

      const failure = yield* Effect.flip(
        provider.verify(withSecret({}, flipChar(secret, Math.abs(index))))
      );

      expect(failure._tag).toBe("SignatureInvalid");

      const truncated = yield* Effect.flip(
        provider.verify(withSecret({}, `${secret}x`))
      );

      expect(truncated._tag).toBe("SignatureInvalid");
    }),
  { arbitrary: { runs: 60 } }
);

it.effect("rejects a missing secret header", () =>
  Effect.gen(function* check() {
    const failure = yield* Effect.flip(telegram.verify(webhook({})));
    expect(failure).toMatchObject({ reason: "missing" });
  })
);

it.effect("maps a chat message with the user's name as author", () =>
  Effect.gen(function* check() {
    const [event] = eventsOf(yield* telegram.parse(webhook(message)));
    expect(event).toMatchObject({
      author: { id: "1001", isBot: false, name: "ada" },
      channel: "-1001234",
      dedupeId: "update:5001",
      kind: "message",
      messageId: "10",
      occurredAt: 1_727_000_000_000,
      text: "hello board",
    });
    expect(event?.thread).toBeUndefined();
  })
);

it.effect("maps a reply to the root of its chain", () =>
  Effect.gen(function* check() {
    const [event] = eventsOf(yield* telegram.parse(webhook(reply)));
    expect(event).toMatchObject({ messageId: "12", thread: "10" });
    expect(event?.replyToExternal).toMatchObject({
      message: "11",
      thread: "10",
    });
  })
);

it.effect(
  "maps forum topics to channels, and replies inside a topic to threads",
  () =>
    Effect.gen(function* check() {
      const [root] = eventsOf(yield* telegram.parse(webhook(topicMessage)));
      const [nested] = eventsOf(yield* telegram.parse(webhook(topicReply)));
      expect(root).toMatchObject({ channel: "-1001234/7", messageId: "22" });
      expect(root?.thread).toBeUndefined();
      expect(nested).toMatchObject({ channel: "-1001234/7", thread: "22" });
    })
);

it.effect("maps edits and channel posts", () =>
  Effect.gen(function* check() {
    const [edit] = eventsOf(yield* telegram.parse(webhook(edited)));
    const [post] = eventsOf(yield* telegram.parse(webhook(channelPost)));
    expect(edit).toMatchObject({
      kind: "edit",
      messageId: "10",
      text: "hello board (edited)",
    });
    expect(post).toMatchObject({
      author: { id: "-1005678", name: "News" },
      channel: "-1005678",
      kind: "message",
    });
  })
);

it.effect("ignores our own bot and reports other updates as unsupported", () =>
  Effect.gen(function* check() {
    expect(eventsOf(yield* telegram.parse(webhook(ownBot)))).toHaveLength(0);
    const failure = yield* Effect.flip(telegram.parse(webhook(poll)));
    expect(failure._tag).toBe("UnsupportedEvent");
  })
);

const topicTarget = new ExternalRef({
  channel: "-1001234/7",
  key: "telegram",
  provider: "telegram",
  thread: "22",
});

it.effect("calls sendMessage with HTML, topic and reply parameters", () =>
  Effect.gen(function* check() {
    const platform = fakePlatform(() => ({
      body: { ok: true, result: { message_id: 77 } },
      status: 200,
    }));

    const ref = yield* telegram
      .deliver(
        new OutboundMessage({
          author: "claude via ada",
          replyTo: new ExternalRef({
            channel: "-1001234/7",
            key: "telegram",
            message: "24",
            provider: "telegram",
            thread: "22",
          }),
          target: topicTarget,
          text: "a < b & **c**",
        })
      )
      .pipe(Effect.provide(platform.layer));

    const [request] = platform.requests;
    expect(request?.method).toBe("POST");
    expect(request?.url).toBe(
      `https://api.telegram.org/bot${botToken}/sendMessage`
    );
    expect(request?.body).toEqual({
      chat_id: -1_001_234,
      message_thread_id: 7,
      parse_mode: "HTML",
      reply_parameters: { message_id: 24 },
      text: "<b>claude via ada</b>\n\na &lt; b &amp; <b>c</b>",
    });
    expect(ref).toMatchObject({
      channel: "-1001234/7",
      message: "77",
      thread: "22",
    });
  })
);

it.effect(
  "replies to the thread root when no explicit reply target is given",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({
        body: { ok: true, result: { message_id: 78 } },
        status: 200,
      }));

      yield* telegram
        .deliver(
          new OutboundMessage({
            author: "a",
            target: new ExternalRef({
              channel: "-1001234",
              key: "telegram",
              provider: "telegram",
              thread: "10",
            }),
            text: "x",
          })
        )
        .pipe(Effect.provide(platform.layer));
      expect(platform.requests[0]?.body).toMatchObject({
        reply_parameters: { message_id: 10 },
      });
      expect(platform.requests[0]?.body).not.toHaveProperty(
        "message_thread_id"
      );
    })
);

it.effect(
  "fails with the platform description and keeps the bot token out of errors",
  () =>
    Effect.gen(function* check() {
      const platform = fakePlatform(() => ({
        body: {
          description: "Bad Request: chat not found",
          error_code: 400,
          ok: false,
        },
        status: 400,
      }));

      const failure = yield* Effect.flip(
        telegram
          .deliver(
            new OutboundMessage({ author: "a", target: topicTarget, text: "x" })
          )
          .pipe(Effect.provide(platform.layer))
      );

      expect(failure).toMatchObject({
        platformError: "Bad Request: chat not found",
        status: 400,
      });
      expect(failure.message).not.toContain(botToken);
    })
);

it("builds the setWebhook call with the url, secret token and allowed updates", () => {
  const request = setWebhookRequest({
    botToken: Redacted.make(botToken),
    secretToken: Redacted.make(secretToken),
    url: "https://board.example.test/api/v1/integrations/telegram/webhook",
  });

  expect(request.method).toBe("POST");
  expect(request.url).toBe(
    `https://api.telegram.org/bot${botToken}/setWebhook`
  );
  expect(telegramAllowedUpdates).toContain("message");
});

it.effect("sends setWebhook through the HTTP client", () =>
  Effect.gen(function* check() {
    const platform = fakePlatform(() => ({
      body: { description: "Webhook was set", ok: true, result: true },
      status: 200,
    }));

    yield* setWebhook({
      botToken: Redacted.make(botToken),
      secretToken: Redacted.make(secretToken),
      url: "https://board.example.test/hook",
    }).pipe(Effect.provide(platform.layer));
    expect(platform.requests[0]?.body).toEqual({
      allowed_updates: telegramAllowedUpdates,
      secret_token: secretToken,
      url: "https://board.example.test/hook",
    });
  })
);
