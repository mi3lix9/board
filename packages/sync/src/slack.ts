import { Clock, Context, Effect, Layer, Redacted, Schema } from "effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { Author } from "./author.ts";
import { Challenge } from "./challenge.ts";
import { constantTimeEqual, headerValue, hmacHex } from "./crypto.ts";
import { DeliveryFailed } from "./delivery-failed.ts";
import { ExternalRef } from "./external-ref.ts";
import { decodeReply, excerpt, send } from "./http.ts";
import { InboundEvent } from "./inbound-event.ts";
import type { EventKind } from "./inbound-event.ts";
import { markdownToSlack, slackToMarkdown } from "./markdown.ts";
import { attributed } from "./outbound-message.ts";
import type { OutboundMessage } from "./outbound-message.ts";
import {
  decodePayload,
  optionalValue,
  providerKey,
  requiredSecret,
} from "./payload.ts";
import type { Provider, WebhookRequest } from "./provider.ts";
import { SignatureInvalid } from "./signature-invalid.ts";
import { StaleTimestamp } from "./stale-timestamp.ts";
import { UnsupportedEvent } from "./unsupported-event.ts";

export interface SlackConfig {
  readonly key: string;
  readonly signingSecret: Redacted.Redacted;
  readonly botToken: Redacted.Redacted;
  readonly botUserId?: string | undefined;
  readonly botId?: string | undefined;
  readonly maxAgeSeconds?: number | undefined;
}

export const slackEndpoint = "https://slack.com/api/chat.postMessage";

const maxAgeDefault = 300;

const SlackMessage = Schema.Struct({
  bot_id: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  thread_ts: Schema.optional(Schema.String),
  ts: Schema.String,
  user: Schema.optional(Schema.String),
});

const SlackEvent = Schema.Struct({
  bot_id: Schema.optional(Schema.String),
  channel: Schema.optional(Schema.String),
  deleted_ts: Schema.optional(Schema.String),
  event_ts: Schema.optional(Schema.String),
  item: Schema.optional(
    Schema.Struct({
      channel: Schema.String,
      ts: Schema.String,
      type: Schema.String,
    })
  ),
  message: Schema.optional(SlackMessage),
  previous_message: Schema.optional(SlackMessage),
  reaction: Schema.optional(Schema.String),
  subtype: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  thread_ts: Schema.optional(Schema.String),
  ts: Schema.optional(Schema.String),
  type: Schema.String,
  user: Schema.optional(Schema.String),
});

type SlackEventType = typeof SlackEvent.Type;

const SlackEnvelope = Schema.Struct({
  challenge: Schema.optional(Schema.String),
  event: Schema.optional(SlackEvent),
  event_id: Schema.optional(Schema.String),
  type: Schema.String,
});

const PostReply = Schema.Struct({
  channel: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  ok: Schema.Boolean,
  ts: Schema.optional(Schema.String),
});

interface Draft {
  readonly kind: EventKind;
  readonly channel: string;
  readonly ts: string;
  readonly threadTs: string | undefined;
  readonly user: string | undefined;
  readonly botId: string | undefined;
  readonly text: string;
  readonly at: string;
}

const plainSubtypes: ReadonlySet<string | undefined> = new Set([
  undefined,
  "thread_broadcast",
  "bot_message",
]);

const toMillis = (ts: string) => Math.round(Number(ts) * 1000);

const threadOf = (ts: string, threadTs: string | undefined) =>
  threadTs !== undefined && threadTs !== ts ? threadTs : undefined;

const author = (user: string | undefined, botId?: string) =>
  new Author({
    id: user ?? botId ?? "unknown",
    isBot: botId !== undefined,
    name: user ?? botId ?? "unknown",
  });

const changedDraft = (
  channel: string,
  event: SlackEventType
): Draft | undefined => {
  const inner = event.message;

  return inner === undefined
    ? undefined
    : {
        at: event.ts ?? inner.ts,
        botId: inner.bot_id,
        channel,
        kind: "edit",
        text: inner.text ?? "",
        threadTs: inner.thread_ts,
        ts: inner.ts,
        user: inner.user,
      };
};

const deletedDraft = (
  channel: string,
  event: SlackEventType
): Draft | undefined => {
  const previous = event.previous_message;

  return event.deleted_ts === undefined
    ? undefined
    : {
        at: event.ts ?? event.deleted_ts,
        botId: previous?.bot_id,
        channel,
        kind: "delete",
        text: "",
        threadTs: previous?.thread_ts,
        ts: event.deleted_ts,
        user: previous?.user,
      };
};

const plainDraft = (
  channel: string,
  event: SlackEventType
): Draft | undefined =>
  event.ts === undefined
    ? undefined
    : {
        at: event.ts,
        botId: event.bot_id,
        channel,
        kind: "message",
        text: event.text ?? "",
        threadTs: event.thread_ts,
        ts: event.ts,
        user: event.user,
      };

const draftOf = (event: SlackEventType): Draft | undefined => {
  if (event.channel === undefined) {
    return undefined;
  }

  if (event.subtype === "message_changed") {
    return changedDraft(event.channel, event);
  }

  if (event.subtype === "message_deleted") {
    return deletedDraft(event.channel, event);
  }

  return plainSubtypes.has(event.subtype)
    ? plainDraft(event.channel, event)
    : undefined;
};

export const makeSlack = (config: SlackConfig): Provider => {
  const { key } = config;
  const maxAge = config.maxAgeSeconds ?? maxAgeDefault;

  const isSelf = (user: string | undefined, botId?: string) =>
    (config.botUserId !== undefined && user === config.botUserId) ||
    (config.botId !== undefined && botId === config.botId);

  const verify = Effect.fn("Slack.verify")(function* verify(
    request: WebhookRequest
  ) {
    const timestamp = headerValue(request.headers, "x-slack-request-timestamp");
    const signature = headerValue(request.headers, "x-slack-signature");

    if (timestamp === undefined || signature === undefined) {
      return yield* new SignatureInvalid({
        provider: "slack",
        reason: "missing",
      });
    }

    const seconds = Number(timestamp);

    if (!Number.isFinite(seconds)) {
      return yield* new SignatureInvalid({
        provider: "slack",
        reason: "malformed",
      });
    }

    const now = yield* Clock.currentTimeMillis;
    const age = Math.round(Math.abs(now / 1000 - seconds));

    if (age > maxAge) {
      return yield* new StaleTimestamp({
        ageSeconds: age,
        maxAgeSeconds: maxAge,
        provider: "slack",
      });
    }

    const expected = `v0=${yield* hmacHex(
      Redacted.value(config.signingSecret),
      `v0:${timestamp}:${request.rawBody}`
    )}`;

    return yield* constantTimeEqual(expected, signature)
      ? Effect.void
      : Effect.fail(
          new SignatureInvalid({ provider: "slack", reason: "mismatch" })
        );
  });

  const messageEvents = (
    event: SlackEventType,
    dedupeId: string
  ): readonly InboundEvent[] | undefined => {
    const draft = draftOf(event);

    if (draft === undefined) {
      return undefined;
    }

    if (isSelf(draft.user, draft.botId)) {
      return [];
    }

    const thread = threadOf(draft.ts, draft.threadTs);

    return [
      new InboundEvent({
        author: author(draft.user, draft.botId),
        channel: draft.channel,
        dedupeId,
        key,
        kind: draft.kind,
        messageId: draft.ts,
        occurredAt: toMillis(draft.at),
        provider: "slack",
        replyToExternal:
          thread === undefined
            ? undefined
            : new ExternalRef({
                channel: draft.channel,
                key,
                message: thread,
                provider: "slack",
                thread,
              }),
        text: slackToMarkdown(draft.text),
        thread,
      }),
    ];
  };

  const reactionEvents = (
    event: SlackEventType,
    dedupeId: string
  ): readonly InboundEvent[] | undefined => {
    const reacted =
      event.type === "reaction_added" || event.type === "reaction_removed";

    if (!reacted || event.item === undefined || event.reaction === undefined) {
      return undefined;
    }

    return isSelf(event.user)
      ? []
      : [
          new InboundEvent({
            author: author(event.user),
            channel: event.item.channel,
            dedupeId,
            emoji: event.reaction,
            key,
            kind: "reaction",
            messageId: event.item.ts,
            occurredAt: toMillis(event.event_ts ?? event.item.ts),
            provider: "slack",
            reactionRemoved: event.type === "reaction_removed",
            text: "",
          }),
        ];
  };

  const eventsOf = (
    event: SlackEventType,
    eventId: string | undefined
  ): readonly InboundEvent[] | undefined => {
    const dedupeId =
      eventId ?? `${event.type}:${event.ts ?? event.event_ts ?? ""}`;

    return event.type === "message"
      ? messageEvents(event, dedupeId)
      : reactionEvents(event, dedupeId);
  };

  const parse = Effect.fn("Slack.parse")(function* parse(
    request: WebhookRequest
  ) {
    const envelope = yield* decodePayload(
      "slack",
      SlackEnvelope,
      request.rawBody
    );

    if (envelope.type === "url_verification") {
      return new Challenge({
        body: envelope.challenge ?? "",
        contentType: "text/plain",
      });
    }

    const { event } = envelope;

    if (envelope.type !== "event_callback" || event === undefined) {
      return yield* new UnsupportedEvent({
        detail: `envelope ${envelope.type}`,
        provider: "slack",
      });
    }

    return (
      eventsOf(event, envelope.event_id) ??
      (yield* new UnsupportedEvent({
        detail: `event ${event.type} ${event.subtype ?? ""}`.trim(),
        provider: "slack",
      }))
    );
  });

  const deliver = Effect.fn("Slack.deliver")(function* deliver(
    message: OutboundMessage
  ) {
    const thread = message.replyTo?.thread ?? message.target.thread;
    const token = Redacted.value(config.botToken);

    const request = HttpClientRequest.post(slackEndpoint).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.bodyJsonUnsafe({
        channel: message.target.channel,
        mrkdwn: true,
        text: markdownToSlack(attributed(message)),
        thread_ts: thread,
      })
    );

    const response = yield* send("slack", request, [token]);
    const reply = yield* decodeReply("slack", PostReply, response);

    if (response.status >= 400 || !reply.ok || reply.ts === undefined) {
      return yield* new DeliveryFailed({
        platformError: reply.error ?? excerpt(response.text),
        provider: "slack",
        status: response.status,
      });
    }

    return new ExternalRef({
      channel: reply.channel ?? message.target.channel,
      key,
      message: reply.ts,
      provider: "slack",
      thread: thread ?? reply.ts,
    });
  });

  return {
    deliver,
    formatOutbound: markdownToSlack,
    key,
    name: "slack",
    parse,
    verify,
  };
};

export const slackConfig = Effect.gen(function* slackConfig() {
  return {
    botId: yield* optionalValue("SLACK_BOT_ID"),
    botToken: yield* requiredSecret("slack", "SLACK_BOT_TOKEN"),
    botUserId: yield* optionalValue("SLACK_BOT_USER_ID"),
    key: yield* providerKey("slack", "SLACK_KEY"),
    signingSecret: yield* requiredSecret("slack", "SLACK_SIGNING_SECRET"),
  } satisfies SlackConfig;
});

export class Slack extends Context.Service<Slack, Provider>()(
  "@mighty-board/sync/Slack"
) {
  static readonly layer = (config: SlackConfig) =>
    Layer.succeed(this, makeSlack(config));

  static readonly layerConfig = Layer.effect(
    this,
    slackConfig.pipe(Effect.map((config) => makeSlack(config)))
  );
}
