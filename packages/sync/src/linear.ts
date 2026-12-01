import { Clock, Context, Effect, Layer, Redacted, Schema } from "effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { Author } from "./author.ts";
import { constantTimeEqual, headerValue, hmacHex } from "./crypto.ts";
import { DeliveryFailed } from "./delivery-failed.ts";
import { ExternalRef } from "./external-ref.ts";
import { decodeReply, excerpt, send } from "./http.ts";
import { InboundEvent } from "./inbound-event.ts";
import type { EventKind } from "./inbound-event.ts";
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

export interface LinearConfig {
  readonly key: string;
  readonly webhookSecret: Redacted.Redacted;
  readonly apiKey: Redacted.Redacted;
  readonly selfUserId?: string | undefined;
  readonly teamId?: string | undefined;
  readonly maxAgeSeconds?: number | undefined;
}

export const linearEndpoint = "https://api.linear.app/graphql";

const maxAgeDefault = 60;

const User = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
});

const LinearData = Schema.Struct({
  body: Schema.optional(Schema.String),
  createdAt: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  id: Schema.String,
  issue: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      teamId: Schema.optional(Schema.String),
    })
  ),
  issueId: Schema.optional(Schema.String),
  parentId: Schema.optional(Schema.NullOr(Schema.String)),
  team: Schema.optional(Schema.Struct({ id: Schema.String })),
  teamId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  updatedAt: Schema.optional(Schema.String),
  user: Schema.optional(User),
  userId: Schema.optional(Schema.String),
});

const LinearWebhook = Schema.Struct({
  action: Schema.String,
  actor: Schema.optional(User),
  data: LinearData,
  type: Schema.String,
  webhookId: Schema.optional(Schema.String),
  webhookTimestamp: Schema.optional(Schema.Finite),
});

type Hook = typeof LinearWebhook.Type;

const TimestampOnly = Schema.Struct({
  webhookTimestamp: Schema.optional(Schema.Finite),
});

const CommentReply = Schema.Struct({
  data: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        commentCreate: Schema.NullOr(
          Schema.Struct({
            comment: Schema.optional(
              Schema.NullOr(Schema.Struct({ id: Schema.String }))
            ),
            success: Schema.Boolean,
          })
        ),
      })
    )
  ),
  errors: Schema.optional(
    Schema.Array(Schema.Struct({ message: Schema.String }))
  ),
});

const commentMutation =
  "mutation CommentCreate($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id } } }";

const commentKinds: ReadonlyMap<string, EventKind> = new Map([
  ["create", "message"],
  ["update", "edit"],
  ["remove", "delete"],
]);

const instant = (value: string | undefined, fallback: number) => {
  const parsed = value === undefined ? Number.NaN : Date.parse(value);

  return Number.isNaN(parsed) ? fallback : parsed;
};

const authorOf = (hook: Hook) => {
  const id =
    hook.data.user?.id ?? hook.data.userId ?? hook.actor?.id ?? "unknown";

  return new Author({
    id,
    isBot: false,
    name: hook.data.user?.name ?? hook.actor?.name ?? id,
  });
};

const dedupeOf = (hook: Hook) =>
  `${hook.webhookId ?? hook.type}:${hook.data.id}:${hook.action}:${hook.webhookTimestamp ?? 0}`;

export const makeLinear = (config: LinearConfig): Provider => {
  const { key } = config;
  const maxAge = config.maxAgeSeconds ?? maxAgeDefault;

  const verify = Effect.fn("Linear.verify")(function* verify(
    request: WebhookRequest
  ) {
    const signature = headerValue(request.headers, "linear-signature");

    if (signature === undefined) {
      return yield* new SignatureInvalid({
        provider: "linear",
        reason: "missing",
      });
    }

    const expected = yield* hmacHex(
      Redacted.value(config.webhookSecret),
      request.rawBody
    );

    if (!constantTimeEqual(expected, signature)) {
      return yield* new SignatureInvalid({
        provider: "linear",
        reason: "mismatch",
      });
    }

    const stamped = yield* decodePayload(
      "linear",
      TimestampOnly,
      request.rawBody
    ).pipe(
      Effect.mapError(
        (cause) =>
          new SignatureInvalid({
            cause,
            provider: "linear",
            reason: "malformed",
          })
      )
    );

    if (stamped.webhookTimestamp === undefined) {
      return yield* new SignatureInvalid({
        provider: "linear",
        reason: "malformed",
      });
    }

    const now = yield* Clock.currentTimeMillis;
    const age = Math.round(Math.abs(now - stamped.webhookTimestamp) / 1000);

    return yield* age > maxAge
      ? Effect.fail(
          new StaleTimestamp({
            ageSeconds: age,
            maxAgeSeconds: maxAge,
            provider: "linear",
          })
        )
      : Effect.void;
  });

  const issueEvents = (hook: Hook): readonly InboundEvent[] | undefined => {
    const channel = hook.data.teamId ?? hook.data.team?.id ?? config.teamId;

    const text = [hook.data.title, hook.data.description]
      .filter((part) => part !== undefined && part !== "")
      .join("\n\n");

    return channel === undefined
      ? undefined
      : [
          new InboundEvent({
            author: authorOf(hook),
            channel,
            dedupeId: dedupeOf(hook),
            key,
            kind: "message",
            messageId: hook.data.id,
            occurredAt: instant(
              hook.data.createdAt,
              hook.webhookTimestamp ?? 0
            ),
            provider: "linear",
            text,
          }),
        ];
  };

  const commentEvents = (hook: Hook): readonly InboundEvent[] | undefined => {
    const { data } = hook;
    const issueId = data.issueId ?? data.issue?.id;
    const channel = data.issue?.teamId ?? data.teamId ?? config.teamId;
    const kind = commentKinds.get(hook.action);

    if (kind === undefined || issueId === undefined || channel === undefined) {
      return undefined;
    }

    const stamp = kind === "message" ? data.createdAt : data.updatedAt;

    return [
      new InboundEvent({
        author: authorOf(hook),
        channel,
        dedupeId: dedupeOf(hook),
        key,
        kind,
        messageId: data.id,
        occurredAt: instant(stamp, hook.webhookTimestamp ?? 0),
        provider: "linear",
        replyToExternal: new ExternalRef({
          channel,
          key,
          message: data.parentId ?? issueId,
          provider: "linear",
          thread: issueId,
        }),
        text: data.body ?? "",
        thread: issueId,
      }),
    ];
  };

  const eventsOf = (hook: Hook): readonly InboundEvent[] | undefined => {
    if (authorOf(hook).id === config.selfUserId) {
      return [];
    }

    if (hook.type === "Issue" && hook.action === "create") {
      return issueEvents(hook);
    }

    return hook.type === "Comment" ? commentEvents(hook) : undefined;
  };

  const parse = Effect.fn("Linear.parse")(function* parse(
    request: WebhookRequest
  ) {
    const hook = yield* decodePayload("linear", LinearWebhook, request.rawBody);

    return (
      eventsOf(hook) ??
      (yield* new UnsupportedEvent({
        detail: `${hook.type} ${hook.action}`,
        provider: "linear",
      }))
    );
  });

  const deliver = Effect.fn("Linear.deliver")(function* deliver(
    message: OutboundMessage
  ) {
    const issueId = message.target.thread;

    if (issueId === undefined) {
      return yield* new DeliveryFailed({
        platformError: "a Linear comment needs an issue as its thread",
        provider: "linear",
        status: 0,
      });
    }

    const parentId = message.replyTo?.message;
    const apiKey = Redacted.value(config.apiKey);

    const request = HttpClientRequest.post(linearEndpoint).pipe(
      HttpClientRequest.setHeader("authorization", apiKey),
      HttpClientRequest.bodyJsonUnsafe({
        query: commentMutation,
        variables: {
          input: {
            body: attributed(message),
            issueId,
            parentId: parentId === issueId ? undefined : parentId,
          },
        },
      })
    );

    const response = yield* send("linear", request, [apiKey]);
    const reply = yield* decodeReply("linear", CommentReply, response);
    const comment = reply.data?.commentCreate?.comment;

    if (
      response.status >= 400 ||
      reply.errors !== undefined ||
      comment === undefined ||
      comment === null
    ) {
      return yield* new DeliveryFailed({
        platformError:
          reply.errors?.map((error) => error.message).join("; ") ??
          excerpt(response.text),
        provider: "linear",
        status: response.status,
      });
    }

    return new ExternalRef({
      channel: message.target.channel,
      key,
      message: comment.id,
      provider: "linear",
      thread: issueId,
    });
  });

  return {
    deliver,
    formatOutbound: (markdown) => markdown,
    key,
    name: "linear",
    parse,
    verify,
  };
};

export const linearConfig = Effect.gen(function* linearConfig() {
  return {
    apiKey: yield* requiredSecret("linear", "LINEAR_API_KEY"),
    key: yield* providerKey("linear", "LINEAR_KEY"),
    selfUserId: yield* optionalValue("LINEAR_SELF_USER_ID"),
    teamId: yield* optionalValue("LINEAR_TEAM_ID"),
    webhookSecret: yield* requiredSecret("linear", "LINEAR_WEBHOOK_SECRET"),
  } satisfies LinearConfig;
});

export class Linear extends Context.Service<Linear, Provider>()(
  "@mighty-board/sync/Linear"
) {
  static readonly layer = (config: LinearConfig) =>
    Layer.succeed(this, makeLinear(config));

  static readonly layerConfig = Layer.effect(
    this,
    linearConfig.pipe(Effect.map((config) => makeLinear(config)))
  );
}
